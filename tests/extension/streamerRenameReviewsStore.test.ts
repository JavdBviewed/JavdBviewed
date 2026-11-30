/**
 * @file streamerRenameReviewsStore.test.ts
 * @description 待确认改名的存放：写进去、读得回、确认或取消即清除；保存设置不许抹掉它们
 * @module tests/extension
 *
 * 用真实的 chrome.storage 模拟层（tests/setup/chrome.ts）与真实的 utils/storage 读写路径，
 * 因为这条用例要守的就是"落在哪个键上"。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getChromeStorageSnapshot, setChromeStorage } from '../setup/chrome';
import {
  addPendingRenames,
  loadPendingRenames,
  removePendingRenames,
  renameReviewKey,
  savePendingRenames,
} from '../../apps/extension/src/features/actors/renameReviewStore';
import { getValue, saveSettings } from '../../apps/extension/src/utils/storage';
import { STORAGE_KEYS } from '../../apps/extension/src/utils/config';
import type { PendingRenameReview } from '../../apps/extension/src/features/actors';

function review(over: Partial<PendingRenameReview> = {}): PendingRenameReview {
  return {
    actorId: 'live-1',
    siteId: 'stripchat',
    staleName: 'oldbie',
    reason: 'multipleCandidates',
    candidates: [{ name: 'newbie', url: 'https://zh.stripchat.com/newbie' }, { name: 'otherbie' }],
    foundAt: 1_760_000_000_000,
    ...over,
  };
}

/** 模拟"重启浏览器"：内存里啥都不剩，只留存储。 */
async function freshProcess(): Promise<PendingRenameReview[]> {
  vi.resetModules();
  const mod = await import('../../apps/extension/src/features/actors/renameReviewStore');
  return mod.loadPendingRenames();
}

beforeEach(() => {
  setChromeStorage({});
});

