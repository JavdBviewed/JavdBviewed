import { sourceWriteExpectation } from '../../../shared/protocols/siteMovie';
/** @file movieListPicker.ts @description 内容页与Dashboard共用的本地清单选择器 @module features/workMetadata */
import { siteMovieKey, type SiteMovieRef, type SiteMovieSingleRequest, type SiteMovieView } from '../../../shared/protocols/siteMovie';
import { requestLocalMovie } from '../localMovieClient';
import styles from './movieListPicker.css?inline';
import { toTabSlug } from '../../../shared/utils/tabUrlSlugs';
export function createMovieListPicker(options: { ref: SiteMovieRef; title?: string; onSaved(view: SiteMovieView): void }) {
 const host = document.createElement('div'); host.dataset.siteMovieLists = ''; host.dataset.javdbExtensionOwned = '';
 const shadow = host.attachShadow({ mode: 'open' }); const style = document.createElement('style'); style.textContent = styles;
 const toggle = document.createElement('button'); toggle.type = 'button'; toggle.textContent = '本地清单';
 const body = document.createElement('section'); body.hidden = true; body.setAttribute('aria-label', '选择本地清单');
 const feedback = document.createElement('p'); feedback.setAttribute('role', 'status');
 const entries = document.createElement('div'); const retry = document.createElement('button'); retry.type = 'button'; retry.textContent = '重新读取清单';retry.hidden = true;
 const manage = document.createElement('a'); manage.href = chrome.runtime.getURL(`dashboard/dashboard.html#${toTabSlug('tab-lists')}`); manage.target = '_blank'; manage.rel = 'noopener noreferrer';manage.textContent = '打开收藏中心管理清单';
 body.append(feedback, entries, retry, manage);shadow.append(style, toggle, body);
 let view: SiteMovieView | undefined;let lists: Array<{ id: string; name: string }> = [];
 let busy = false;let blocked = false;let needsRead = false;let generation = 0;let disposed = false;let error = '';
 const valid = (token: number) => !disposed && token === generation && host.isConnected;
 function render(): void {
  toggle.disabled = busy || blocked || !view || view.authority.kind === 'unavailable'; toggle.setAttribute('aria-expanded', String(!body.hidden));
  feedback.textContent = error || (busy ? '正在处理…' : lists.length ? '只修改拓展本地清单，不修改网站收藏。' : '暂无本地清单，可在收藏中心创建后重新读取。');
  retry.hidden = !error && lists.length > 0;retry.disabled = busy || blocked;
  entries.replaceChildren();
  for (const list of lists) {
   const label = document.createElement('label');const checkbox = document.createElement('input');checkbox.type = 'checkbox';checkbox.checked = view?.listIds?.includes(list.id) === true;
   checkbox.indeterminate = view?.group?.conflicts.lists.includes(list.id) === true;
   checkbox.disabled = busy || blocked || needsRead || !view || view.authority.kind === 'unavailable';
   checkbox.addEventListener('change', () => { if (view) void run({ type: 'SITE_MOVIE:SET_LIST', ref: options.ref, listId: list.id, included: !view.listIds?.includes(list.id), ...sourceWriteExpectation(view), expectedBindingRevision: view.bindingRevision, ...(options.title ? { title: options.title } : {}) }); });
   const text = document.createElement('span');text.textContent = list.name + (checkbox.indeterminate ? '（来源选择不一致）' : '');label.append(checkbox, text);entries.append(label);
  }
 }
 async function run(request: SiteMovieSingleRequest): Promise<void> {
  if (busy || blocked || disposed || !host.isConnected) return;
  const token = generation;busy = true;error = '';render();
  try {
   const response = await requestLocalMovie(request);
   if (!valid(token)) return;
   if (!response.movie || siteMovieKey(response.movie.ref) !== siteMovieKey(options.ref)) throw new Error('清单状态未确认，请重新读取');
   if (request.type === 'SITE_MOVIE:GET_LISTS') {
    if (!response.lists) throw new Error('清单读取失败，请重试');
    lists = response.lists;
   } else if (request.type === 'SITE_MOVIE:SET_LIST' && response.movie.listIds?.includes(request.listId) !== request.included) throw new Error('清单修改未确认，请重新读取');
   view = response.movie;needsRead = false;options.onSaved(view);
  } catch (cause) { if (valid(token)) { error = cause instanceof Error ? cause.message : '清单操作失败，请重新读取';needsRead = true; } }
  finally { if (valid(token)) { busy = false;render(); } }
 }
 toggle.addEventListener('click', () => { body.hidden = !body.hidden;render();if (!body.hidden) void run({ type: 'SITE_MOVIE:GET_LISTS', ref: options.ref }); });
 retry.addEventListener('click', () => { void run({ type: 'SITE_MOVIE:GET_LISTS', ref: options.ref }); });
 return {
  host,
  update(next: SiteMovieView | undefined, disabled = false): void {
   if ((disabled && !blocked) || (view && next && (JSON.stringify(sourceWriteExpectation(view)) !== JSON.stringify(sourceWriteExpectation(next)) || view.bindingRevision !== next.bindingRevision || view.updatedAt !== next.updatedAt || JSON.stringify(view.listIds) !== JSON.stringify(next.listIds)))) { generation++;busy = false;needsRead = false;error = ''; }
   view = next;blocked = disabled;render();
  },
  dispose(): void { disposed = true;generation++;host.remove(); },
 };
}
