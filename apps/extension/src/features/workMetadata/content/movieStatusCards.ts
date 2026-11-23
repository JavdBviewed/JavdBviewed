import { automaticMovieStateNotice } from '../automaticMovieStateNotice';
import { sourceWriteExpectation } from '../../../shared/protocols/siteMovie';
/**
 * @file movieStatusCards.ts
 * @description 列表卡片共用本地影片状态，按页面身份释放和批量读取
 * @module features/workMetadata/content
 */
import { createMovieCardFiltering, hasMovieCardFilters, movieCardFilterReasons } from './movieCardFiltering';
import { mediaBadges } from './sharedMovieInfo';
import type { ExtensionSettings, VideoStatus } from '../../../types';
import type { MovieBinding, MovieSnapshot, SitePage } from '../../siteSupport';
import { SITE_MOVIE_BATCH_SIZE, siteMovieKey, type SiteMovieRef, type SiteMovieView } from '../../../shared/protocols/siteMovie';
import { requestLocalMovie } from '../localMovieClient';
import styles from './movieStatusCards.css?inline';
const labels: Record<VideoStatus, string> = { untracked: '未标记', browsed: '已浏览', want: '想看', viewed: '已看' };
interface State { ref: SiteMovieRef; movie: MovieSnapshot; view?: SiteMovieView; busy: boolean; reading: boolean; error: string }
interface Mount { host: HTMLElement; state: State; badge: HTMLElement; media: HTMLElement; feedback: HTMLElement; buttons: HTMLButtonElement[]; retry: HTMLButtonElement; restorePosition: () => void }
type Settings = ExtensionSettings['listEnhancement'];
/** WP-2 演员类过滤注入面：hasActive 决定是否保有过滤宿主，reasons 提供同步判定（installer 注入 movieCardActorFilter 单例）。 */
export interface MovieCardActorExtras {
  hasActive(settings: Settings): boolean;
  reasons(ref: SiteMovieRef, settings: Settings): string[];
}

