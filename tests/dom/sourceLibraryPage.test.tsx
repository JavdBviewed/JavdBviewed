/** @file sourceLibraryPage.test.tsx @description 来源资料检索、失败与切页响应隔离 @module tests/dom */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { SourcesPage } from '../../apps/extension/src/apps/dashboard/pages/sources/SourcesPage';
import { sendRuntimeMessage } from '../../apps/extension/src/platform/browser/runtimeMessages';
vi.mock('../../apps/extension/src/platform/browser/runtimeMessages',()=>({sendRuntimeMessage:vi.fn()}));
const send = vi.mocked(sendRuntimeMessage);
(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
let root: Root | undefined; let host: HTMLDivElement;
const item = (key: string, title = key) => ({key,title,code:'ABC-001',ref:{siteId:'javbus',kind:'movie',externalId:key},localeHint:'und',revision:1,observedAt:1});
async function mount(active = true) {
  if (!root) {host = document.createElement('div');document.body.append(host);root=createRoot(host);}
  await act(async()=>{root?.render(createElement(SourcesPage,{isActive:active}));});
}
function button(text: string) { const found=[...host.querySelectorAll('button')].find(el=>el.textContent===text || el.getAttribute('aria-label')===text);if(!found) throw new Error(`missing button ${text}`);return found; }
async function click(text: string) {await act(async()=>{button(text).click();});}
afterEach(async()=>{await act(async()=>root?.unmount());root=undefined;host?.remove();vi.resetAllMocks();});
it('shows safely rendered summaries and retains a continuation for an empty search slice',async()=>{
  send.mockResolvedValueOnce({success:true,page:{items:[item('one','<img src=x onerror=alert(1)>')],nextCursor:{after:'one',query:'',siteId:''}}});
  await mount();expect(host.textContent).toContain('<img src=x onerror=alert(1)>');expect(host.querySelector('img')).toBeNull();
  send.mockResolvedValueOnce({success:true,page:{items:[],nextCursor:{after:'two',query:'',siteId:''}}});
  await click('下一页');expect(host.textContent).toContain('仍有资料可继续查找');expect(button('下一页').disabled).toBe(false);
  expect(send.mock.calls[1][0]).toMatchObject({type:'SOURCE_MOVIE:QUERY',cursor:{after:'one'}});
});
it('preserves visible results on failure and retries the failed page',async()=>{
  send.mockResolvedValueOnce({success:true,page:{items:[item('one')],nextCursor:{after:'one',query:'',siteId:''}}});await mount();
  send.mockRejectedValueOnce(new Error('offline'));await click('下一页');expect(host.textContent).toContain('one');expect(host.textContent).toContain('读取失败');
  send.mockResolvedValueOnce({success:true,page:{items:[item('two')],nextCursor:null}});await click('重试');expect(host.textContent).toContain('two');expect(host.textContent).not.toContain('第 1 页');
});
it('does not apply a response after the tab is hidden; restore refreshes the query',async()=>{
  let resolve: (value:unknown)=>void = ()=>{};send.mockImplementationOnce(()=>new Promise(done=>{resolve=done;}));await mount();await mount(false);
  await act(async()=>{resolve({success:true,page:{items:[item('stale')],nextCursor:null}});});expect(host.textContent).not.toContain('stale');
  send.mockResolvedValueOnce({success:true,page:{items:[item('fresh')],nextCursor:null}});await mount();expect(host.textContent).toContain('fresh');
});
it('discards a late detail response when another source is selected',async()=>{
  send.mockResolvedValueOnce({success:true,page:{items:[item('one'),item('two')],nextCursor:null}});await mount();
  let resolve: (value:unknown)=>void=()=>{};
  send.mockImplementationOnce(()=>new Promise(done=>{resolve=done;}));await click('ABC-001 · one');
  send.mockResolvedValueOnce({success:true,head:null});await click('ABC-001 · two');
  await act(async()=>{resolve({success:true,head:{...item('one'),fields:{title:{value:'stale detail',coverage:'complete'}},sourceUrl:'https://www.javbus.com/one'}});});
  expect(host.textContent).not.toContain('stale detail');expect(host.textContent).toContain('这份资料已不存在');
});
it('keeps the old page number after a failed page and commits it only on successful retry',async()=>{
  send.mockResolvedValueOnce({success:true,page:{items:[item('one')],nextCursor:{after:'one',query:'',siteId:''}}});await mount();
  send.mockRejectedValueOnce(new Error('failed'));await click('下一页');expect(host.textContent).toContain('第 1 页');
  send.mockResolvedValueOnce({success:true,page:{items:[item('two')],nextCursor:null}});await click('重试');expect(host.textContent).toContain('第 2 页');
});
it('uses committed filters for pagination even if the search draft has changed',async()=>{
  send.mockResolvedValueOnce({success:true,page:{items:[item('one')],nextCursor:{after:'one',query:'',siteId:''}}});await mount();
  const input=host.querySelector<HTMLInputElement>('[aria-label="搜索来源资料"]');if(!input) throw new Error('input missing');
  await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set?.call(input,'NEW');input.dispatchEvent(new Event('input',{bubbles:true}));});
  send.mockResolvedValueOnce({success:true,page:{items:[item('two')],nextCursor:null}});await click('下一页');
  expect(send.mock.calls.at(-1)?.[0]).toMatchObject({query:'',cursor:{query:''}});
});
