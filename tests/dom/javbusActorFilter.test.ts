/** @file javbusActorFilter.test.ts @description WP-2 JavBus 列表卡演员类过滤：穿透解析结果驱动四开关可逆隐藏 @module tests/dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startSiteContent } from '../../apps/extension/src/apps/content/siteContent';
import { selectContentRuntime } from '../../apps/extension/src/apps/content/contentSiteRouting';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
import { getSettings } from '../../apps/extension/src/utils/storage';

vi.mock('../../apps/extension/src/utils/storage', () => ({ getSettings: vi.fn() }));

/** 穿透缓存测试桩：命中即返回种子（键形同 normalizeCodeKey），未种子=miss（配合 fetch 拒绝→未解析不参与隐藏）。 */
const { cacheSeed } = vi.hoisted(() => ({ cacheSeed: new Map<string, unknown[]>() }));
vi.mock('../../apps/extension/src/features/listEnhancement/actorPenetration/actorPenetrationCache', async importOriginal => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    readActorPenetrationCache: async (code: string) => {
      const hit = cacheSeed.get(code);
      if (hit === undefined) return { status: 'miss' };
      return { status: 'hit', value: { actors: hit, hasMore: false, fetchedAt: 1 } };
    },
    writeActorPenetrationSuccess: async () => undefined,
    writeActorPenetrationFailure: async () => undefined,
  };
});

const card = (code: string) => `<div class="item" data-test-id="${code}"><a class="movie-box" href="/${code}"><div class="photo-frame"><img src="https://example.invalid/cover.jpg"></div><div class="photo-info"><span>${code} Fixture</span><date>${code}</date><date>2026-01-01</date></div></a></div>`;
const LIST_CODES = ['ABC-001', 'DEF-002', 'GHI-003', 'JKL-004', 'MNO-005'];

/** 演员库共享索引投影：张三=黑名单；李四=未收藏（favorited:false）；王五=普通（用于订阅命中）。 */
const ACTORS = [
  { id: 'a1', name: '张三', aliases: [], blacklisted: true },
  { id: 'a2', name: '李四', aliases: [], favorited: false },
  { id: 'a3', name: '王五', aliases: [] },
];
/** 同站订阅：s9=王五（MNO-005 卡上 star id）开启；s8 关闭不得命中。 */
const SUBS = [
  { ref: { siteId: 'javbus', kind: 'actor', externalId: 's9' }, enabled: true },
  { ref: { siteId: 'javbus', kind: 'actor', externalId: 's8' }, enabled: false },
];

const actor = (id: string | null, name: string) => ({ id, name, href: null, gender: 'female' });
let settings: typeof DEFAULT_SETTINGS;
let dispose: (() => void) | undefined;
const item = (code: string) => document.querySelector<HTMLElement>(`[data-test-id="${code}"]`)!;
const filterHost = () => document.querySelector<HTMLElement>('[data-site-movie-filter]');
const summaryTitle = () => filterHost()?.shadowRoot?.querySelector<HTMLElement>('[role="status"]')?.getAttribute('title');
const isHidden = (code: string) => item(code).hasAttribute('data-site-movie-filter-hidden');
async function tick() { for (let i = 0; i < 6; i += 1) await vi.advanceTimersByTimeAsync(20); }
function gate(switches: Record<string, boolean> = {}) {
  settings.listEnhancement = {
    ...settings.listEnhancement,
    enabled: true,
    enableActorPenetration: true,
    actorPenetrationSources: { javbus: true },
    ...switches,
  };
}
function start() {
  const target = selectContentRuntime(settings, { url: location.href, document, pageInstanceId: 'javbus-actor' });
  if (target.kind !== 'site') throw new Error('Expected JavBus content');
  dispose = startSiteContent(settings, target);
}

