/**
 * @file siteMovieStoreHookGate.test.ts
 * @description 站点记录库的两条上行钩子必须同受「下行回声」抑制（真机观察 2026-11-27 复现）
 * @module tests/extension
 *
 * 判据来历：冷窗口补做改造上线后，真机一轮同步周期里出现**第二条** `no-context` 计数，
 * 而本轮用户只改过一次状态。读码定位：`extensionEntityStore.ts:617` 的下行回声写走
 * `updateSiteMovie(ref, ..., { skipCloudEnqueue: true })`，但 `siteMovieStore.ts` 里的
 * 站点数据写钩子是**无条件调用**的 ⇒ 服务端刚发下来的状态被当成本机用户改动，
 * 既可能登记一条根本不需要补做的名单、也可能把云端自己的值再上行一遍（实体通道早就抑制了，钩子漏了）。
 *
 * 手法：假 IDB（同 siteMovie 系列用例的形状）+ mock 掉两条上行出口，只钉"谁被调用"，
 * 不重跑上行内容（那边由 siteDataWriteHook.test.ts / siteDataReplay.test.ts 钉）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { siteMovieKey, type SiteMovieRecord, type SiteMovieRef } from '../../apps/extension/src/shared/protocols/siteMovie';

const dbBox = vi.hoisted(() => ({ rows: new Map<string, any>() }));

vi.mock('../../apps/extension/src/platform/storage/multisiteDatabase', () => ({
  openMultisiteDatabase: async () => ({
    get: async (_store: string, key: string) => dbBox.rows.get(JSON.stringify(key)),
    transaction: (_store: string, _mode: string) => {
      const rows = dbBox.rows;
      return {
        store: {
          get: async (key: string) => rows.get(JSON.stringify(key)),
          put: async (value: any) => { rows.set(JSON.stringify(value.key), value); return value.key; },
          delete: async (key: string) => { rows.delete(JSON.stringify(key)); },
        },
        done: Promise.resolve(),
        abort: () => undefined,
      };
    },
  }),
  closeMultisiteDatabase: async () => undefined,
}));

const hookMock = vi.hoisted(() => ({
  noteSiteMovieStateChange: vi.fn(async () => undefined),
  installSiteDataReplayFlush: vi.fn(),
}));

vi.mock('../../apps/extension/src/features/siteData/siteDataWriteHook', () => hookMock);

const enqueueMock = vi.hoisted(() => ({
  scheduleEnqueue: vi.fn((fn: () => Promise<unknown>) => void fn()),
  enqueueSiteMovieChange: vi.fn(async () => undefined),
  enqueueSiteMovieDeletion: vi.fn(async () => undefined),
}));

vi.mock('../../apps/extension/src/features/cloudSync/enqueueLocalChange', () => enqueueMock);

type SiteMovieStoreModule = typeof import('../../apps/extension/src/platform/storage/siteMovieStore');
let store: SiteMovieStoreModule;

const REF: SiteMovieRef = { siteId: 'javbus', kind: 'movie', externalId: 'ECHO-1' } as SiteMovieRef;

function rowOf(status: string): SiteMovieRecord {
  return { key: siteMovieKey(REF), ref: REF, schemaVersion: 1, status, updatedAt: Date.now() } as unknown as SiteMovieRecord;
}

beforeEach(async () => {
  vi.resetModules();
  dbBox.rows.clear();
  hookMock.noteSiteMovieStateChange.mockClear();
  enqueueMock.scheduleEnqueue.mockClear();
  enqueueMock.enqueueSiteMovieChange.mockClear();
  store = await import('../../apps/extension/src/platform/storage/siteMovieStore');
});

describe('站点记录库的上行钩子门控', () => {
  it('本机用户改动：两条上行出口都要被触发', async () => {
    await store.updateSiteMovie(REF, () => rowOf('viewed'));
    expect(hookMock.noteSiteMovieStateChange).toHaveBeenCalledTimes(1);
    expect(enqueueMock.enqueueSiteMovieChange).toHaveBeenCalledTimes(1);
  });

  it('下行回声写库：实体通道与站点数据钩子一起抑制', async () => {
    await store.updateSiteMovie(REF, () => rowOf('viewed'), { skipCloudEnqueue: true, skipSiteDataHook: true });
    expect(enqueueMock.enqueueSiteMovieChange).not.toHaveBeenCalled();
    // 这条是本次修复的钉子：服务端刚发下来的状态不该再被当成本机改动
    expect(hookMock.noteSiteMovieStateChange).not.toHaveBeenCalled();
  });

  it('删除回声同样不登记补做（删除本来就不走站点数据钩子）', async () => {
    await store.updateSiteMovie(REF, () => rowOf('want'));
    hookMock.noteSiteMovieStateChange.mockClear();
    const removed = await store.deleteSiteMovieRow(REF, { skipCloudEnqueue: true });
    expect(removed).toBe(true);
    expect(enqueueMock.enqueueSiteMovieDeletion).not.toHaveBeenCalled();
  });
});
