/** @file visitRecordingGateCapture.test.ts @description G2.4 复现锁：「访问录入番号库」主开关必须管住来源资料 capture（关=什么都不录） @module tests/dom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startSiteContent } from '../../apps/extension/src/apps/content/siteContent';
import { selectContentRuntime } from '../../apps/extension/src/apps/content/contentSiteRouting';
import { createContentSiteRegistry } from '../../apps/extension/src/apps/shared/siteRegistry';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
import { getSettings } from '../../apps/extension/src/utils/storage';
vi.mock('../../apps/extension/src/utils/storage', () => ({ getSettings: vi.fn() }));

const detail = (title = 'Complete title') => `<div class="container"><h3>ABC-001 ${title}</h3><div class="movie"><a class="bigImage"><img src="/cover.jpg"></a><div class="info"><p><span class="header">ID:</span> ABC-001</p></div></div></div>`;
const javdbDetail = '<h2 class="title is-4"><strong>ABC-001</strong><span class="current-title">JavDB title</span></h2><div class="movie-panel-info"><div class="panel-block"><strong>Released Date:</strong><span class="value">2024-02-29</span></div><div class="panel-block"><strong>Duration:</strong><span class="value">120 minute(s)</span></div></div>';

let settings: typeof DEFAULT_SETTINGS;
let dispose: (() => void) | undefined;
const panel = () => document.querySelector('[data-site-movie-source]')?.shadowRoot;
const captureCalls = () => vi.mocked(chrome.runtime.sendMessage).mock.calls.filter(([m]) => (m as { type: string }).type === 'SOURCE_MOVIE:CAPTURE');
const statusCalls = () => vi.mocked(chrome.runtime.sendMessage).mock.calls.filter(([m]) => (m as { type: string }).type === 'SITE_MOVIE:SET_STATUS');
async function tick() { await vi.advanceTimersByTimeAsync(20); }
function startJavbus() {
  history.replaceState(null, '', '/ABC-001'); document.body.innerHTML = detail();
  const target = selectContentRuntime(settings, { url: location.href, document, pageInstanceId: 'gate-javbus' });
  if (target.kind !== 'site') throw new Error('Expected JavBus content');
  dispose = startSiteContent(settings, target);
}
/** JavDB 老链路（javdbSourceContent 同形）：source-only 装配，状态行由扩展既有管线负责。 */
function startJavdbSourceOnly() {
  history.replaceState(null, '', '/v/opaque'); document.body.innerHTML = javdbDetail;
  settings.routes.javdb = { primary: location.origin, alternatives: [] };
  settings.routes.javbus = { primary: 'https://www.javbus.com', alternatives: [] };
  const parsed = createContentSiteRegistry(settings).parse({ url: location.href, document, pageInstanceId: 'gate-javdb' });
  dispose = startSiteContent(settings, { kind: 'site', page: parsed }, { stateControls: false });
}

beforeEach(() => {
  vi.useFakeTimers();
  settings = structuredClone(DEFAULT_SETTINGS);
  settings.userExperience.enableSourceInfoPanel = true; // 2026-11-22 面板默认关；本文件锁访问录入主开关粒度，显式开面板
  settings.routes.javbus = { primary: location.origin, alternatives: [] };
  settings.routes.javdb = { primary: 'https://javdb.com', alternatives: [] };
  settings.emby.recognitionEnabled = false;
  vi.mocked(getSettings).mockImplementation(async () => settings);
  vi.mocked(chrome.runtime.sendMessage).mockImplementation((message, callback) => {
    const m = message as { type: string; ref?: { externalId: string }; movies?: Array<Record<string, unknown>> };
    if (m.type === 'SOURCE_MOVIE:CAPTURE') callback?.({ success: true, heads: (m.movies ?? []).map(input => ({ ...input, revision: 1, observedAt: 1 })) });
    else if (m.type === 'SITE_MOVIE:GET') callback?.({ success: true, movie: { ref: m.ref, status: 'untracked', isFavorite: false, bindingRevision: 0, authority: { kind: 'local' }, updatedAt: 0 } });
    else callback?.({ success: true });
  });
  vi.mocked(chrome.runtime.onMessage.addListener).mockImplementation(fn => {
    (globalThis as { __siteListener?: unknown }).__siteListener = fn;
  });
});
afterEach(() => {
  dispose?.(); dispose = undefined; vi.useRealTimers();
  (globalThis as { __siteListener?: unknown }).__siteListener = undefined;
  document.body.replaceChildren(); history.replaceState(null, '', '/');
});

describe('访问录入主开关 × 来源资料 capture', () => {
  it('主开默认开：JavBus 详情 capture、面板、状态行照录（零变化硬闸基线）', async () => {
    startJavbus(); await tick();
    expect(captureCalls()).toHaveLength(1);
    expect(panel()?.textContent).toContain('已保存');
    expect(statusCalls()).toHaveLength(1);
  });

  it('主开关闭：JavBus 详情零 capture、不注入面板、状态行不写（G2.4 复现）', async () => {
    settings.userExperience.enableVisitRecording = false;
    startJavbus(); await tick();
    expect(captureCalls()).toHaveLength(0);
    expect(panel()).toBeUndefined();
    expect(statusCalls()).toHaveLength(0);
  });

  it('主开+子开关关闭：状态行停写但 capture 照录（子开关只管详情页状态路径粒度）', async () => {
    settings.userExperience.enableVisitRecordingDetail = false;
    startJavbus(); await tick();
    expect(captureCalls()).toHaveLength(1);
    expect(statusCalls()).toHaveLength(0);
  });

  it('主开关闭：JavDB source-only 模式同样零 capture、不注入面板', async () => {
    settings.userExperience.enableVisitRecording = false;
    startJavdbSourceOnly(); await tick();
    expect(captureCalls()).toHaveLength(0);
    expect(panel()).toBeUndefined();
  });

  it('主开默认开：JavDB source-only 采集照录（老链路零变化基线）', async () => {
    startJavdbSourceOnly(); await tick();
    expect(captureCalls()).toHaveLength(1);
    expect(panel()?.textContent).toContain('JavDB title');
  });

  it('运行中关闭主开：settings-updated 即释放面板，后续页面变化不再采集', async () => {
    startJavbus(); await tick();
    expect(captureCalls()).toHaveLength(1); expect(panel()?.textContent).toContain('已保存');
    settings.userExperience.enableVisitRecording = false;
    (globalThis as { __siteListener?: (msg: { type: string }) => void }).__siteListener?.({ type: 'settings-updated' });
    await tick(); await tick();
    expect(panel()).toBeUndefined();
    document.querySelector('h3')?.replaceChildren(document.createTextNode('ABC-001 Changed title'));
    await tick();
    expect(captureCalls()).toHaveLength(1);
  });
});