describe('待确认改名存放', () => {
  it('写入后按独立键落盘，不在 settings 里', async () => {
    await savePendingRenames([review()]);

    const snapshot = getChromeStorageSnapshot();
    expect(snapshot[STORAGE_KEYS.STREAMER_RENAME_REVIEWS]).toHaveLength(1);
    expect(snapshot[STORAGE_KEYS.SETTINGS]).toBeUndefined();
    expect(STORAGE_KEYS.STREAMER_RENAME_REVIEWS).not.toBe(STORAGE_KEYS.SETTINGS);
  });

  it('重新打开后仍在（读回逐字一致，没有内存缓存假象）', async () => {
    const first = review();
    const second = review({ actorId: 'live-2', staleName: 'oldbie2', candidates: [{ name: 'x' }] });
    await addPendingRenames([first, second]);

    const readBack = await freshProcess();

    expect(readBack.map(item => item.staleName).sort()).toEqual(['oldbie', 'oldbie2']);
    expect(readBack.find(item => item.actorId === 'live-1')?.candidates).toEqual(first.candidates);
    expect(readBack.find(item => item.actorId === 'live-1')?.reason).toBe('multipleCandidates');
  });

  it('同一个旧名重复反查只留一条，取更新的那次结果', async () => {
    await addPendingRenames([review({ foundAt: 100 })]);
    const merged = await addPendingRenames([
      review({ foundAt: 200, candidates: [{ name: 'newerbie' }] }),
      review({ actorId: 'live-9', foundAt: 200, staleName: 'other', candidates: [{ name: 'y' }] }),
    ]);

    expect(merged).toHaveLength(2);
    const same = merged.find(item => renameReviewKey(item) === renameReviewKey(review()));
    expect(same?.candidates).toEqual([{ name: 'newerbie' }]);
    expect(same?.foundAt).toBe(200);
  });

  it('点确认之后这条就没了，其它条不动', async () => {
    await addPendingRenames([
      review(),
      review({ actorId: 'live-2', staleName: 'oldbie2', candidates: [{ name: 'x' }] }),
    ]);

    const rest = await removePendingRenames([review()]);

    expect(rest.map(item => item.actorId)).toEqual(['live-2']);
    expect(await loadPendingRenames()).toHaveLength(1);
  });

  it('取消（先不改）也清除这一条', async () => {
    await addPendingRenames([review()]);

    const rest = await removePendingRenames([{ actorId: 'live-1', siteId: 'stripchat', staleName: 'oldbie' }]);

    expect(rest).toEqual([]);
  });

  it('不设条数上限、不静默淘汰：写 500 条读回 500 条', async () => {
    const many = Array.from({ length: 500 }, (_unused, index) => review({
      actorId: `live-${index}`,
      staleName: `old-${index}`,
      candidates: [{ name: `new-${index}` }],
    }));

    await savePendingRenames(many);
    const readBack = await loadPendingRenames();

    expect(readBack).toHaveLength(500);
  });

  it('没有任何过期时间字段：存的就是用户还没表态的线索', async () => {
    await savePendingRenames([review({ foundAt: 1 } as Partial<PendingRenameReview>) as never]);

    const stored = await getValue<unknown[]>(STORAGE_KEYS.STREAMER_RENAME_REVIEWS, []);
    const serialized = JSON.stringify(stored);

    for (const forbidden of ['expiresAt', 'expireAt', 'ttl', 'cleanAt', 'deletedAt']) {
      expect(serialized).not.toContain(forbidden);
    }
    expect(await loadPendingRenames()).toHaveLength(1);
  });

  // 这条守的是存放位置本身：设置页保存走"按表单重建整个 settings 对象再写回"，
  // 待确认项若被顺手归并进 settings，这里立刻红。
  it('保存一次设置页，待确认改名一条不少', async () => {
    const pending = [
      review(),
      review({ actorId: 'live-2', staleName: 'oldbie2', candidates: [{ name: 'x' }] }),
      review({ actorId: 'live-3', staleName: 'oldbie3', reason: 'notMarkedAsFormer', candidates: [{ name: 'z' }] }),
    ];
    await addPendingRenames(pending);
    // 存储里原本有一份设置，字段与设置页表单无关（模拟历史写入的键）
    setChromeStorage({ [STORAGE_KEYS.SETTINGS]: { actorSync: { enabled: true }, someLegacyKey: 1 } });

    // 设置页保存：按表单重建一个干净的 settings 对象整体写回
    const rebuiltFromForm = {
      actorSync: { enabled: true },
      actorLibrary: { viewMode: 'list' },
    };
    await saveSettings(rebuiltFromForm as never);

    const afterSave = await loadPendingRenames();
    expect(afterSave).toHaveLength(3);
    expect(afterSave.map(item => item.actorId).sort()).toEqual(['live-1', 'live-2', 'live-3']);

    // 而且新写回的 settings 里确实没被塞进待确认项（归并进去就会在这条红）
    const settingsBlob = JSON.stringify(getChromeStorageSnapshot()[STORAGE_KEYS.SETTINGS]);
    expect(settingsBlob).not.toContain('oldbie');
    expect(settingsBlob).not.toContain('notMarkedAsFormer');
  });

  it('读回时结构不对的条目不猜不补', async () => {
    setChromeStorage({
      [STORAGE_KEYS.STREAMER_RENAME_REVIEWS]: [
        review(),
        null,
        { actorId: 'x' },
        { actorId: 'y', siteId: 's', staleName: 'n', candidates: '不是数组' },
        { actorId: 'z', siteId: 's', staleName: 'n', candidates: [{ name: 'ok' }, null, { name: '' }] },
      ],
    });

    const readBack = await loadPendingRenames();

    expect(readBack).toHaveLength(2);
    expect(readBack.find(item => item.actorId === 'z')?.candidates).toEqual([{ name: 'ok' }, { name: '' }]);
  });
});