export function createMovieCardStatusController(initialSettings: Settings, initialDisplay?: ExtensionSettings['display'], actorExtras?: MovieCardActorExtras) {
  let settings = initialSettings;
  let display = initialDisplay;
  const filtering = createMovieCardFiltering();
  let generation = 0;
  let pageUrl = '';
  let zeroMountWarnUrl = '';
  let running = false;
  const states = new Map<string, State>();
  const mounts = new Map<Element, Mount>();
  const dirty = new Set<string>();
  const current = (token: number) => token === generation && location.href === pageUrl;
  function remove(root: Element, mount: Mount): void { filtering.remove(root); mount.host.remove(); mount.restorePosition(); mounts.delete(root); }
  function clear(): void {
    filtering.clear(); generation += 1; running = false; pageUrl = '';
    for (const [root, mount] of mounts) remove(root, mount);
    states.clear(); dirty.clear();
  }
  function render(state: State): void {
    for (const [root, mount] of mounts) {
      if (mount.state !== state) continue;
      const view = state.view;
      const judgeable = display && !state.reading && !state.busy && !state.error && !dirty.has(siteMovieKey(state.ref));
    const baseReasons = judgeable ? movieCardFilterReasons(view, display, settings.categoryFilter) : [];
    // WP-2 演员判定与状态判定同门控：读写忙/脏/错误期不出结论，未解析卡由判定层自然返回空。
    const actorReasons = judgeable ? actorExtras?.reasons(state.ref, settings) ?? [] : [];
    filtering.set(root, actorReasons.length ? [...baseReasons, ...actorReasons] : baseReasons);
      mount.badge.textContent = view ? (view.status ? labels[view.status] : view.group?.conflicts.status ? '状态有分歧' : '关联不可用') + (view.isFavorite ? ' · 收藏' : '') : '正在读取…';
      mount.badge.dataset.movieStatus = view?.status ?? '';
      mount.media.textContent = view?.authority.kind === 'legacy' ? mediaBadges(view.media).join(' · ') : '';
      mount.media.hidden = !settings.showStatusBadge || !mount.media.textContent;
      mount.badge.title = view?.group ? automaticMovieStateNotice(view) : view?.authority.kind === 'legacy' ? '共用已关联记录的状态' : '拓展本机状态';
      mount.feedback.textContent = state.error || (view?.group && (view.group.conflicts.status || view.group.conflicts.favorite || view.group.conflicts.lists.length) ? '来源选择不一致，请在详情确认' : '') || (view?.authority.kind === 'unavailable' ? '请在详情页处理失效关联' : '');
      mount.retry.hidden = !state.error;
      mount.retry.disabled = state.busy || state.reading;
      for (const button of mount.buttons) {
        if (button.dataset.favorite !== undefined) button.textContent = view?.isFavorite ? '已收藏' : '收藏';
        button.disabled = state.busy || state.reading || !view || view.authority.kind === 'unavailable';
        button.setAttribute('aria-pressed', String(button.dataset.favorite !== undefined ? view?.isFavorite === true : button.dataset.status === view?.status));
      }
    }
  }
  function schedule(): void { queueMicrotask(() => { void load(); }); }
  async function load(): Promise<void> {
    if (running || !pageUrl || location.href !== pageUrl) return;
    const token = generation; running = true;
    try {
      while (current(token)) {
        const batch = [...dirty].flatMap(key => {
          const state = states.get(key); return state && !state.busy ? [{ key, state }] : [];
        }).slice(0, SITE_MOVIE_BATCH_SIZE);
        if (!batch.length) break;
        for (const { key, state } of batch) { dirty.delete(key); state.reading = true; render(state); }
        try {
          const result = await requestLocalMovie({ type: 'SITE_MOVIE:GET_MANY', refs: batch.map(x => x.state.ref) });
          if (!current(token)) return;
          const views = new Map((result.movies ?? []).map(view => [siteMovieKey(view.ref), view]));
          if (views.size !== batch.length || batch.some(({ key }) => !views.has(key))) throw new Error('影片状态读取不完整，请重试');
          for (const { key, state } of batch) if (states.get(key) === state) { state.view = views.get(key); state.error = ''; }
        } catch (error) {
          if (!current(token)) return;
          for (const { state } of batch) state.error = error instanceof Error ? error.message : '影片状态读取失败，请重试';
        } finally {
          if (current(token)) for (const { state } of batch) { state.reading = false; render(state); }
        }
      }
    } finally { if (token === generation) running = false; }
  }
  async function save(state: State, change: { status: VideoStatus } | { isFavorite: boolean }): Promise<void> {
    if (state.busy || state.reading || !state.view || state.view.authority.kind === 'unavailable' || !current(generation)) return;
    const token = generation; state.busy = true; state.error = ''; render(state);
    try {
      const result = await requestLocalMovie({ ...('status' in change ? { type: 'SITE_MOVIE:SET_STATUS' as const, status: change.status } : { type: 'SITE_MOVIE:SET_FAVORITE' as const, isFavorite: change.isFavorite }), ref: state.ref,
        ...sourceWriteExpectation(state.view), expectedBindingRevision: state.view.bindingRevision, ...(state.movie.title?.value ? { title: state.movie.title.value } : {}) });
      if (!current(token)) return;
      if (!result.movie || siteMovieKey(result.movie.ref) !== siteMovieKey(state.ref)) throw new Error('影片状态保存结果无效，请重新读取');
      state.view = result.movie;
      // 不同来源可能由用户明确关联到同一旧记录；同标签页也要重新读取它们。
      if (result.movie.authority.kind === 'legacy') {
        for (const [key, other] of states) if (other !== state) dirty.add(key);
      }
    } catch (error) {
      if (current(token)) state.error = error instanceof Error ? error.message : '影片状态保存失败，请重试';
    } finally {
      if (current(token)) { state.busy = false; render(state); schedule(); }
    }
  }
  function mount(binding: MovieBinding, state: State): void {
    const root = binding.root;
    const href = binding.link?.href;
    const host = document.createElement('div'); host.dataset.siteMovieCard = ''; host.dataset.javdbExtensionOwned = '';
    host.hidden = !settings.showStatusBadge && !settings.enableStatusQuickAction;
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style'); style.textContent = styles;
    const section = document.createElement('section'); section.setAttribute('aria-label', '拓展影片状态');
    const badge = document.createElement('span'); badge.className = 'badge'; badge.hidden = !settings.showStatusBadge;
    const media = document.createElement('span'); media.className = 'badge media-badge'; media.hidden = true;
    const actions = document.createElement('div'); actions.className = 'actions';
    const buttons: HTMLButtonElement[] = [];
    if (settings.enableStatusQuickAction) for (const [value, label] of Object.entries(labels)) {
      const button = document.createElement('button'); button.type = 'button'; button.dataset.status = value;
      button.textContent = label; button.title = `标记为${label}`;
      button.addEventListener('click', () => {
        if (!host.isConnected || !root.contains(host) || (binding.link && (!root.contains(binding.link) || binding.link.href !== href))) return;
        void save(state, { status: value as VideoStatus });
      }); actions.append(button); buttons.push(button);
    }
    if (settings.enableStatusQuickAction) {
      const button = document.createElement('button'); button.type = 'button'; button.dataset.favorite = ''; button.setAttribute('aria-label', '拓展收藏');
      button.addEventListener('click', () => {
        if (!host.isConnected || !root.contains(host) || (binding.link && (!root.contains(binding.link) || binding.link.href !== href))) return;
        void save(state, { isFavorite: state.view?.isFavorite !== true });
      }); actions.append(button); buttons.push(button);
    }
    const feedback = document.createElement('span'); feedback.className = 'feedback'; feedback.setAttribute('role', 'status');
    const retry = document.createElement('button'); retry.type = 'button'; retry.textContent = '重新读取'; retry.hidden = true;
    retry.addEventListener('click', () => { dirty.add(siteMovieKey(state.ref)); schedule(); });
    section.append(badge, media, actions, feedback, retry); shadow.append(style, section);
    // 独立于原站链接，浮在卡片内，不改变瀑布流计算出的卡片高度。
    let restorePosition = () => {};
    if (!host.hidden && root instanceof HTMLElement && (!getComputedStyle(root).position || getComputedStyle(root).position === 'static')) {
      const original = root.style.position; root.style.position = 'relative';
      restorePosition = () => { if (root.style.position === 'relative') root.style.position = original; };
    }
    host.addEventListener('click', event => { event.stopPropagation(); });
    root.append(host); mounts.set(root, { host, state, badge, media, buttons, feedback, retry, restorePosition }); render(state);
  }
  function update(page: SitePage): void {
    const actorActive = actorExtras?.hasActive(settings) === true;
    if (!settings.enabled || (!settings.showStatusBadge && !settings.enableStatusQuickAction && !hasMovieCardFilters(display, settings.categoryFilter, actorActive)) || page.snapshot.kind === 'unsupported' || page.snapshot.kind === 'detail') { clear(); return; }
    if (pageUrl !== location.href) { clear(); pageUrl = location.href; }
    filtering.update(page.bindings.list, hasMovieCardFilters(display, settings.categoryFilter, actorActive));
    const movies = new Map(page.snapshot.movies.filter(movie => movie.ref.kind === 'movie').map(movie => [siteMovieKey(movie.ref as SiteMovieRef), movie]));
    const roots = new Set<Element>(); const keys = new Set<string>();
    for (const binding of page.bindings.movies) {
      if (binding.ref.kind !== 'movie' || !binding.root.isConnected || binding.root.closest('a')) continue;
      const ref: SiteMovieRef = { ...binding.ref, kind: 'movie' }; const key = siteMovieKey(ref); const movie = movies.get(key);
      if (!movie) continue;
      roots.add(binding.root); keys.add(key);
      let state = states.get(key);
      if (!state) { state = { ref, movie, busy: false, reading: false, error: '' }; states.set(key, state); dirty.add(key); }
      state.movie = movie;
      const previous = mounts.get(binding.root);
      if (previous?.state === state && previous.host.isConnected) { render(state); continue; }
      if (previous) remove(binding.root, previous);
      mount(binding, state);
    }
    for (const [root, entry] of mounts) if (!roots.has(root)) remove(root, entry);
    for (const key of states.keys()) if (!keys.has(key)) { states.delete(key); dirty.delete(key); }
    // 站点适配器认出了卡片却一张状态面都没挂上＝静默失效（形状不匹配、被 <a> 包住、快照与绑定不交）。
    // 这类问题过去只能靠外部 CDP 探针数 DOM 才发现，这里按页落一条 WARN（consoleProxy 会持久化 WARN，只记计数不记番号）。
    if (page.bindings.movies.length > 0 && mounts.size === 0 && zeroMountWarnUrl !== pageUrl) {
      zeroMountWarnUrl = pageUrl;
      console.warn('[MovieStatusCards] 卡片绑定存在但状态面零挂载', { bindings: page.bindings.movies.length, snapshotMovies: movies.size, url: pageUrl });
    }
    schedule();
  }
  return {
    update,
    refresh(): void { for (const key of states.keys()) dirty.add(key); schedule(); },
    configure(next: Settings, nextDisplay?: ExtensionSettings['display']): void {
      if (settings.enabled !== next.enabled || settings.showStatusBadge !== next.showStatusBadge || settings.enableStatusQuickAction !== next.enableStatusQuickAction) clear();
      settings = { ...next }; display = nextDisplay;
    },
    dispose: clear,
  };
}
