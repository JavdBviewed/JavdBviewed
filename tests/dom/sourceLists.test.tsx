/**
 * @file sourceLists.test.tsx
 * @description 清单混合成员、按站点归拢与失败保留
 * @module tests/dom
 *
 * 12-06 这段从已撤下入口的「来源资料」页搬到收藏中心（信息库 → 收藏中心 → 按站点）：
 * 用例一条没删、判据一条没放宽，只有组件的引入路径跟着落点改了；
 * 「站点归拢」的断言是搬到收藏中心后新增的（原来那页只按后台返回顺序平铺）。
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { SourceLists, groupListMembersBySite } from '../../apps/extension/src/apps/dashboard/components/SourceLists';
import { sendRuntimeMessage } from '../../apps/extension/src/platform/browser/runtimeMessages';
vi.mock('../../apps/extension/src/platform/browser/runtimeMessages', () => ({ sendRuntimeMessage: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root | undefined;let host: HTMLDivElement;
afterEach(async () => { await act(async () => root?.unmount());host?.remove();root = undefined;vi.resetAllMocks(); });
it('shows both member types and preserves the list when a removal fails', async () => {
 const page = { list: { id: 'L', name: 'One' }, items: [{ key: 'old', kind: 'legacy', id: 'old', title: 'Old movie', status: 'viewed' }, { key: 'new', kind: 'source', ref: { siteId: 'javbus', kind: 'movie', externalId: 'ABC-001' }, bindingRevision: 0, title: '<new>', status: 'want' }], nextCursor: null };
 vi.mocked(sendRuntimeMessage).mockImplementation(async m => m.type === 'SITE_LIST:OPTIONS' ? { success: true, lists: [{ id: 'L', name: 'One' }] } : m.type === 'SITE_LIST:QUERY' ? { success: true, page } : { success: false, error: 'offline' });
 host=document.createElement('div');document.body.append(host);root=createRoot(host);await act(async () => root?.render(createElement(SourceLists, { initialListId: 'L', refreshKey: 0 })));
 expect(host.textContent).toContain('Old movie');expect(host.textContent).toContain('<new>');expect(host.querySelector('new')).toBeNull();
 const remove=host.querySelector<HTMLButtonElement>('button[aria-label="移出清单 old"]');expect(remove).not.toBeNull();await act(async () => remove?.click());expect(host.textContent).toContain('未成功');expect(host.querySelectorAll('article')).toHaveLength(2);
 expect(sendRuntimeMessage).toHaveBeenLastCalledWith({ type: 'SITE_LIST:REMOVE_LEGACY', listId: 'L', videoId: 'old' });
});

it('groups mixed members by the site each one came from, with the legacy library kept apart', async () => {
 const page = { list: { id: 'L', name: 'One' }, items: [
  { key: 'old', kind: 'legacy', id: 'old', title: 'Old movie', status: 'viewed' },
  { key: 'bus', kind: 'source', ref: { siteId: 'javbus', kind: 'movie', externalId: 'ABC-001' }, bindingRevision: 0, title: 'From JavBus', status: 'want' },
  { key: 'miss', kind: 'source', ref: { siteId: 'missav', kind: 'movie', externalId: 'ABC-002' }, bindingRevision: 0, title: 'From MissAV', status: 'want' },
  { key: 'bus2', kind: 'source', ref: { siteId: 'javbus', kind: 'movie', externalId: 'ABC-003' }, bindingRevision: 0, title: 'Another JavBus', status: 'want' },
 ], nextCursor: null };
 vi.mocked(sendRuntimeMessage).mockImplementation(async m => m.type === 'SITE_LIST:OPTIONS' ? { success: true, lists: [{ id: 'L', name: 'One' }] } : m.type === 'SITE_LIST:QUERY' ? { success: true, page } : { success: false, error: 'offline' });
 host = document.createElement('div'); document.body.append(host); root = createRoot(host);
 await act(async () => root?.render(createElement(SourceLists, { initialListId: 'L', refreshKey: 0 })));
 const sections = Array.from(host.querySelectorAll('[data-site-group]'));
 expect(sections.map(section => section.getAttribute('data-site-group'))).toEqual(['番号库', 'javbus', 'missav']);
 expect(sections[0]?.textContent).toContain('番号库 · 1 部');
 expect(sections[1]?.textContent).toContain('JavBus · 2 部');
 expect(sections[1]?.textContent).toContain('From JavBus');
 expect(sections[1]?.textContent).toContain('Another JavBus');
 expect(sections[2]?.textContent).toContain('MissAV · 1 部');
 expect(host.textContent).toContain('本页 4 部');
 // 归拢只数这次读到的条目：后台返回的旧库在前、各站在后，这里不重排。
 expect(groupListMembersBySite(page.items as never).map(group => group.key)).toEqual(['番号库', 'javbus', 'missav']);
});

it('narrows the list down to one site and back without asking for anything new', async () => {
 const page = { list: { id: 'L', name: 'One' }, items: [
  { key: 'old', kind: 'legacy', id: 'old', title: 'Old movie', status: 'viewed' },
  { key: 'bus', kind: 'source', ref: { siteId: 'javbus', kind: 'movie', externalId: 'ABC-001' }, bindingRevision: 0, title: 'From JavBus', status: 'want' },
 ], nextCursor: null };
 vi.mocked(sendRuntimeMessage).mockImplementation(async m => m.type === 'SITE_LIST:OPTIONS' ? { success: true, lists: [{ id: 'L', name: 'One' }] } : m.type === 'SITE_LIST:QUERY' ? { success: true, page } : { success: false, error: 'offline' });
 host = document.createElement('div'); document.body.append(host); root = createRoot(host);
 await act(async () => root?.render(createElement(SourceLists, { initialListId: 'L', refreshKey: 0 })));
 await act(async () => (host.querySelector('button[aria-label="只看这一站 JavBus"]') as HTMLButtonElement).click());
 expect(host.querySelectorAll('[data-site-group]')).toHaveLength(1);
 expect(host.textContent).toContain('只看 JavBus 的记录');
 expect(host.textContent).toContain('From JavBus');
 expect(host.textContent).not.toContain('Old movie');
 // 只看某一站与撤回都是本地筛选：不为此多发一次查询，也不冒出新的消息类型。
 const queries = () => sendRuntimeMessage.mock.calls.filter(([m]) => (m as { type: string }).type === 'SITE_LIST:QUERY').length;
 const queriesAfterOpen = queries();
 expect(queriesAfterOpen).toBeGreaterThan(0);
 await act(async () => (Array.from(host.querySelectorAll('button')).find(button => button.textContent === '看全部站点') as HTMLButtonElement).click());
 expect(host.querySelectorAll('[data-site-group]')).toHaveLength(2);
 expect(queries()).toBe(queriesAfterOpen);
 expect(new Set(sendRuntimeMessage.mock.calls.map(([m]) => (m as { type: string }).type))).toEqual(new Set(['SITE_LIST:OPTIONS', 'SITE_LIST:QUERY']));
});

it('discloses group list removal and sends the visible token rather than silently reauthorizing',async()=>{
 const group={token:'a'.repeat(64),count:2,conflicts:{status:true,favorite:false,lists:['L']}};
 const ref={siteId:'javbus',kind:'movie',externalId:'ABC-001'};
 const page={list:{id:'L',name:'One'},items:[{key:'new',kind:'source',ref,bindingRevision:0,title:'Synthetic',status:'want',group}],nextCursor:null};
 vi.mocked(sendRuntimeMessage).mockImplementation(async m=>m.type==='SITE_LIST:OPTIONS'?{success:true,lists:[{id:'L',name:'One'}]}:m.type==='SITE_LIST:QUERY'?{success:true,page}:{success:false,error:'changed'});
 host=document.createElement('div');document.body.append(host);root=createRoot(host);await act(async()=>root?.render(createElement(SourceLists,{initialListId:'L',refreshKey:0})));
 expect(host.textContent).toContain('移除会应用到这组来源');expect(host.textContent).toContain('清单选择不一致');expect(host.textContent).toContain('状态有分歧');
 await act(async()=>host.querySelector<HTMLButtonElement>('button[aria-label="移出清单 ABC-001"]')?.click());
 expect(sendRuntimeMessage).toHaveBeenLastCalledWith({type:'SITE_MOVIE:SET_LIST',ref,listId:'L',included:false,expectedBindingRevision:0,expectedGroupToken:group.token});
});
