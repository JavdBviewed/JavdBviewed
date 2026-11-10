import { sourceWriteExpectation } from '../../../shared/protocols/siteMovie';
/** @file nativeMagnetController.ts @description 站点无关的原生磁链工具与准确状态写回 @module features/magnets */
import type { SitePage, NativeMagnetBinding, MovieSnapshot } from '../../siteSupport/domain/types';
import type { MagnetResult, MagnetSortMode } from '../domain/types';
import { normalizeNativeMagnetResults } from '../application/nativeMagnetResults';
import { sortMagnetResultsByMode, normalizeMagnetSortMode } from '../application/resultSort';
import { requestLocalMovie } from '../../workMetadata/localMovieClient';
import { siteMovieKey, type SiteMovieRef } from '../../../shared/protocols/siteMovie';
import { handlePushToDrive115 } from '../../drive115/content';
import styles from './nativeMagnetController.css?inline';
export interface NativeMagnetConfig { enabled: boolean; sortMode: MagnetSortMode }
const PAGE_SIZE = 20;
export function createNativeMagnetController(config: NativeMagnetConfig, changed: () => void = () => {}) {
  let current: SitePage | undefined;
  let release: (() => void) | undefined;
  let mountedRoot: Element | undefined;
  let mountedKey = '';
  let disposed = false;
  function clear() { release?.(); release = undefined; mountedRoot = undefined; mountedKey = ''; }
  function update(page: SitePage) {
    current = page;
    const binding = page.bindings.nativeMagnets;
    if (disposed || !config.enabled || page.snapshot.kind !== 'detail' || !binding?.root.isConnected) { clear(); return; }
    const movie = page.snapshot.movies[0];
    const key = JSON.stringify([movie.ref, page.snapshot.context.url]);
    if (mountedRoot === binding.root && mountedKey === key) return;
    clear(); mountedRoot = binding.root; mountedKey = key;
    release = mount(binding, movie);
  }
  function mount(binding: NativeMagnetBinding, movie: MovieSnapshot): () => void {
    const host = document.createElement('div'); host.dataset.siteNativeMagnets = ''; host.dataset.javdbExtensionOwned = '';
    const shadow = host.attachShadow({ mode: 'open' }); const style = document.createElement('style'); style.textContent = styles;
    const toggle = document.createElement('button'); toggle.type = 'button'; toggle.dataset.toggle = '';
    const body = document.createElement('section'); body.hidden = true; body.setAttribute('aria-label', '磁链工具');
    const toolbar = document.createElement('div'); toolbar.className = 'toolbar';
    const select = document.createElement('select'); select.setAttribute('aria-label', '磁链排序');
    for (const [value, text] of [['default','默认排序'],['quality','画质优先'],['size','体积优先'],['date','最新发布'],['subtitle','字幕优先']] as const) { const option = document.createElement('option'); option.value = value; option.textContent = text; select.append(option); }
    select.value = config.sortMode;
    const label = document.createElement('label'); const subtitles = document.createElement('input'); subtitles.type = 'checkbox'; subtitles.dataset.subtitle = ''; label.append(subtitles, '仅字幕');
    toolbar.append(select, label);
    const feedback = document.createElement('p'); feedback.setAttribute('role', 'status');
    const items = document.createElement('div'); const nav = document.createElement('nav'); nav.setAttribute('aria-label','磁链分页');
    const previous = document.createElement('button'); previous.type = 'button'; previous.textContent = '上一页';
    const next = document.createElement('button'); next.type = 'button'; next.textContent = '下一页'; nav.append(previous, next);
    body.append(toolbar, feedback, items, nav); shadow.append(style, toggle, body); binding.root.after(host);
    const pageHref = window.location.href;
    const forceNext = new Set<string>();
    let alive = true; let results: MagnetResult[] = []; let pageNumber = 0; let pending = false; let feedbackText = ''; let readFailed = false;
    const valid = () => alive && host.isConnected && binding.root.isConnected && window.location.href === pageHref;
    function render() {
      toggle.disabled = pending; toggle.textContent = `磁链工具 · ${results.length} 条`; toggle.setAttribute('aria-expanded', String(!body.hidden));
      const filtered = sortMagnetResultsByMode(subtitles.checked ? results.filter(row => row.hasSubtitle) : results, normalizeMagnetSortMode(select.value));
      pageNumber = Math.min(pageNumber, Math.max(0, Math.ceil(filtered.length / PAGE_SIZE) - 1));
      feedback.textContent = feedbackText || (readFailed ? '读取磁链失败，已保留上次结果。' : results.length ? '来自原页已加载的磁链。推送成功后按设置更新本地已看状态。' : '当前未读到磁链，请等待原页加载。');
      if (pending) { shadow.querySelectorAll<HTMLButtonElement | HTMLSelectElement | HTMLInputElement>('button,select,input').forEach(control => { control.disabled = true; }); return; }
      items.replaceChildren();
      for (const result of filtered.slice(pageNumber * PAGE_SIZE, (pageNumber + 1) * PAGE_SIZE)) {
        const row = document.createElement('article'); const title = document.createElement('a'); title.href = result.magnet; title.textContent = result.name;
        const meta = document.createElement('p'); meta.className = 'meta'; meta.textContent = [result.size,result.date,result.hasSubtitle ? '字幕' : ''].filter(Boolean).join(' · ');
        const actions = document.createElement('div'); actions.className = 'actions';
        const copy = document.createElement('button'); copy.type = 'button'; copy.dataset.copy = ''; copy.textContent = '复制'; copy.disabled = pending || readFailed;
        copy.addEventListener('click', () => { void (async () => { try { await navigator.clipboard.writeText(result.magnet); if (valid()) feedbackText = '磁链已复制'; } catch { if (valid()) feedbackText = '复制失败，可右键复制磁链地址。'; } finally { if (valid()) render(); } })(); });
        const push = document.createElement('button'); push.type = 'button'; push.dataset.push = ''; push.textContent = '推送115'; push.disabled = pending || readFailed;
        push.addEventListener('click', () => { void pushResult(push, result); });
        actions.append(copy, push); row.append(title, meta, actions); items.append(row);
      }
      previous.disabled = pending || pageNumber === 0; next.disabled = pending || (pageNumber + 1) * PAGE_SIZE >= filtered.length;
      select.disabled = pending; subtitles.disabled = pending; nav.hidden = filtered.length <= PAGE_SIZE;
    }
    async function pushResult(button: HTMLButtonElement, result: MagnetResult) {
      if (!valid() || pending) return;
      pending = true; feedbackText = '正在准备推送…'; render();
      const ref = { ...movie.ref, kind: 'movie' as const } satisfies SiteMovieRef;
      try {
        const state = await requestLocalMovie({ type: 'SITE_MOVIE:GET', ref });
        if (!valid()) return;
        if (!state.movie || siteMovieKey(state.movie.ref) !== siteMovieKey(ref)) throw new Error('影片状态未确认，请重新读取');
        await handlePushToDrive115(button, movie.code?.normalized ?? ref.externalId, result.magnet, result.name, {
          actionIdentity: siteMovieKey(ref),
          force: forceNext.has(result.magnet),
          markWatched: async () => {
            if (!valid()) throw new Error('页面已变化，请在当前影片页确认状态');
            const saved = await requestLocalMovie({ type: 'SITE_MOVIE:SET_STATUS', ref, status: 'viewed', ...sourceWriteExpectation(state.movie!), expectedBindingRevision: state.movie!.bindingRevision, ...(movie.title?.value ? { title: movie.title.value } : {}) });
            if (!saved.movie || siteMovieKey(saved.movie.ref) !== siteMovieKey(ref) || saved.movie.status !== 'viewed') throw new Error('本地已看状态未确认');
            if (valid()) changed();
          },
        });
        if (button.dataset.drive115Force === '1') forceNext.add(result.magnet);
        if (valid()) feedbackText = button.textContent?.trim() === '推送115' ? '' : button.textContent?.trim() || '';
      } catch { if (valid()) feedbackText = '推送准备失败，请重新读取影片状态后重试。'; }
      finally { pending = false; if (valid()) render(); }
    }
    function read() {
      if (!valid()) return;
      try { results = normalizeNativeMagnetResults(binding.read()); readFailed = false; } catch { readFailed = true; }
      if (!pending) render();
    }
    const observer = new MutationObserver(read); observer.observe(binding.root,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['href']});
    toggle.addEventListener('click',()=>{body.hidden=!body.hidden;render();});
    select.addEventListener('change',()=>{pageNumber=0;render();});subtitles.addEventListener('change',()=>{pageNumber=0;render();});
    previous.addEventListener('click',()=>{pageNumber--;render();});next.addEventListener('click',()=>{pageNumber++;render();});
    read();
    return () => { alive = false; observer.disconnect(); host.remove(); };
  }
  return { update, configure(next: NativeMagnetConfig) { config = next; clear(); if (current) update(current); }, dispose() { disposed = true; clear(); current = undefined; } };
}
