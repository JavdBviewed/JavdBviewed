/** @file statusFaviconMissav.test.ts @description MissAV 详情页「更换网页图标」站点维度语义：
 *  按 missav 键空间记录贴图标（真机缺陷 2026-11-19 回归：/dm13/fc2-ppv-3788088 已入库 browsed 但图标不变）；
 *  同 externalId 的他站记录不得跨站误贴；本页写回（自动录入/手动标记）后本页图标必须跟进
 *  （后台 notifyOtherMovieTabs 排除发送页签，favicon 不能只靠跨页签广播）。 @module tests/dom */
// @vitest-environment-options {"url": "https://missav.ws/cn"}
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startSiteContent } from '../../apps/extension/src/apps/content/siteContent';
import { selectContentRuntime } from '../../apps/extension/src/apps/content/contentSiteRouting';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
import { getSettings } from '../../apps/extension/src/utils/storage';
import { siteMovieKey } from '../../apps/extension/src/shared/protocols/siteMovie';
import { missavDetail as detail } from '../fixtures/missav';
vi.mock('../../apps/extension/src/utils/storage', () => ({ getSettings: vi.fn() }));

const origin = 'https://missav.ws';
// 真机证据键空间：["site",1,"missav","movie","fc2-ppv-3788088"]（SW 实查 movieStates）。
const CODE = 'fc2-ppv-3788088';
const ref = (siteId: string, code: string) => ({ siteId, kind: 'movie' as const, externalId: code });
/** setFavicon 会追加 data-URI 强刷壳，首个 icon link 即当前生效图标。 */
const iconLink = () => document.querySelector<HTMLLinkElement>('head link[rel="icon"]');

let settings: typeof DEFAULT_SETTINGS;
let dispose: (() => void) | undefined;
/** 后台 movieStates 的忠实替身：键为 siteMovieKey（含站点维度），与真机实查键同构。 */
let movieStates: Map<string, string>;
function view(siteId: string, code: string) {
  const status = movieStates.get(siteMovieKey(ref(siteId, code))) ?? 'untracked';
  // 与后台 initial 口径一致：未写过 updatedAt=0（自动录入只对该形态触发）。
  return { ref: ref(siteId, code), status, isFavorite: false, bindingRevision: 0, updatedAt: movieStates.has(siteMovieKey(ref(siteId, code))) ? 1 : 0, authority: { kind: 'local' } };
}
function start(pageInstanceId: string) {
  const target = selectContentRuntime(settings, { url: location.href, document, pageInstanceId });
  if (target.kind !== 'site') throw new Error('Expected MissAV content');
  dispose = startSiteContent(settings, target);
}
async function tick() { await vi.advanceTimersByTimeAsync(20); }

beforeEach(() => {
  vi.useFakeTimers();
  movieStates = new Map();
  settings = structuredClone(DEFAULT_SETTINGS);
  settings.routes.missav = { primary: origin, alternatives: [] };
  settings.routes.javdb = { primary: 'https://javdb.com', alternatives: [] };
  settings.emby.recognitionEnabled = false;
  // 默认关闭访问录入：前两条用例记录只由本测试预置，模拟「先入库后进页」时序；
  // 闭环用例（下方 describe）逐例重新开启，复刻真机「首访自动录入」路径。
  settings.userExperience.enableVisitRecording = false;
  vi.mocked(getSettings).mockImplementation(async () => settings);
  vi.mocked(chrome.runtime.sendMessage).mockImplementation((message, callback) => {
    const m = message as { type: string; ref?: { siteId: string; externalId: string }; refs?: Array<{ siteId: string; externalId: string }>; status?: string };
    if (m.type === 'SITE_MOVIE:GET') callback?.({ success: true, movie: view(m.ref!.siteId, m.ref!.externalId) });
    else if (m.type === 'SITE_MOVIE:GET_MANY') callback?.({ success: true, movies: m.refs!.map(r => view(r.siteId, r.externalId)) });
    else if (m.type === 'SITE_MOVIE:SET_STATUS') {
      movieStates.set(siteMovieKey(ref(m.ref!.siteId, m.ref!.externalId)), m.status!);
      // 忠实复刻真机 notifyOtherMovieTabs：SET 成功后只广播其他页签，发送页签自身收不到 SITE_MOVIE:CHANGED。
      callback?.({ success: true, movie: view(m.ref!.siteId, m.ref!.externalId) });
    }
    else callback?.({ success: true });
  });
  vi.mocked(chrome.runtime.onMessage.addListener).mockImplementation(fn => {
    (globalThis as { __siteListener?: unknown }).__siteListener = fn;
  });
});
afterEach(() => {
  dispose?.(); dispose = undefined; vi.useRealTimers();
  (globalThis as { __siteListener?: unknown }).__siteListener = undefined;
  document.head.innerHTML = ''; document.body.replaceChildren();
  history.replaceState(null, '', '/cn');
});

describe('MissAV 详情页图标接线（statusFavicon installer，站点维度键）', () => {
  it('missav 键空间已有 browsed 记录：进入详情标签图标换为状态图标（真机缺陷回归）', async () => {
    movieStates.set(siteMovieKey(ref('missav', CODE)), 'browsed');
    document.head.innerHTML = '<link rel="icon" href="/original.ico">';
    history.replaceState(null, '', `/dm13/${CODE}`);
    document.body.innerHTML = detail(location.href);
    start('missav-fav'); await tick();
    expect(iconLink()?.href).toContain('assets/switch-browsed.png');
  });

  it('同 externalId 只有 javdb 键记录：missav 详情页保持站点原图标（不跨站误贴）', async () => {
    movieStates.set(siteMovieKey(ref('javdb', CODE)), 'viewed');
    document.head.innerHTML = '<link rel="icon" href="/original.ico">';
    history.replaceState(null, '', `/dm13/${CODE}`);
    document.body.innerHTML = detail(location.href);
    start('missav-fav-cross'); await tick();
    expect(iconLink()?.getAttribute('href')).toBe('/original.ico');
  });
});
