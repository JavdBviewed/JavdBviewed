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
import * as siteMovieProtocol from '../../apps/extension/src/shared/protocols/siteMovie';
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
      // 回包形状复刻生产 router：SET_STATUS 成功时经生产 helper statusUpdatedEcho 附加标志。
      // HEAD 无该 helper → 回包无标志 → 本页 favicon 不跟进（忠实真机缺陷）；修复后自动绿。
      const echo = (siteMovieProtocol as Record<string, unknown>).statusUpdatedEcho as ((type: string) => Record<string, unknown>) | undefined;
      callback?.({ success: true, movie: view(m.ref!.siteId, m.ref!.externalId), ...(echo?.(m.type) ?? {}) });
    }
    else callback?.({ success: true });
  });
});
afterEach(() => {
  dispose?.(); dispose = undefined; vi.useRealTimers();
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

/** 真机缺陷根因回归：写库成功回包不带本页跟进信号（后台广播 notifyOtherMovieTabs 排除发送页签），
 *  本页 favicon 永不跟进（首访自动录入/手动标记同链路）。方案 B：SET_STATUS 成功回包携带 statusUpdated，
 *  面板消费后驱动本页刷新。两格预期红于 HEAD。 */
describe('本页写回回环（favicon 必须跟随本页写入）', () => {
  beforeEach(() => {
    settings.userExperience.enableVisitRecording = true;
    settings.userExperience.enableVisitRecordingDetail = true;
  });

  const setStatusCalls = () => vi.mocked(chrome.runtime.sendMessage).mock.calls
    .filter(c => (c[0] as { type?: string }).type === 'SITE_MOVIE:SET_STATUS').length;

  it('首访自动录入：写库回包带 statusUpdated，本页 favicon 切为已看图标且回环收敛', async () => {
    document.head.innerHTML = '<link rel="icon" href="/original.ico">';
    history.replaceState(null, '', `/dm13/${CODE}`);
    document.body.innerHTML = detail(location.href);
    start('missav-loop-auto'); await tick();
    // 写库前无记录：图标保持原样；自动录入已发出（updatedAt=0 形态触发）。
    expect(iconLink()?.getAttribute('href')).toBe('/original.ico');
    expect(setStatusCalls()).toBe(1);
    await tick(); await tick();
    expect(iconLink()?.href).toContain('assets/switch-viewed.png');
    // 自激防护：CHANGED→refresh→GET_MANY 只读回同状态，不再触发写、图标不再变化。
    const settled = iconLink()?.href;
    await tick(); await tick();
    expect(setStatusCalls()).toBe(1);
    expect(iconLink()?.href).toBe(settled);
  });

  it('手动标记已看：写库回包带 statusUpdated，本页 favicon 从想看切为已看且回环收敛', async () => {
    movieStates.set(siteMovieKey(ref('missav', CODE)), 'want');
    document.head.innerHTML = '<link rel="icon" href="/original.ico">';
    history.replaceState(null, '', `/dm13/${CODE}`);
    document.body.innerHTML = detail(location.href);
    start('missav-loop-manual'); await tick();
    expect(iconLink()?.href).toContain('assets/switch-want.png');
    const button = document.querySelector('[data-site-movie-status]')?.shadowRoot?.querySelector<HTMLButtonElement>('button[data-status="viewed"]');
    expect(button).toBeTruthy();
    button!.click();
    await tick(); await tick();
    expect(iconLink()?.href).toContain('assets/switch-viewed.png');
    const settled = iconLink()?.href;
    await tick(); await tick();
    expect(setStatusCalls()).toBe(1);
    expect(iconLink()?.href).toBe(settled);
  });
});
