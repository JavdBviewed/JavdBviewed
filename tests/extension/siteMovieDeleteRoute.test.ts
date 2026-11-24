/**
 * @file siteMovieDeleteRoute.test.ts
 * @description 记录页行内删除（SITE_MOVIE:DELETE，D2）后台链路：
 *  ①平铺 DELETE 消息落 deleteSiteMovieRow 默认分支——本机行物理消失，且按 enqueueSiteMovieDeletion
 *    真实形状（payload:null + 顶层 deletedAt）产生 site_movie pending 墓碑；
 *  ②非法 ref / 多余键按既有错误约定返回（影片身份无效 / 影片参数无效），行不动、零 pending；
 *  ③合法但不存在的行幂等成功、零 pending（与下行墓碑压戳语义对齐）。
 *  下行 skipCloudEnqueue 路径的回归由既有用例 tests/extension/siteMovieEntityApply.test.ts 承担（断言未改）。
 *  @module tests/extension
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SiteMovieRecord } from '../../apps/extension/src/shared/protocols/siteMovie';
import { siteMovieKey } from '../../apps/extension/src/shared/protocols/siteMovie';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
import { getSettings } from '../../apps/extension/src/utils/storage';
import { listCloudPending } from '../../apps/extension/src/features/cloudSync/chromePendingStore';
import { CLOUD_PENDING_DELTA_STORAGE_KEY } from '../../apps/extension/src/features/cloudSync/chromePendingStore';
import { CLOUD_SESSION_STORAGE_KEY } from '../../apps/extension/src/features/cloudSync/chromeTokenStore';

const movieRows = vi.hoisted(() => new Map<string, any>());

vi.mock('../../apps/extension/src/platform/storage/multisiteDatabase', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../apps/extension/src/platform/storage/multisiteDatabase')>();
  return {
    ...actual,
    openMultisiteDatabase: vi.fn(async () => ({
      get: vi.fn(async (_store: string, key: string) => movieRows.get(key)),
      transaction: vi.fn(() => ({
        store: {
          get: vi.fn(async (key: string) => movieRows.get(key)),
          put: vi.fn(async (value: any) => { movieRows.set(value.key, value); }),
          delete: vi.fn(async (key: string) => { movieRows.delete(key); }),
        },
        done: Promise.resolve(),
      })),
    })),
  };
});

// handle 全链路中其余后台依赖替身：只测删除链路与墓碑产出，替身集合对齐 siteMovieSenderEcho.test.ts。
vi.mock('../../apps/extension/src/utils/storage', () => ({ getSettings: vi.fn(), saveSettings: vi.fn() }));
vi.mock('../../apps/extension/src/apps/background/automaticMovieState', () => ({
  projectAutomaticMovieViews: vi.fn(async (value: unknown) => value),
  changeAutomaticMovie: vi.fn(async () => undefined),
}));
vi.mock('../../apps/extension/src/apps/background/exactSourceLegacy', () => ({
  findSourceLegacy: vi.fn(async () => new Map()),
  patchSourceLegacy: vi.fn(async () => undefined),
}));
vi.mock('../../apps/extension/src/apps/background/sourceTargetSearch', () => ({
  searchSourceTargets: vi.fn(async () => []),
  sourceTargetExists: vi.fn(async () => false),
}));
vi.mock('../../apps/extension/src/platform/storage/sourceMovieRelationLock', () => ({
  withSourceMovieRelationWrite: vi.fn(async (work: () => Promise<unknown>) => work()),
}));
vi.mock('../../apps/extension/src/apps/background/siteMovieMediaReader', () => ({
  readSiteMovieMedia: vi.fn(async () => undefined),
}));
vi.mock('../../apps/extension/src/platform/storage/indexedDb', () => ({
  viewedGet: vi.fn(async () => undefined),
  viewedGetMany: vi.fn(async () => []),
  viewedPatchStatus: vi.fn(async () => undefined),
  viewedPatchFavorite: vi.fn(async () => undefined),
  viewedQuery: vi.fn(async () => ({ items: [] })),
  listsGetAll: vi.fn(async () => []),
}));

const CODE = 'fc2-ppv-3788088';
const ref = { siteId: 'missav', kind: 'movie' as const, externalId: CODE };
const DASHBOARD_URL = 'chrome-extension://test-runtime/dashboard/index.html';

function record(): SiteMovieRecord {
  return {
    key: siteMovieKey(ref),
    schemaVersion: 1,
    ref,
    status: 'viewed',
    isFavorite: false,
    updatedAt: 1,
    bindingRevision: 0,
  } as SiteMovieRecord;
}

async function dispatch(message: Record<string, unknown>): Promise<any> {
  const { registerSiteMovieMessageRouter } = await import('../../apps/extension/src/apps/background/siteMovieMessageRouter');
  registerSiteMovieMessageRouter();
  const listener = vi.mocked(chrome.runtime.onMessage.addListener).mock.calls.at(-1)?.[0];
  if (!listener) throw new Error('site movie listener was not registered');
  const sender = { id: 'test-runtime', url: DASHBOARD_URL, frameId: 0 } as unknown as chrome.runtime.MessageSender;
  let captured: any;
  const syncReturn = listener(message, sender, (response: unknown) => { captured = response; });
  for (let i = 0; i < 100 && captured === undefined; i++) await vi.advanceTimersByTimeAsync(20);
  expect(syncReturn).toBe(true);
  return captured;
}

/** 等待 fire-and-forget scheduleEnqueue 的入队链落定（fake timers 全局开启，不排真实定时器）。 */
async function flushMicrotasks(turns = 300): Promise<void> {
  for (let i = 0; i < turns; i++) await Promise.resolve();
}

