import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SourceProjectionPanel } from '../../apps/extension/src/apps/dashboard/pages/sources/SourceProjectionPanel';
const send=vi.hoisted(()=>vi.fn());
vi.mock('../../apps/extension/src/platform/browser/runtimeMessages',()=>({sendRuntimeMessage:send}));
let host:HTMLDivElement;let root:ReturnType<typeof createRoot>;
const candidate=(value:string)=>({value,coverage:'complete',sources:[{key:'a',ref:{siteId:'javbus',kind:'movie',externalId:'A'},sourceUrl:'https://www.javbus.com/A',localeHint:'und',coverage:'complete'}]});
const projection=(key='one')=>({anchorKey:key,basis:'explicit-legacy',members:[{siteId:'javbus',kind:'movie',externalId:'A'},{siteId:'future-site',kind:'movie',externalId:'A'}],sourceCount:2,fields:{title:{selected:candidate('<img src=x>'),candidates:[candidate('<img src=x>'),candidate('Another title')],hasDifferences:true}}});
beforeEach(()=>{(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;send.mockReset();host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(()=>{act(()=>root.unmount());host.remove();});
async function render(key='one',refreshKey=0){await act(async()=>root.render(<SourceProjectionPanel sourceKey={key} refreshKey={refreshKey}/>));}
async function click(text:string){await act(async()=>{const button=[...host.querySelectorAll('button')].find(b=>b.textContent===text);if(!button)throw Error('missing button');button.click();});}
describe('source projection comparison',()=>{
 it('loads only on explicit open, preserves safe differing values and links each source',async()=>{
  send.mockResolvedValue({success:true,projection:projection()});await render();expect(send).not.toHaveBeenCalled();await click('比较关联资料');
  expect(host.textContent).toContain('2 个影片来源');expect(host.textContent).toContain('来源值不同');expect(host.textContent).toContain('Another title');expect(host.querySelector('img')).toBeNull();
  expect(send).toHaveBeenCalledWith({type:'SOURCE_MOVIE:PROJECT',key:'one'});expect(host.querySelector('details')).not.toBeNull();
 });
 it('retries without touching source or user status and refreshes when binding changes',async()=>{
  send.mockResolvedValueOnce({success:false,error:'read'}).mockResolvedValue({success:true,projection:projection()});await render();await click('比较关联资料');expect(host.textContent).toContain('读取失败');
  await click('刷新比较');expect(host.textContent).toContain('2 个影片来源');await render('one',1);expect(send).toHaveBeenCalledTimes(3);
  expect(send.mock.calls.every(([request])=>request.type==='SOURCE_MOVIE:PROJECT')).toBe(true);
 });
 it('shows excluded conflicting association candidates without changing member count',async()=>{
  send.mockResolvedValue({success:true,projection:{...projection(),basis:'proven-identity',conflicts:[{key:'a',reason:'edition'},{key:'b',reason:'code'}]}});await render();await click('比较关联资料');
  expect(host.textContent).toContain('有 2 个候选来源番号或分类不一致，未自动对应，各自保留。');
  expect(host.textContent).toContain('2 个影片来源');
 });
  it('ignores a result from a previous source after the selected source changes',async()=>{
  let resolve:(value:unknown)=>void=()=>{};send.mockImplementationOnce(()=>new Promise(done=>{resolve=done;}));await render();await click('比较关联资料');
  send.mockResolvedValue({success:true,projection:projection('two')});await render('two');await act(async()=>resolve({success:true,projection:{...projection(),sourceCount:99}}));
  expect(host.textContent).not.toContain('99');expect(send.mock.calls.at(-1)?.[0].key).toBe('two');
 });
});

it('explains automatic identity separately from manual correspondence without claiming status synchronization',async()=>{
 send.mockResolvedValue({success:true,projection:{...projection(),basis:'proven-identity'}});await render();await click('比较关联资料');
 expect(host.textContent).toContain('按来源身份依据自动识别');
 expect(host.textContent).toContain('影片状态保留');
 expect(send.mock.calls.every(([request])=>request.type==='SOURCE_MOVIE:PROJECT')).toBe(true);
});
