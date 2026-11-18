/** @file missavViewedCapture.test.ts @description MissAV 详情自动录入对齐 JavBus 链路（开关语义镜像） @module tests/dom */
// @vitest-environment-options {"url": "https://missav.ws/cn"}
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startSiteContent } from '../../apps/extension/src/apps/content/siteContent';
import { selectContentRuntime } from '../../apps/extension/src/apps/content/contentSiteRouting';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
import { getSettings } from '../../apps/extension/src/utils/storage';
import { missavCard as card, missavDetail as detail } from '../fixtures/missav';
vi.mock('../../apps/extension/src/utils/storage', () => ({ getSettings: vi.fn() }));

const origin = 'https://missav.ws';
const EXTERNAL_ID = 'abc-001-uncensored-leak';
const ref = (code: string) => ({ siteId: 'missav', kind: 'movie', externalId: code });

let settings: typeof DEFAULT_SETTINGS;
let dispose: (() => void) | undefined;
let rows: Map<string, string>;
/** 与 localMovieService.initial 同形：未写过 status untracked、updatedAt 0。 */
function view(code: string) {
  const status = rows.get(code) ?? 'untracked';
  return { ref: ref(code), status, isFavorite: false, bindingRevision: 0, updatedAt: rows.has(code) ? 1 : 0, authority: { kind: 'local' } };
}
const setStatusCalls = () => vi.mocked(chrome.runtime.sendMessage).mock.calls.filter(([m]) => (m as { type: string }).type === 'SITE_MOVIE:SET_STATUS');
async function tick() { await vi.advanceTimersByTimeAsync(20); }
function start() {
  // 运行时内部按 window.location 复读当前页，jsdom 需以 missav 为 document origin（见文件头 environment-options）。
  const url = location.href;
  const target = selectContentRuntime(settings, { url, document, pageInstanceId: 'missav-viewed' });
  if (target.kind !== 'site') throw new Error('Expected MissAV content');
  dispose = startSiteContent(settings, target);
}

beforeEach(() => {
  vi.useFakeTimers(); rows = new Map();
  document.head.innerHTML = ''; document.documentElement.lang = 'zh-Hans';
  settings = structuredClone(DEFAULT_SETTINGS);
  settings.routes.missav = { primary: origin, alternatives: [] };
  settings.routes.javdb = { primary: 'https://javdb.com', alternatives: [] };
  settings.emby.recognitionEnabled = false;
  vi.mocked(getSettings).mockImplementation(async () => settings);
  vi.mocked(chrome.runtime.sendMessage).mockImplementation((message, callback) => {
    const m = message as { type: string; ref?: { externalId: string }; refs?: Array<{ externalId: string }>; status?: string };
    if (m.type === 'SITE_MOVIE:GET') callback?.({ success: true, movie: view(m.ref!.externalId) });
    else if (m.type === 'SITE_MOVIE:GET_MANY') callback?.({ success: true, movies: m.refs!.map(r => view(r.externalId)) });
    else if (m.type === 'SITE_MOVIE:SET_STATUS') {
      rows.set(m.ref!.externalId, m.status!);
      callback?.({ success: true, movie: view(m.ref!.externalId) });
      (globalThis as { __siteListener?: (msg: { type: string }) => void }).__siteListener?.({ type: 'SITE_MOVIE:CHANGED' });
    } else callback?.({ success: true });
  });
  vi.mocked(chrome.runtime.onMessage.addListener).mockImplementation(fn => {
    (globalThis as { __siteListener?: unknown }).__siteListener = fn;
  });
});
afterEach(() => {
  dispose?.(); dispose = undefined; vi.useRealTimers();
  (globalThis as { __siteListener?: unknown }).__siteListener = undefined;
  document.body.replaceChildren(); document.head.innerHTML = '';
  history.replaceState(null, '', '/cn');
});

describe('MissAV 已浏览自动录入（对齐 JavBus）', () => {
  it('进入作品页即写入已浏览，回环不重写', async () => {
    history.replaceState(null, '', `/dm75/cn/${EXTERNAL_ID}`);
    document.body.innerHTML = detail(location.href);
    start(); await tick();
    expect(setStatusCalls()).toHaveLength(1);
    expect(setStatusCalls()[0][0]).toMatchObject({ type: 'SITE_MOVIE:SET_STATUS', ref: ref(EXTERNAL_ID), status: 'browsed' });
    expect(rows.get(EXTERNAL_ID)).toBe('browsed');
    await tick();
    expect(setStatusCalls()).toHaveLength(1);
  });

  it('「访问录入番号库」开关关闭后进入详情零自动录入', async () => {
    settings.userExperience.enableVisitRecording = false;
    history.replaceState(null, '', `/dm75/cn/${EXTERNAL_ID}`);
    document.body.innerHTML = detail(location.href);
    start(); await tick();
    expect(setStatusCalls()).toHaveLength(0);
    expect(rows.get(EXTERNAL_ID)).toBeUndefined();
  });

  it('列表页复用录入结果：已浏览徽标出现', async () => {
    history.replaceState(null, '', `/dm75/cn/${EXTERNAL_ID}`);
    document.body.innerHTML = detail(location.href);
    start(); await tick();
    expect(rows.get(EXTERNAL_ID)).toBe('browsed');
    document.body.innerHTML = `<main><div class="grid grid-cols-2">${card(EXTERNAL_ID)}</div></main>`;
    history.pushState(null, '', '/cn');
    window.dispatchEvent(new PopStateEvent('popstate'));
    await tick(); await tick();
    const badge = document.querySelector<HTMLElement>('[data-site-movie-card]')?.shadowRoot?.querySelector<HTMLElement>('.badge');
    expect(badge?.dataset.movieStatus).toBe('browsed');
  });
});
