/**
 * @file siteMovieSenderEcho.test.ts
 * @description 真机缺陷 2026-11-19（MissAV 详情页写库后本页 favicon 不跟进）后台侧回归（方案 B）：
 *  SITE_MOVIE:SET_STATUS 成功回包必须携带 statusUpdated: true（本页据此驱动 favicon 跟进）；
 *  其余写类型回包形状保持原样（不得携带该标志）；notifyOtherMovieTabs 广播语义不动
 *  （JavDB 老链路零行为变化的范围闸：排除发送页签原样保留）。
 *  @module tests/extension
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SiteMovieRecord } from '../../apps/extension/src/shared/protocols/siteMovie';
import { siteMovieKey } from '../../apps/extension/src/shared/protocols/siteMovie';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
import { getSettings } from '../../apps/extension/src/utils/storage';

const storeMock = vi.hoisted(() => {
  const store = new Map<string, any>();
  const keyOf = (ref: any) => JSON.stringify(['site', 1, ref.siteId, ref.kind, ref.externalId]);
  return {
    store,
    keyOf,
    readSiteMovie: vi.fn(async (ref: any) => store.get(keyOf(ref))),
    readSiteMovies: vi.fn(async (refs: any[]) => refs.map(r => store.get(keyOf(r)))),
    updateSiteMovie: vi.fn(async (ref: any, mutate: (prev: any) => any) => {
      const next = mutate(store.get(keyOf(ref)));
      store.set(keyOf(ref), next);
      return next;
    }),
  };
});

vi.mock('../../apps/extension/src/platform/storage/siteMovieStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../apps/extension/src/platform/storage/siteMovieStore')>();
  return { ...actual, ...storeMock };
});
// handle 全链路中其余后台依赖替身：只测回包/广播语义，不重跑存储/自动态投影。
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
const PAGE_URL = `https://missav.ws/dm13/${CODE}`;
const ref = { siteId: 'missav', kind: 'movie' as const, externalId: CODE };
const SENDER_TAB = 7;
const OTHER_TAB = 8;

function record(status: SiteMovieRecord['status']): SiteMovieRecord {
  return { key: siteMovieKey(ref), schemaVersion: 1, ref, status, isFavorite: false, updatedAt: 1, bindingRevision: 0 } as SiteMovieRecord;
}

async function dispatch(message: Record<string, unknown>): Promise<any> {
  const { registerSiteMovieMessageRouter } = await import('../../apps/extension/src/apps/background/siteMovieMessageRouter');
  registerSiteMovieMessageRouter();
  const listener = vi.mocked(chrome.runtime.onMessage.addListener).mock.calls.at(-1)?.[0];
  if (!listener) throw new Error('site movie listener was not registered');
  const sender = { id: 'test-runtime', tab: { id: SENDER_TAB, url: PAGE_URL }, url: PAGE_URL, frameId: 0, documentId: 'd1' } as unknown as chrome.runtime.MessageSender;
  let captured: any;
  const syncReturn = listener(message, sender, (response: unknown) => { captured = response; });
  for (let i = 0; i < 100 && captured === undefined; i++) await vi.advanceTimersByTimeAsync(20);
  expect(syncReturn).toBe(true);
  return captured;
}

/** 等待 handle 内部 notifyOtherMovieTabs 的 tabs.query→sendMessage 链落定。 */
async function flush(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(0);
}

describe('SITE_MOVIE 写回包与广播语义（真机缺陷 2026-11-19 回归，方案 B）', () => {
  beforeEach(() => {
    // 注意：不可 vi.resetModules()——与 dispatch 内动态 import 组合会陷入无限重导入。
    // 每用例 registerSiteMovieMessageRouter() 重新挂 listener，dispatch 取 at(-1) 最新，mock 模块状态复用安全。
    const settings = structuredClone(DEFAULT_SETTINGS) as typeof DEFAULT_SETTINGS;
    (settings.routes as Record<string, { primary: string; alternatives: string[] }>).missav = { primary: 'https://missav.ws', alternatives: [] };
    vi.mocked(getSettings).mockReset().mockResolvedValue(settings as any);
    storeMock.store.clear();
    storeMock.readSiteMovie.mockClear();
    storeMock.readSiteMovies.mockClear();
    storeMock.updateSiteMovie.mockClear();
    // updateSiteMovie 忠实替身见 hoisted：从 store 现状 mutate 并写回，语义对齐真实 IndexedDB 版。
    const tabs = [
      { id: SENDER_TAB, url: PAGE_URL },
      { id: OTHER_TAB, url: 'https://missav.ws/dm13/other-code' },
    ] as chrome.tabs.Tab[];
    const queryImpl = ((_info: chrome.tabs.QueryInfo, callback?: (t: chrome.tabs.Tab[]) => void) => {
      callback?.(tabs);
      return Promise.resolve(tabs);
    }) as unknown as typeof chrome.tabs.query;
    vi.mocked(chrome.tabs.query).mockImplementation(queryImpl);
    const getImpl = ((tabId: number, callback?: (tab: chrome.tabs.Tab) => void) => {
      const tab = { id: tabId, url: tabId === SENDER_TAB ? PAGE_URL : 'https://missav.ws/' } as chrome.tabs.Tab;
      callback?.(tab);
      return tab;
    }) as unknown as typeof chrome.tabs.get;
    // setup/chrome.ts 未提供 tabs.get，测试内补挂（router handle 依赖 chrome.tabs.get）。
    (chrome.tabs as unknown as { get: unknown }).get = vi.fn(getImpl);
    vi.mocked(chrome.tabs.sendMessage).mockClear();
  });

  it('SET_STATUS 写成功：回包携带 statusUpdated 标志（本页 favicon 据此跟进）', async () => {
    const response = await dispatch({ type: 'SITE_MOVIE:SET_STATUS', ref, status: 'viewed', expectedBindingRevision: 0 });
    expect(response?.success).toBe(true);
    expect(response?.statusUpdated).toBe(true);
  });

  it('SET_FAVORITE 写成功：回包形状保持原样（不得携带 statusUpdated）', async () => {
    const response = await dispatch({ type: 'SITE_MOVIE:SET_FAVORITE', ref, isFavorite: true, expectedBindingRevision: 0 });
    expect(response?.success).toBe(true);
    expect(response).not.toHaveProperty('statusUpdated');
  });

  it('SET_STATUS 后广播语义不动：其他页签收到 CHANGED，发送页签仍被排除（JavDB 零行为变化闸）', async () => {
    await dispatch({ type: 'SITE_MOVIE:SET_STATUS', ref, status: 'viewed', expectedBindingRevision: 0 });
    await flush();
    const messages = vi.mocked(chrome.tabs.sendMessage).mock.calls;
    expect(messages.some(([tabId, msg]) => tabId === OTHER_TAB && (msg as { type?: string }).type === 'SITE_MOVIE:CHANGED')).toBe(true);
    expect(messages.some(([tabId]) => tabId === SENDER_TAB)).toBe(false);
  });
});
