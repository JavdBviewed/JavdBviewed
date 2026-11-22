/** @file sourceMovieRuntime.test.ts @description 来源资料在实际页面入口中的保存与反馈 @module tests/dom */
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { startSiteContent } from '../../apps/extension/src/apps/content/siteContent';
import { selectContentRuntime } from '../../apps/extension/src/apps/content/contentSiteRouting';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
vi.mock('../../apps/extension/src/utils/storage', () => ({ getSettings: vi.fn() }));
const detail = (title = 'Complete title') => `<div class="container"><h3>ABC-001 ${title}</h3><div class="movie"><a class="bigImage"><img src="/cover.jpg"></a><div class="info"><p><span class="header">ID:</span> ABC-001</p></div></div></div>`;
let dispose: (() => void) | undefined;
let fail: boolean;
const panel = () => document.querySelector('[data-site-movie-source]')?.shadowRoot;
async function tick() { await vi.advanceTimersByTimeAsync(0); }
function start() {
  const settings = structuredClone(DEFAULT_SETTINGS); settings.userExperience.enableSourceInfoPanel = true; /* 2026-11-22 面板默认关，显式开 */ settings.routes.javbus = { primary: location.origin, alternatives: [] }; settings.routes.javdb = { primary: 'https://javdb.com', alternatives: [] }; settings.emby.recognitionEnabled = false;
  const target = selectContentRuntime(settings, { url: location.href, document, pageInstanceId: 'source' });
  if (target.kind !== 'site') throw new Error('Expected content'); dispose = startSiteContent(settings, target);
}
beforeEach(() => {
  vi.useFakeTimers(); fail = false; history.replaceState(null, '', '/ABC-001'); document.body.innerHTML = detail();
  vi.mocked(chrome.runtime.sendMessage).mockImplementation((message, cb) => {
    if (message.type === 'SOURCE_MOVIE:CAPTURE') {
      cb?.(fail ? { success: false, error: '来源资料保存失败，请重试' } : { success: true, heads: message.movies.map((input: Record<string, unknown>) => ({ ...input, revision: 1, observedAt: 1 })) });
    } else cb?.({ success: true, movie: { ref: message.ref, status: 'untracked', bindingRevision: 0, authority: { kind: 'local' }, updatedAt: 0 } });
  });
});
afterEach(() => { dispose?.(); dispose = undefined; vi.useRealTimers(); history.replaceState(null, '', '/'); });
it('captures parsed source data once and shows it without changing a watching state', async () => {
  start(); await tick();
  const calls = vi.mocked(chrome.runtime.sendMessage).mock.calls.filter(([m]) => m.type === 'SOURCE_MOVIE:CAPTURE');
  expect(calls).toHaveLength(1); expect(calls[0][0].movies[0]).toMatchObject({ ref: { siteId: 'javbus', externalId: 'ABC-001' }, localeHint: 'und', fields: { title: { value: 'Complete title', coverage: 'complete' }, code: { value: 'ABC-001' } } });
  expect(panel()?.textContent).toContain('Complete title'); expect(panel()?.textContent).toContain('已保存');
  // 3.0 起 JavBus 详情声明进入即录入：来源捕获本身不写状态，面板按能力位自动写一次「已浏览」。
  const statusCalls = vi.mocked(chrome.runtime.sendMessage).mock.calls.filter(([m]) => m.type === 'SITE_MOVIE:SET_STATUS');
  expect(statusCalls).toHaveLength(1); expect(statusCalls[0][0]).toMatchObject({ status: 'browsed' });
  document.querySelector('.info')?.append(' extra'); await tick();
  expect(vi.mocked(chrome.runtime.sendMessage).mock.calls.filter(([m]) => m.type === 'SOURCE_MOVIE:CAPTURE')).toHaveLength(1);
});
it('reports a failed capture and retries explicitly while keeping status controls available', async () => {
  fail = true; start(); await tick(); expect(panel()?.textContent).toContain('保存失败');
  expect(document.querySelector('[data-site-movie-status]')?.shadowRoot?.querySelector<HTMLButtonElement>('[data-status="want"]')?.disabled).toBe(false);
  fail = false; panel()?.querySelector<HTMLButtonElement>('button')?.click(); await tick(); expect(panel()?.textContent).toContain('已保存');
});
it('ignores a late result on navigation and releases owned source controls', async () => {
  let reply: ((r: unknown) => void) | undefined;
  vi.mocked(chrome.runtime.sendMessage).mockImplementation((message, cb) => { if (message.type === 'SOURCE_MOVIE:CAPTURE') reply = cb; else cb?.({success:true}); });
  start(); await tick(); expect(panel()).toBeTruthy();
  history.pushState(null, '', '/forum/'); window.dispatchEvent(new PopStateEvent('popstate')); await tick();
  reply?.({ success: true, heads: [] }); await tick(); expect(panel()).toBeUndefined();
});
it('restores saved feedback when the native detail nodes are replaced with identical content', async () => {
  start(); await tick(); document.body.innerHTML = detail(); await tick();
  expect(panel()?.textContent).toContain('已保存'); expect(panel()?.textContent).toContain('Complete title');
  expect(vi.mocked(chrome.runtime.sendMessage).mock.calls.filter(([m])=>m.type==='SOURCE_MOVIE:CAPTURE')).toHaveLength(1);
});
it('runs source-only mode on JavDB while retaining its existing status ownership', async () => {
  history.replaceState(null,'','/v/opaque');
  document.body.innerHTML='<h2 class="title is-4"><strong>ABC-001</strong><span class="current-title">JavDB title</span></h2><div class="movie-panel-info"><div class="panel-block"><strong>Released Date:</strong><span class="value">2024-02-29</span></div><div class="panel-block"><strong>Duration:</strong><span class="value">120 minute(s)</span></div></div>';
  const settings=structuredClone(DEFAULT_SETTINGS);settings.userExperience.enableSourceInfoPanel=true;settings.routes.javdb={primary:location.origin,alternatives:[]};settings.routes.javbus={primary:'https://www.javbus.com',alternatives:[]};settings.emby.recognitionEnabled=false;
  const { createContentSiteRegistry } = await import('../../apps/extension/src/apps/shared/siteRegistry');
  const parsed=createContentSiteRegistry(settings).parse({url:location.href,document,pageInstanceId:'javdb-source'});
  dispose=startSiteContent(settings,{kind:'site',page:parsed},{stateControls:false});await tick();
  expect(panel()?.textContent).toContain('JavDB title');expect(panel()?.textContent).toContain('2024-02-29');expect(panel()?.textContent).toContain('120 分钟');
  expect(document.querySelector('[data-site-movie-status]')).toBeNull();
  expect(vi.mocked(chrome.runtime.sendMessage).mock.calls.some(([m])=>m.type.startsWith('SITE_MOVIE:'))).toBe(false);
  document.querySelector('.current-title')?.replaceChildren(document.createTextNode('Changed JavDB title'));await tick();expect(panel()?.textContent).toContain('Changed JavDB title');
});

it('captures proof-only changes and an explicit unknown without relying on title or code changes', async () => {
  const script=document.createElement('script');
  const declaration=(value:string)=>`var gid = 123; var uc = ${value}; var img = '${location.origin}/cover.jpg';`;
  script.textContent=declaration('0');document.body.append(script);start();await tick();
  script.textContent=declaration('1');await tick();
  script.textContent=declaration('0');await tick();
  script.remove();await tick();
  const messages=vi.mocked(chrome.runtime.sendMessage).mock.calls.filter(([m])=>m.type==='SOURCE_MOVIE:CAPTURE');
  expect(messages.map(([m])=>m.movies[0].identity.facts)).toEqual([
    [{name:'javbus.uc',value:'0'}],[{name:'javbus.uc',value:'1'}],[{name:'javbus.uc',value:'0'}],[],
  ]);
  expect(messages.every(([m])=>m.movies[0].fields.code.value==='ABC-001' && m.movies[0].fields.title.value==='Complete title')).toBe(true);
});