describe('SITE_MOVIE:DELETE 后台路由与墓碑上行', () => {
  beforeEach(() => {
    // 注意：不可 vi.resetModules()——与 dispatch 内动态 import 组合会陷入无限重导入。
    const settings = structuredClone(DEFAULT_SETTINGS) as typeof DEFAULT_SETTINGS;
    (settings.routes as Record<string, { primary: string; alternatives: string[] }>).missav = { primary: 'https://missav.ws', alternatives: [] };
    vi.mocked(getSettings).mockReset().mockResolvedValue(settings as any);
    movieRows.clear();
    movieRows.set(siteMovieKey(ref), record());
    // pending 闸门需要云会话存在（canQueuePending），并清空上一用例残留的 delta。
    chrome.storage.local.set({
      [CLOUD_SESSION_STORAGE_KEY]: { accessToken: 'test-token', refreshToken: 'test-refresh', expiresAt: Date.now() + 86_400_000 },
      [CLOUD_PENDING_DELTA_STORAGE_KEY]: {},
    });
    // notifyOtherMovieTabs 依赖 tabs.query 返回 Promise；替身返回空页签集，只验证不抛错。
    vi.mocked(chrome.tabs.query).mockImplementation((() => Promise.resolve([])) as unknown as typeof chrome.tabs.query);
  });

  it('平铺 DELETE：本机行消失且产生 site_movie pending 墓碑（payload:null + 顶层 deletedAt）', async () => {
    const before = Date.now();
    const response = await dispatch({ type: 'SITE_MOVIE:DELETE', ref });
    expect(response).toEqual({ success: true });
    await flushMicrotasks();
    expect(movieRows.has(siteMovieKey(ref))).toBe(false);
    const pending = await listCloudPending();
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ id: siteMovieKey(ref), type: 'site_movie', revision: 1, payload: null });
    expect(typeof pending[0].deletedAt).toBe('number');
    expect(pending[0].deletedAt).toBeGreaterThanOrEqual(before);
    expect(pending[0].updatedAt).toBe(pending[0].deletedAt);
  });

  it('非法 ref：按既有错误约定返回，行不动、零 pending', async () => {
    const response = await dispatch({ type: 'SITE_MOVIE:DELETE', ref: { siteId: 'missav', kind: 'movie', externalId: '' } });
    expect(response).toEqual({ success: false, error: '影片身份无效' });
    await flushMicrotasks();
    expect(movieRows.has(siteMovieKey(ref))).toBe(true);
    expect(await listCloudPending()).toHaveLength(0);
  });

  it('多余键：解析层拒绝（影片参数无效），行不动、零 pending', async () => {
    const response = await dispatch({ type: 'SITE_MOVIE:DELETE', ref, source: 'ui' });
    expect(response).toEqual({ success: false, error: '影片参数无效' });
    await flushMicrotasks();
    expect(movieRows.has(siteMovieKey(ref))).toBe(true);
    expect(await listCloudPending()).toHaveLength(0);
  });

  it('合法但不存在的行：幂等成功、零 pending（与下行墓碑语义一致）', async () => {
    const missing = { siteId: 'missav', kind: 'movie' as const, externalId: 'not-in-db' };
    const response = await dispatch({ type: 'SITE_MOVIE:DELETE', ref: missing });
    expect(response).toEqual({ success: true });
    await flushMicrotasks();
    expect(await listCloudPending()).toHaveLength(0);
  });
});
