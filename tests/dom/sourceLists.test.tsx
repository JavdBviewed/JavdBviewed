/** @file sourceLists.test.tsx @description 清单混合成员与失败保留 @module tests/dom */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { SourceLists } from '../../apps/extension/src/apps/dashboard/pages/sources/SourceLists';
import { sendRuntimeMessage } from '../../apps/extension/src/platform/browser/runtimeMessages';
vi.mock('../../apps/extension/src/platform/browser/runtimeMessages', () => ({ sendRuntimeMessage: vi.fn() }));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;let host: HTMLDivElement;
afterEach(async () => { await act(async () => root?.unmount());host?.remove();root = undefined;vi.resetAllMocks(); });
it('shows both member types and preserves the list when a removal fails', async () => {
 const page = { list: { id: 'L', name: 'One' }, items: [{ key: 'old', kind: 'legacy', id: 'old', title: 'Old movie', status: 'viewed' }, { key: 'new', kind: 'source', ref: { siteId: 'javbus', kind: 'movie', externalId: 'ABC-001' }, bindingRevision: 0, title: '<new>', status: 'want' }], nextCursor: null };
 vi.mocked(sendRuntimeMessage).mockImplementation(async m => m.type === 'SITE_LIST:OPTIONS' ? { success: true, lists: [{ id: 'L', name: 'One' }] } : m.type === 'SITE_LIST:QUERY' ? { success: true, page } : { success: false, error: 'offline' });
 host=document.createElement('div');document.body.append(host);root=createRoot(host);await act(async () => root!.render(createElement(SourceLists, { initialListId: 'L', refreshKey: 0 })));
 expect(host.textContent).toContain('Old movie');expect(host.textContent).toContain('<new>');expect(host.querySelector('new')).toBeNull();
 const remove=host.querySelector<HTMLButtonElement>('button[aria-label="移出清单 old"]')!;await act(async () => remove.click());expect(host.textContent).toContain('未成功');expect(host.querySelectorAll('article')).toHaveLength(2);
 expect(sendRuntimeMessage).toHaveBeenLastCalledWith({ type: 'SITE_LIST:REMOVE_LEGACY', listId: 'L', videoId: 'old' });
});
