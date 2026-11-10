/** @file siteMovieListPicker.test.ts @description 本地清单选择的惰性读取、确认结果和过时回包 @module tests/dom */
import { afterEach, expect, it, vi } from 'vitest';
import { createMovieListPicker } from '../../apps/extension/src/features/workMetadata/content/movieListPicker';
import { requestLocalMovie } from '../../apps/extension/src/features/workMetadata/localMovieClient';
import type { SiteMovieView } from '../../apps/extension/src/shared/protocols/siteMovie';
vi.mock('../../apps/extension/src/features/workMetadata/localMovieClient', () => ({ requestLocalMovie: vi.fn() }));
const ref = { siteId: 'javbus', kind: 'movie' as const, externalId: 'ABC-001' };
const movie = (listIds: string[] = [], bindingRevision = 0): SiteMovieView => ({ ref, listIds, bindingRevision, status: 'want', updatedAt: 1, authority: { kind: 'local' } });
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
afterEach(() => { document.body.replaceChildren(); vi.resetAllMocks(); });
it('reads on open and sends one membership delta without changing other state', async () => {
 const onSaved = vi.fn(); const picker = createMovieListPicker({ ref, title: 'Synthetic', onSaved }); document.body.append(picker.host); picker.update(movie());
 expect(requestLocalMovie).not.toHaveBeenCalled();
 vi.mocked(requestLocalMovie).mockResolvedValueOnce({ movie: movie(), lists: [{ id: 'L', name: '<unsafe>' }] }).mockResolvedValueOnce({ movie: movie(['L']) });
 picker.host.shadowRoot!.querySelector<HTMLButtonElement>('button')!.click(); await tick();
 const checkbox = picker.host.shadowRoot!.querySelector<HTMLInputElement>('input')!; expect(checkbox.checked).toBe(false); expect(picker.host.shadowRoot!.querySelector('unsafe')).toBeNull();
 checkbox.click(); await tick(); expect(requestLocalMovie).toHaveBeenLastCalledWith({ type: 'SITE_MOVIE:SET_LIST', ref, listId: 'L', included: true, expectedBindingRevision: 0, title: 'Synthetic' }); expect(picker.host.shadowRoot!.querySelector<HTMLInputElement>('input')!.checked).toBe(true); expect(onSaved).toHaveBeenCalled();picker.dispose();
});
it('keeps confirmed selection on failure and ignores reads after disposal', async () => {
 const picker = createMovieListPicker({ ref, onSaved: vi.fn() }); document.body.append(picker.host);picker.update(movie(['L']));
 vi.mocked(requestLocalMovie).mockResolvedValueOnce({ movie: movie(['L']), lists: [{ id: 'L', name: 'One' }] }).mockRejectedValueOnce(new Error('失败'));
 picker.host.shadowRoot!.querySelector<HTMLButtonElement>('button')!.click();await tick();picker.host.shadowRoot!.querySelector<HTMLInputElement>('input')!.click();await tick();
 expect(picker.host.shadowRoot!.querySelector<HTMLInputElement>('input')!.checked).toBe(true);expect(picker.host.shadowRoot!.textContent).toContain('失败');picker.dispose();
 let resolve!: (value: any) => void;vi.mocked(requestLocalMovie).mockImplementationOnce(() => new Promise(r => { resolve = r; }));
 const other = createMovieListPicker({ ref, onSaved: vi.fn() });document.body.append(other.host);other.update(movie());other.host.shadowRoot!.querySelector<HTMLButtonElement>('button')!.click();other.dispose();resolve({ movie: movie(['L']), lists: [{ id: 'L', name: 'One' }] });await tick();expect(other.host.isConnected).toBe(false);
});
it('does not let an older picker response overwrite a newer parent operation', async () => {
 const onSaved=vi.fn();let resolve!:(value:any)=>void;vi.mocked(requestLocalMovie).mockImplementationOnce(()=>new Promise(done=>{resolve=done;}));
 const picker=createMovieListPicker({ref,onSaved});document.body.append(picker.host);picker.update(movie());picker.host.shadowRoot!.querySelector<HTMLButtonElement>('button')!.click();
 picker.update(movie(),true);resolve({movie:movie(['L']),lists:[{id:'L',name:'One'}]});await tick();expect(onSaved).not.toHaveBeenCalled();
 picker.update(movie(['newer']),false);expect(picker.host.shadowRoot!.querySelector<HTMLButtonElement>('button')!.disabled).toBe(false);picker.dispose();
});