beforeEach(() => {
  vi.useFakeTimers();
  cacheSeed.clear();
  cacheSeed.set('javbus:abc-001', [actor('star1', '张三')]);
  cacheSeed.set('javbus:def-002', [actor('star2', '李四')]);
  cacheSeed.set('javbus:jkl-004', []); // 解析成功但无女演员：可走「未识别」
  cacheSeed.set('javbus:mno-005', [actor('s9', '王五')]);
  // GHI-003 无种子 + fetch 拒绝 → 未解析：任何开关下都不得隐藏（宁漏藏不误藏）。
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
  settings = structuredClone(DEFAULT_SETTINGS);
  settings.routes.javbus = { primary: location.origin, alternatives: [] };
  settings.routes.javdb = { primary: 'https://javdb.com', alternatives: [] };
  settings.emby.recognitionEnabled = false;
  document.body.innerHTML = `<div id="waterfall">${LIST_CODES.map(card).join('')}</div>`;
  history.replaceState(null, '', '/');
  vi.mocked(getSettings).mockImplementation(async () => settings);
  vi.mocked(chrome.runtime.sendMessage).mockImplementation((message, callback) => {
    const m = message as { type: string; refs?: Array<{ externalId: string }>; ref?: { externalId: string } };
    const view = (code: string) => ({ ref: { siteId: 'javbus', kind: 'movie', externalId: code }, status: 'untracked', isFavorite: false, bindingRevision: 0, updatedAt: 0, authority: { kind: 'local' } });
    if (m.type === 'SITE_MOVIE:GET') callback?.({ success: true, movie: view(m.ref!.externalId) });
    else if (m.type === 'SITE_MOVIE:GET_MANY') callback?.({ success: true, movies: m.refs!.map(r => view(r.externalId)) });
    else if (m.type === 'DB:ACTORS_QUERY') callback?.({ success: true, items: ACTORS, total: ACTORS.length });
    else if (m.type === 'SOURCE_SUBSCRIPTION:LIST') callback?.({ success: true, subscriptions: SUBS });
    else callback?.({ success: true });
  });
  vi.mocked(chrome.runtime.onMessage.addListener).mockImplementation(fn => {
    (globalThis as { __siteListener?: unknown }).__siteListener = fn;
  });
});
afterEach(() => {
  dispose?.(); dispose = undefined; vi.useRealTimers(); vi.unstubAllGlobals();
  (globalThis as { __siteListener?: unknown }).__siteListener = undefined;
  history.replaceState(null, '', '/'); document.body.replaceChildren();
});

describe('JavBus 列表卡演员类过滤（WP-2）', () => {
  it('四开关默认关：即使穿透已解析出黑名单演员也不隐藏（存量行为零变化）', async () => {
    gate();
    start(); await tick();
    for (const code of LIST_CODES) expect(isHidden(code)).toBe(false);
    expect(filterHost()).toBeNull();
  });
  it('黑名单开关：命中库内 blacklisted 演员的卡隐藏，其余不误伤', async () => {
    gate({ hideBlacklistedActorsInList: true });
    start(); await tick();
    expect(isHidden('ABC-001')).toBe(true);
    expect(item('ABC-001').style.display).toBe('none');
    expect(summaryTitle()).toBe('演员黑名单');
    expect(isHidden('DEF-002')).toBe(false);
    expect(isHidden('MNO-005')).toBe(false);
  });
  it('未收藏开关：favorited:false 命中；blacklisted 但 favorited 缺省真的不误判', async () => {
    gate({ hideNonFavoritedActorsInList: true });
    start(); await tick();
    expect(isHidden('DEF-002')).toBe(true);
    expect(summaryTitle()).toBe('演员未收藏');
    expect(isHidden('ABC-001')).toBe(false);
  });
  it('订阅开关：按同站 star 外键（s9）命中；关闭态订阅不命中', async () => {
    gate({ hideSubscribedActorsInList: true });
    start(); await tick();
    expect(isHidden('MNO-005')).toBe(true);
    expect(summaryTitle()).toBe('演员已订阅');
    expect(isHidden('ABC-001')).toBe(false);
  });
  it('未识别开关：解析为空数组的卡隐藏；未解析卡（GHI）不隐藏', async () => {
    gate({ hideUnrecognizedActorsInList: true });
    start(); await tick();
    expect(isHidden('JKL-004')).toBe(true);
    expect(summaryTitle()).toBe('演员未识别');
    expect(isHidden('GHI-003')).toBe(false);
  });
  it('运行中关闭开关（settings-updated）即时恢复卡片', async () => {
    gate({ hideBlacklistedActorsInList: true });
    start(); await tick();
    expect(isHidden('ABC-001')).toBe(true);
    settings.listEnhancement.hideBlacklistedActorsInList = false;
    (globalThis as { __siteListener?: (msg: { type: string; settings?: typeof settings }) => void }).__siteListener?.({ type: 'settings-updated', settings });
    await tick();
    expect(isHidden('ABC-001')).toBe(false);
    expect(item('ABC-001').style.display).not.toBe('none');
    expect(filterHost()).toBeNull();
  });
  it('穿透站点位关闭时四开关不生效（判定前提与穿透三重门一致）', async () => {
    settings.listEnhancement = {
      ...settings.listEnhancement,
      enabled: true,
      enableActorPenetration: true,
      actorPenetrationSources: { javbus: false },
      hideBlacklistedActorsInList: true,
    };
    start(); await tick();
    for (const code of LIST_CODES) expect(isHidden(code)).toBe(false);
    expect(document.querySelector('.x-ap-actor-row-container')).toBeNull();
  });
});
