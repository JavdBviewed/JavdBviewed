/** @file collectionFavoritePanel.ts @description 原站收藏的分批预览和显式添加 @module features/workMetadata/content */
import type { createSiteRegistry, SitePage } from '../../siteSupport';
import { applyPanelLightTheme } from '../../siteSupport/lightPanelTheme';
import { siteMovieKey, type SiteMovieRef } from '../../../shared/protocols/siteMovie';
import { prepareCollectionFavorites, importCollectionFavorites, type CollectionFavoriteItem } from '../collectionFavoriteImport';
import { requestLocalMovie } from '../localMovieClient';
import { startCollectionPreview, readCollectionBatch, COLLECTION_SESSION_PAGE_LIMIT, type CollectionPreview } from '../collectionPages';
import styles from './collectionFavoritePanel.css?inline';

const labels = { pending: '待添加', existing: '已收藏', added: '已添加', failed: '未确认', blocked: '不可用' } as const;
export interface CollectionReadPorts {
  resolve: ReturnType<typeof createSiteRegistry>['resolve'];
  readPage(url: string, signal: AbortSignal): Promise<SitePage>;
  waitForPage?(signal: AbortSignal): Promise<void>;
}
export function createCollectionFavoriteController(onSaved: () => void, readPorts?: CollectionReadPorts) {
  let generation = 0;
  let mounted: { url: string; host: HTMLElement; update(page: SitePage): void } | undefined;
  let readingAbort: AbortController | undefined;
  function clear() {
    readingAbort?.abort(); readingAbort = undefined;
    generation++; mounted?.host.remove(); mounted = undefined;
  }
  function update(page: SitePage): void {
    if (page.snapshot.kind !== 'collection' || !page.snapshot.movies.length) { clear(); return; }
    const anchor = page.bindings.movies[0]?.root;
    if (!anchor?.isConnected) { clear(); return; }
    const url = location.href;
    if (mounted?.url === url && mounted.host.isConnected) { mounted.update(page); return; }
    clear(); const token = generation;
    const host = document.createElement('div'); host.dataset.collectionFavoriteImport = ''; host.dataset.javdbExtensionOwned = '';
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style'); style.textContent = styles; applyPanelLightTheme(style, page.snapshot.context); shadow.append(style);
    const section = document.createElement('section'); section.setAttribute('aria-label', '导入原站收藏'); shadow.append(section);
    const heading = document.createElement('h3'); heading.textContent = '将原站收藏保存到拓展';
    const description = document.createElement('p');
    description.textContent = '预览并确认后保存到拓展。可分批读取后续页，每批最多10页；不会修改原站收藏和观看状态。关闭或刷新页面后不会自动继续。';
    const count = document.createElement('p');
    const feedback = document.createElement('p'); feedback.setAttribute('role', 'status'); feedback.setAttribute('aria-live', 'polite');
    const actions = document.createElement('div'); actions.className = 'actions';
    function button(text: string, action: () => void) {
      const element = document.createElement('button'); element.type = 'button'; element.textContent = text;
      element.addEventListener('click', action); actions.append(element); return element;
    }
    const preview = button('导入本页收藏', () => { void prepare(); });
    const more = button('连同后续页预览', () => { void prepareMore(); });
    const confirm = button('确认添加', () => { void run('pending'); });
    const retry = button('重试未确认项', () => { void run('failed'); });
    const stop = button('停止添加', () => {
      stopped = true; readingAbort?.abort(); stop.disabled = true;
      feedback.textContent = reading ? '正在停止读取' : '正在停止，当前一项完成后不再继续添加';
    });
    const close = button('收起预览', () => {
      if (busy) return;
      items = undefined; attempted = false; batch = undefined; note = ''; render();
    });
    const list = document.createElement('ul'); list.setAttribute('aria-label', '本次导入的影片');
    section.append(heading, description, count, actions, feedback, list);
    // 放在卡片集合外；避免参与瀑布流布局或落入影片链接。
    let container = anchor.parentElement;
    while (container?.closest('a')) container = container.parentElement;
    (container ?? anchor).before(host);

    let currentPage = page;
    let batch: CollectionPreview | undefined;
    let note = '';
    let movies = page.snapshot.movies;
    let items: CollectionFavoriteItem[] | undefined;
    let busy = false; let reading = false; let stopped = false; let attempted = false;
    const valid = () => token === generation && host.isConnected && location.href === url;
    const active = () => valid() && !stopped;
    const unhandled = () => items?.some(item => item.state === 'pending' || item.state === 'failed');
    function render(): void {
      count.textContent = `本页已加载 ${new Set(movies.map(movie => siteMovieKey(movie.ref as SiteMovieRef))).size} 部影片`;
      preview.textContent = items ? '重新预览本页' : '导入本页收藏'; preview.disabled = busy;
      let canRead = false;
      try {
        const match = readPorts?.resolve(url);
        canRead = !!match && !('snapshot' in match) && !!match.adapter.collectionIdentity?.(match.url);
      } catch { /* 非分页收藏页保留当前页导入。 */ }
      const retryBatch = !!batch && !items;
      more.hidden = !canRead || !(retryBatch || batch?.nextUrl || !batch && currentPage.bindings.nextPage);
      more.disabled = busy || !!unhandled() || !!batch && batch.visited.length >= COLLECTION_SESSION_PAGE_LIMIT && !retryBatch;
      more.textContent = retryBatch ? '重试本批预览' : batch ? '读取下一批预览' : '连同后续页预览';
      confirm.hidden = !items?.some(item => item.state === 'pending'); confirm.disabled = busy;
      confirm.textContent = attempted ? '继续添加' : '确认添加';
      retry.hidden = !items?.some(item => item.state === 'failed'); retry.disabled = busy;
      stop.hidden = !busy; stop.disabled = stopped; stop.textContent = reading ? '停止读取' : '停止添加';
      close.hidden = !items && !batch; close.disabled = busy;
      list.replaceChildren(); list.hidden = !items;
      if (!items) { feedback.textContent = note; return; }
      for (const item of items) {
        const row = document.createElement('li'); const title = document.createElement('span'); title.textContent = item.title || item.ref.externalId;
        const state = document.createElement('span'); state.className = `result ${item.state}`; state.textContent = item.error || labels[item.state];
        row.append(title, state);
        if (item.groupCount) { const scope = document.createElement('span'); scope.textContent = `共享 ${item.groupCount} 个同作品来源的拓展收藏`; row.append(scope); }
        list.append(row);
      }
      const n = (state: CollectionFavoriteItem['state']) => items!.filter(item => item.state === state).length;
      feedback.textContent = `${note ? note + ' · ' : ''}${batch ? `本批读取 ${batch.batchPages} 页 · ` : ''}${busy && !reading ? '正在添加 · ' : ''}新增 ${n('added')} · 已收藏 ${n('existing')} · 待添加 ${n('pending')} · 未确认 ${n('failed')} · 不可用 ${n('blocked')}`;
    }
    async function prepare(): Promise<void> {
      if (busy || !valid()) return;
      busy = true; reading = true; stopped = false; items = undefined; attempted = false; batch = undefined;
      note = '正在读取本页收藏…'; render();
      try {
        const next = await prepareCollectionFavorites(movies, requestLocalMovie, active);
        if (active()) { items = next; note = ''; }
      } catch {
        if (valid()) note = stopped ? '已停止读取，请重新预览。' : '未能完整读取本页收藏，请重新预览';
      } finally { if (valid()) { busy = false; reading = false; render(); } }
    }
    async function prepareMore(): Promise<void> {
      if (busy || !readPorts || !valid() || unhandled() || batch && items && batch.visited.length >= COLLECTION_SESSION_PAGE_LIMIT) return;
      // 已读页面还没准备好预览时，重试同一份成员；只有处理完才前进。
      const retryBatch = !!batch && !items;
      busy = true; reading = true; stopped = false; attempted = false;
      note = '正在读取收藏页面…'; items = undefined;
      const controller = new AbortController(); readingAbort = controller; render();
      try {
        if (!retryBatch) {
          const start = batch ? { ...batch, movies: [], batchPages: 0 } : startCollectionPreview(currentPage, url, readPorts.resolve);
          batch = start;
          const next = await readCollectionBatch(start, {
            resolve: readPorts.resolve,
            readPage: target => readPorts.readPage(target, controller.signal),
            waitForPage: () => readPorts.waitForPage?.(controller.signal) ?? Promise.resolve(),
            isActive: active,
            onProgress: value => {
              if (valid()) { batch = value; note = `已读取 ${value.batchPages} 页，正在继续…`; render(); }
            },
          });
          if (!valid()) return;
          batch = next;
        }
        if (!batch) return;
        if (!active()) { note = '已停止读取；已读取的影片保留，可重试本批预览。'; return; }
        note = batch.notice ?? (batch.nextUrl ? '本批预览已准备好，确认导入后可读取下一批。' : '已读到当前分页末尾；未出现的影片不会从拓展删除。');
        const nextItems = await prepareCollectionFavorites(batch.movies, requestLocalMovie, active);
        if (active()) items = nextItems;
      } catch {
        if (valid()) note = stopped ? '已停止读取；已读取的影片保留，可重试本批预览。' : '收藏预览未完成，请重试本批预览；已添加的收藏保留。';
      } finally {
        if (readingAbort === controller) readingAbort = undefined;
        if (valid()) { busy = false; reading = false; render(); }
      }
    }
    async function run(only: 'pending' | 'failed'): Promise<void> {
      if (busy || !items || !valid()) return;
      busy = true; stopped = false; attempted = true; render();
      try {
        const result = await importCollectionFavorites(items, requestLocalMovie, {
          only, shouldContinue: active,
          onProgress: next => { if (valid()) { items = next; render(); onSaved(); } },
        });
        if (valid()) items = result;
      } finally { if (valid()) { busy = false; render(); onSaved(); } }
    }
    mounted = { url, host, update(next) { if (next.snapshot.kind === 'collection') { movies = next.snapshot.movies; currentPage = next; } render(); } };
    render();
  }
  return { update, dispose: clear };
}
