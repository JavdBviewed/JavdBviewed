/** @file movieCardFiltering.ts @description 新站列表过滤：共用状态判据、可逆隐藏及原生布局恢复 @module features/workMetadata */
import type { ExtensionSettings } from '../../../types';
import type { PageBindings } from '../../siteSupport';
import type { SiteMovieView } from '../../../shared/protocols/siteMovie';
import { sendRuntimeMessage } from '../../../platform/browser/runtimeMessages';
import styles from './movieCardFiltering.css?inline';
type Display = ExtensionSettings['display'];
const marker = 'data-site-movie-filter-hidden';
export function hasMovieCardFilters(display?: Display): boolean {
  return !!display && !!(display.hideViewed || display.hideBrowsed || display.hideWant || display.hideInMediaLibrary || display.hideRealWatched);
}
export function movieCardFilterReasons(view: SiteMovieView | undefined, display: Display): string[] {
  if (!view || view.authority.kind === 'unavailable') return [];
  const reasons: string[] = [];
  if (display.hideViewed && view.status === 'viewed') reasons.push('已看');
  if (display.hideBrowsed && view.status === 'browsed') reasons.push('已浏览');
  if (display.hideWant && view.status === 'want') reasons.push('想看');
  const media = view.authority.kind === 'legacy' ? view.media : undefined;
  if (display.hideInMediaLibrary && (media?.pinned?.inLibrary ?? (media?.state === 'ready' && media.inLibrary))) reasons.push('已入库');
  if (display.hideRealWatched && (media?.pinned?.realWatched ?? (media?.state === 'ready' && media.realWatched))) reasons.push('真实已看');
  return reasons;
}
interface HiddenStyle { display: string; priority: string; marker: string | null }
export function createMovieCardFiltering() {
  let list: PageBindings['list'];
  let url = ''; let generation = 0; let scheduled = false;
  let expanded = false; let failed = false;
  let host: HTMLElement | undefined; let summary: HTMLElement | undefined; let toggle: HTMLButtonElement | undefined;
  const matches = new Map<HTMLElement, string[]>();
  const hidden = new Map<HTMLElement, HiddenStyle>();
  const reflow = () => sendRuntimeMessage<{ success: boolean }>({ type: 'SITE_LIST:REFLOW' });
  function restore(root: HTMLElement): boolean {
    const original = hidden.get(root);
    if (!original) return false;
    // 页面若已修改display，不能用更早的快照覆盖它。
    if (root.style.getPropertyValue('display') === 'none' && root.style.getPropertyPriority('display') === 'important') {
      if (original.display) root.style.setProperty('display', original.display, original.priority);
      else root.style.removeProperty('display');
    }
    if (original.marker === null) root.removeAttribute(marker); else root.setAttribute(marker, original.marker);
    hidden.delete(root); return true;
  }
  function repaint(): void {
    if (!host || !summary || !toggle) return;
    const count = expanded ? [...matches.keys()].filter(root => root.isConnected && getComputedStyle(root).display !== 'none').length : hidden.size;
    host.hidden = count === 0 && !failed;
    summary.textContent = failed ? '页面布局刷新失败，已显示影片。刷新页面后可重新过滤。' : `${expanded ? '已展开' : '已隐藏'} ${count} 部影片`;
    summary.title = [...new Set([...matches.values()].flat())].join('、');
    toggle.hidden = failed; toggle.textContent = expanded ? '恢复过滤' : '展开隐藏影片';
    toggle.setAttribute('aria-expanded', String(expanded));
  }
  function scheduleLayout(): void {
    if (scheduled || !url || failed) return;
    scheduled = true; const token = generation; const expectedUrl = url;
    queueMicrotask(async () => {
      if (token !== generation || location.href !== expectedUrl) return;
      scheduled = false;
      let ok = false;
      try { ok = (await reflow())?.success === true; } catch { /* 显示原卡片，不以隐藏成功掩盖布局失败。 */ }
      if (ok || token !== generation || location.href !== expectedUrl || failed) return;
      failed = true;
      const changed = hidden.size > 0;
      for (const root of hidden.keys()) restore(root);
      repaint();
      // 只补一次恢复原选择器/布局的调用；失败也不再循环重试。
      if (changed) void reflow().catch(() => {});
    });
  }
  function apply(root: HTMLElement): void {
    const shouldHide = !failed && !expanded && matches.has(root);
    if (shouldHide && !hidden.has(root)) {
      if (getComputedStyle(root).display === 'none') return;
      hidden.set(root, { display: root.style.getPropertyValue('display'), priority: root.style.getPropertyPriority('display'), marker: root.getAttribute(marker) });
      root.setAttribute(marker, ''); root.style.setProperty('display', 'none', 'important'); scheduleLayout();
    } else if (!shouldHide && restore(root)) scheduleLayout();
  }
  function clear(): void {
    const changed = hidden.size > 0;
    generation += 1; scheduled = false;
    for (const root of hidden.keys()) restore(root);
    hidden.clear(); matches.clear(); host?.remove(); host = undefined; summary = undefined; toggle = undefined;
    list = undefined; url = ''; expanded = false; failed = false;
    // 同文档路由切换也需要恢复布局；后台以当前URL和documentId重新校验。
    if (changed) void reflow().catch(() => {});
  }
  return {
    update(next: PageBindings['list'], enabled: boolean): void {
      if (!enabled || !next || next.filterExempt) { clear(); return; }
      if (list?.root === next.root && url === location.href) return;
      clear(); list = next; url = location.href;
      host = document.createElement('div'); host.dataset.siteMovieFilter = ''; host.dataset.javdbExtensionOwned = '';
      const shadow = host.attachShadow({ mode: 'open' }); const style = document.createElement('style'); style.textContent = styles;
      const section = document.createElement('section'); section.setAttribute('aria-label', '影片过滤');
      summary = document.createElement('span'); summary.setAttribute('role', 'status');
      toggle = document.createElement('button'); toggle.type = 'button';
      toggle.addEventListener('click', () => { expanded = !expanded; for (const root of matches.keys()) apply(root); repaint(); });
      section.append(summary, toggle); shadow.append(style, section); next.root.before(host); repaint();
    },
    set(root: Element, reasons: string[]): void {
      if (!(root instanceof HTMLElement) || !list) return;
      if (reasons.length) matches.set(root, reasons); else matches.delete(root);
      apply(root); repaint();
    },
    remove(root: Element): void {
      if (!(root instanceof HTMLElement)) return;
      matches.delete(root); if (restore(root)) scheduleLayout(); repaint();
    },
    clear,
  };
}
