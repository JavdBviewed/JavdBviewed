/** @file collectionFavoritePanel.ts @description 原站收藏当前页的显式预览和添加 @module features/workMetadata/content */
import type { MovieSnapshot, SitePage } from '../../siteSupport';
import { siteMovieKey, type SiteMovieRef } from '../../../shared/protocols/siteMovie';
import { prepareCollectionFavorites, importCollectionFavorites, type CollectionFavoriteItem } from '../collectionFavoriteImport';
import { requestLocalMovie } from '../localMovieClient';
import styles from './collectionFavoritePanel.css?inline';
const labels = { pending: '待添加', existing: '已收藏', added: '已添加', failed: '未确认', blocked: '不可用' } as const;
export function createCollectionFavoriteController(onSaved: () => void) {
  let generation = 0;
  let mounted: { url: string; host: HTMLElement; update(movies: MovieSnapshot[]): void } | undefined;
  function clear() { generation++; mounted?.host.remove(); mounted = undefined; }
  function update(page: SitePage): void {
    if (page.snapshot.kind !== 'collection' || !page.snapshot.movies.length) { clear(); return; }
    const anchor = page.bindings.movies[0]?.root;
    if (!anchor?.isConnected) { clear(); return; }
    const url = location.href;
    if (mounted?.url === url && mounted.host.isConnected) { mounted.update(page.snapshot.movies); return; }
    clear(); const token = generation;
    const host = document.createElement('div'); host.dataset.collectionFavoriteImport = ''; host.dataset.javdbExtensionOwned = '';
    const shadow = host.attachShadow({ mode: 'open' }); const style = document.createElement('style'); style.textContent = styles; shadow.append(style);
    const section = document.createElement('section'); section.setAttribute('aria-label', '导入原站收藏'); shadow.append(section);
    const heading = document.createElement('h3'); heading.textContent = '将本页收藏保存到拓展';
    const description = document.createElement('p'); description.textContent = '确认后添加当前已加载的影片。不会修改原站收藏和观看状态；其他页需要分别导入。';
    const count = document.createElement('p'); const feedback = document.createElement('p'); feedback.setAttribute('role', 'status'); feedback.setAttribute('aria-live', 'polite');
    const actions = document.createElement('div'); actions.className = 'actions';
    function button(text: string, action: () => void) { const element = document.createElement('button'); element.type = 'button'; element.textContent = text; element.addEventListener('click', action); actions.append(element); return element; }
    const preview = button('导入本页收藏', () => { void prepare(); });
    const confirm = button('确认添加', () => { void run('pending'); });
    const retry = button('重试未确认项', () => { void run('failed'); });
    const stop = button('停止添加', () => { stopped = true; stop.disabled = true; feedback.textContent = '正在停止，当前一项完成后不再继续添加'; });
    const close = button('收起预览', () => { items = undefined; attempted = false; feedback.textContent = ''; render(); });
    const list = document.createElement('ul'); list.setAttribute('aria-label', '本次导入的影片');
    section.append(heading, description, count, actions, feedback, list);
    // 放在卡片集合外；避免参与瀑布流布局或落入影片链接。
    let container = anchor.parentElement;
    while (container?.closest('a')) container = container.parentElement;
    (container ?? anchor).before(host);
    let movies = page.snapshot.movies; let items: CollectionFavoriteItem[] | undefined;
    let busy = false; let reading = false; let stopped = false; let attempted = false;
    const valid = () => token === generation && host.isConnected && location.href === url;
    function render(): void {
      count.textContent = `本页已加载 ${new Set(movies.map(movie => siteMovieKey(movie.ref as SiteMovieRef))).size} 部影片`;
      preview.textContent = items ? '重新预览本页' : '导入本页收藏'; preview.disabled = busy;
      confirm.hidden = !items?.some(item => item.state === 'pending'); confirm.disabled = busy;
      confirm.textContent = attempted ? '继续添加' : '确认添加';
      retry.hidden = !items?.some(item => item.state === 'failed'); retry.disabled = busy;
      stop.hidden = !busy || reading; stop.disabled = stopped;
      close.hidden = !items; close.disabled = busy;
      list.replaceChildren(); list.hidden = !items;
      if (!items) return;
      for (const item of items) {
        const row = document.createElement('li'); const title = document.createElement('span'); title.textContent = item.title || item.ref.externalId;
        const state = document.createElement('span'); state.className = `result ${item.state}`; state.textContent = item.error || labels[item.state];
        row.append(title, state); list.append(row);
      }
      const n = (state: CollectionFavoriteItem['state']) => items!.filter(item => item.state === state).length;
      feedback.textContent = `${busy && !reading ? '正在添加 · ' : ''}新增 ${n('added')} · 已收藏 ${n('existing')} · 待添加 ${n('pending')} · 未确认 ${n('failed')} · 不可用 ${n('blocked')}`;
    }
    async function prepare(): Promise<void> {
      if (busy || !valid()) return;
      busy = true; reading = true; items = undefined; attempted = false; render(); feedback.textContent = '正在读取本页收藏…';
      try {
        const next = await prepareCollectionFavorites(movies, requestLocalMovie);
        if (valid()) items = next;
      } catch { if (valid()) feedback.textContent = '未能完整读取本页收藏，请重新预览'; }
      finally { if (valid()) { busy = false; reading = false; render(); } }
    }
    async function run(only: 'pending' | 'failed'): Promise<void> {
      if (busy || !items || !valid()) return;
      busy = true; stopped = false; attempted = true; render();
      try {
        const result = await importCollectionFavorites(items, requestLocalMovie, {
          only, shouldContinue: () => valid() && !stopped,
          onProgress: next => { if (valid()) { items = next; render(); onSaved(); } },
        });
        if (valid()) items = result;
      } finally { if (valid()) { busy = false; render(); onSaved(); } }
    }
    mounted = { url, host, update(next) { movies = next; render(); } }; render();
  }
  return { update, dispose: clear };
}
