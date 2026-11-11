/** @file sourceMovieActions.test.tsx @description 来源详情复用状态命令及明确关联，失败不假成功 @module tests/dom */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { SourceMovieActions } from '../../apps/extension/src/apps/dashboard/pages/sources/SourceMovieActions';
import { requestLocalMovie } from '../../apps/extension/src/features/workMetadata/localMovieClient';
import type { SourceMovieHead } from '../../apps/extension/src/shared/protocols/sourceMovie';
import type { SiteMovieView } from '../../apps/extension/src/shared/protocols/siteMovie';
vi.mock('../../apps/extension/src/features/workMetadata/localMovieClient',()=>({requestLocalMovie:vi.fn()}));
const request = vi.mocked(requestLocalMovie);
(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
const head: SourceMovieHead = { key:'source-one',ref:{siteId:'javbus',kind:'movie',externalId:'ABC-001'},localeHint:'und',sourceUrl:'https://www.javbus.com/ABC-001',schemaVersion:1,signature:'s',revision:1,observedAt:1,fields:{code:{value:'ABC-001',coverage:'complete'}} };
const view: SiteMovieView = {ref:head.ref,status:'want',updatedAt:1,bindingRevision:2,authority:{kind:'local'}};
let root: Root | undefined; let host: HTMLDivElement;
async function mount(movie: SiteMovieView = view) {
  request.mockResolvedValueOnce({movie}); host=document.createElement('div');document.body.append(host);root=createRoot(host);
  await act(async()=>{root?.render(createElement(SourceMovieActions,{head}));});
}
function button(text:string) { const b=[...host.querySelectorAll('button')].find(b=>b.textContent===text || b.getAttribute('aria-label')===text);if(!b) throw new Error(`button missing: ${text}`);return b; }
async function click(text:string) {await act(async()=>button(text).click());}
afterEach(async()=>{await act(async()=>root?.unmount());host?.remove();root=undefined;vi.resetAllMocks();});
it('retains the saved status on failed writes and re-reads before retrying a changed association',async()=>{
  await mount();request.mockRejectedValueOnce(new Error('关联已变化，请重新读取后操作'));await click('已看');
  expect(button('想看').getAttribute('aria-pressed')).toBe('true');expect(host.textContent).toContain('关联已变化');
  request.mockResolvedValueOnce({movie:{...view,bindingRevision:3,status:'browsed'}});await click('重新读取状态');
  request.mockResolvedValueOnce({movie:{...view,bindingRevision:3,status:'viewed'}});await click('已看');
  expect(request.mock.calls.at(-1)?.[0]).toMatchObject({type:'SITE_MOVIE:SET_STATUS',expectedBindingRevision:3});
  expect(button('已看').getAttribute('aria-pressed')).toBe('true');
});
it('requires an explicit confirmation of the exact selected legacy id before binding',async()=>{
  await mount();request.mockResolvedValueOnce({candidates:[{id:'opaque-id',title:'Old record',status:'viewed',videoCode:'ABC-001'}]});
  await act(async()=>{host.querySelector('form')?.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));});
  await click('ABC-001 · Old record');expect(request.mock.calls.some(([q])=>q.type==='SITE_MOVIE:BIND')).toBe(false);
  expect(host.textContent).toContain('opaque-id');
  request.mockResolvedValueOnce({movie:{...view,bindingRevision:3,authority:{kind:'legacy',legacyRecordId:'opaque-id'}}});await click('确认关联');
  expect(request.mock.calls.at(-1)?.[0]).toMatchObject({type:'SITE_MOVIE:BIND',legacyRecordId:'opaque-id',expectedBindingRevision:2});
  expect(host.textContent).not.toContain('确认关联');
});
it('lets users unlink a missing legacy target without reviving it',async()=>{
  await mount({...view,status:null,authority:{kind:'unavailable',legacyRecordId:'gone'}});
  expect(button('已看').disabled).toBe(true);
  request.mockResolvedValueOnce({movie:{...view,bindingRevision:3}});await click('解除关联');
  expect(request.mock.calls.at(-1)?.[0]).toMatchObject({type:'SITE_MOVIE:UNBIND',expectedBindingRevision:2});
  expect(button('已看').disabled).toBe(false);
});
it('shows existing media and private details only for an explicit legacy association',async()=>{
  await mount({...view,authority:{kind:'legacy',legacyRecordId:'old'},media:{state:'ready',inLibrary:true,realWatched:true,pinned:{realWatched:true}},shared:{isFavorite:true,tags:['tag'],userTags:['custom'],notes:'<img src=x onerror=alert(1)>',userNotes:'review',userRating:4}});
  expect(host.textContent).toContain('真实已看（手动）');expect(host.textContent).toContain('custom');expect(host.textContent).toContain('review');
  expect(host.querySelector('img')).toBeNull();
  request.mockResolvedValueOnce({movie:{...view,bindingRevision:3}});await click('解除关联');
  expect(host.textContent).not.toContain('review');expect(host.textContent).not.toContain('真实已看');
});
it('can retry the initial read failure instead of leaving controls permanently unavailable',async()=>{
  request.mockRejectedValueOnce(new Error('storage'));await mount();
  request.mockResolvedValueOnce({movie:view});await click('重新读取状态');expect(button('已看').disabled).toBe(false);
});
it('keeps the search query stable while its candidate lookup is pending', async () => {
  await mount();
  let finish: (value: unknown) => void = () => {};
  request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await act(async () => { host.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  expect(host.querySelector<HTMLInputElement>('[aria-label="查找已有记录"]')?.disabled).toBe(true);
  await act(async () => { finish({ candidates: [] }); });
  expect(host.querySelector<HTMLInputElement>('[aria-label="查找已有记录"]')?.disabled).toBe(false);
});
it('explains an exact source match and carries its displayed target through state changes',async()=>{
  const exact = {...view,bindingRevision:0,authority:{kind:'legacy' as const,legacyRecordId:'exact-old',title:'Original',via:'same-source' as const}};
  await mount(exact);expect(host.textContent).toContain('已按原站页面对应');
  request.mockResolvedValueOnce({movie:{...exact,status:'viewed'}});await click('已看');
  expect(request.mock.calls.at(-1)?.[0]).toMatchObject({type:'SITE_MOVIE:SET_STATUS',expectedSourceRecordId:'exact-old',expectedBindingRevision:0});
  request.mockResolvedValueOnce({movie:{...view,bindingRevision:1}});await click('解除关联');
  expect(request.mock.calls.at(-1)?.[0]).toMatchObject({type:'SITE_MOVIE:UNBIND',expectedSourceRecordId:'exact-old'});
  expect(host.textContent).toContain('独立的拓展状态');
});

it('shows automatic group scope and conflicts and carries its read token on every explicit action',async()=>{
 const group={token:'a'.repeat(64),count:2,conflicts:{status:true,favorite:true,lists:['one']}};
 const shared:SiteMovieView={...view,bindingRevision:0,status:null,isFavorite:null,group};
 await mount(shared);expect(host.textContent).toContain('已识别 2 个同作品来源');expect(host.textContent).toContain('观看状态、收藏、清单存在不同选择');
 request.mockResolvedValue({movie:shared});await click('已看');expect(request.mock.calls.at(-1)?.[0]).toMatchObject({expectedGroupToken:group.token,status:'viewed'});
 await click('拓展收藏');expect(request.mock.calls.at(-1)?.[0]).toMatchObject({expectedGroupToken:group.token,isFavorite:true});
 await click('不再自动关联此来源');expect(request.mock.calls.at(-1)?.[0]).toMatchObject({expectedGroupToken:group.token,type:'SITE_MOVIE:UNBIND'});
});
it('explains automatic legacy reuse and retains proof and target conditions on unlink',async()=>{
 const group={token:'a'.repeat(64),count:2,conflicts:{status:false,favorite:false,lists:[]}};
 const shared:SiteMovieView={...view,bindingRevision:0,group,authority:{kind:'legacy',legacyRecordId:'old',via:'proven-identity'}};
 await mount(shared);expect(host.textContent).toContain('已按作品依据共用记录');expect(host.textContent).toContain('已识别 2 个同作品来源');expect([...host.querySelectorAll('button')].filter(button=>button.textContent==='解除关联')).toHaveLength(0);
 request.mockResolvedValueOnce({movie:shared});await click('已看');expect(request.mock.calls.at(-1)?.[0]).toMatchObject({expectedGroupToken:group.token,expectedSourceRecordId:'old',status:'viewed'});
 request.mockResolvedValueOnce({movie:{...view,bindingRevision:1}});await click('不再自动关联此来源');expect(request.mock.calls.at(-1)?.[0]).toMatchObject({type:'SITE_MOVIE:UNBIND',expectedGroupToken:group.token,expectedSourceRecordId:'old'});
});
it('requires confirmation of an exact saved source and its target revision',async()=>{
 await mount();const picker=host.querySelector('[data-source-binding-picker]')!;
 const target={ref:{siteId:'missav',kind:'movie' as const,externalId:'abc-001-variant'},title:'Target source',bindingRevision:3};
 request.mockResolvedValueOnce({sourceCandidates:[target]});await act(async()=>picker.querySelector('form')?.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
 await click('missav · abc-001-variant · Target source');expect(request.mock.calls.some(([q])=>q.type==='SITE_MOVIE:BIND_SOURCE')).toBe(false);
 request.mockResolvedValueOnce({movie:{...view,bindingRevision:3}});await click('确认共用作品');
 expect(request.mock.calls.at(-1)?.[0]).toMatchObject({type:'SITE_MOVIE:BIND_SOURCE',targetRef:target.ref,expectedTargetBindingRevision:3,expectedBindingRevision:2});
});
