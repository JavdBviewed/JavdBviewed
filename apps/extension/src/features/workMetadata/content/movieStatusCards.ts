import { automaticMovieStateNotice } from '../automaticMovieStateNotice';
import { sourceWriteExpectation } from '../../../shared/protocols/siteMovie';
import { isMovieCardStatusQuickActionEnabled } from '../../../shared/utils/listEnhancementGates';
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
/** 收藏按钮的档位标识（状态按钮用 status 值本身，见 labels）。 */
const FAVORITE_TARGET = 'favorite';
/** 一次用户选择：要么改状态档位，要么改收藏。 */
type StatusChange = { status: VideoStatus } | { isFavorite: boolean };
/** 用户在这张卡上点的那一档：target 用来让按钮在补发前一直显示"正在保存…"，change 是最终要写下去的内容。 */
interface CardIntent { target: string; change: StatusChange }
interface State { ref: SiteMovieRef; movie: MovieSnapshot; view?: SiteMovieView; busy: boolean; reading: boolean; error: string;
  /** 已经点了但还没落定的那一档（读取在途时排队、写入在途时被覆盖），本次读写落定后自动补发；卡片换代或换片即作废。 */
  pending: CardIntent | null }
interface Mount { host: HTMLElement; state: State; badge: HTMLElement; media: HTMLElement; feedback: HTMLElement; buttons: HTMLButtonElement[]; retry: HTMLButtonElement; restorePosition: () => void }
type Settings = ExtensionSettings['listEnhancement'];
/** WP-2 演员类过滤注入面：hasActive 决定是否保有过滤宿主，reasons 提供同步判定（installer 注入 movieCardActorFilter 单例）。 */
export interface MovieCardActorExtras {
  hasActive(settings: Settings): boolean;
  reasons(ref: SiteMovieRef, settings: Settings): string[];
}

/**
 * 卡片控件布局能力（由站点装配层显式传入，组件本身不认识站点名）：
 * - overlay（缺省）：浮在卡片顶部，不参与卡片高度（原有新站卡片行为）；
 * - flow：作为文档流块挂在卡片内容之后，正常撑高卡片，由站点原生布局重新量高（JavBus 等宽不等高瀑布流）。
 */
export type MovieCardControlsLayout = 'overlay' | 'flow';
export interface MovieCardStatusControllerOptions {
  controlsLayout?: MovieCardControlsLayout;
}

export function createMovieCardStatusController(initialSettings: Settings, initialDisplay?: ExtensionSettings['display'], actorExtras?: MovieCardActorExtras, options?: MovieCardStatusControllerOptions) {
  let settings = initialSettings;
  let display = initialDisplay;
  const controlsLayout: MovieCardControlsLayout = options?.controlsLayout === 'flow' ? 'flow' : 'overlay';
  const filtering = createMovieCardFiltering();
  let generation = 0;
  let pageUrl = '';
  let zeroMountWarnUrl = '';
  let running = false;
  const states = new Map<string, State>();
  const mounts = new Map<Element, Mount>();
  const dirty = new Set<string>();
  const current = (token: number) => token === generation && location.href === pageUrl;
  /** 这张卡现在接不接用户的点击：读到过可用结果就接；还没读到结果时，只在读取在途才接（这一档会排到读完之后）。 */
  function accepts(state: State): boolean {
    if (!current(generation)) return false;
    if (state.view) return state.view.authority.kind !== 'unavailable';
    return state.reading;
  }
  /** 落定后的本机状态是否已经是用户点的那一档（是就不用再写一遍，也不许把"正在保存…"挂着不走）。 */
  function satisfied(view: SiteMovieView | undefined, intent: CardIntent): boolean {
    if (!view) return false;
    return 'status' in intent.change ? view.status === intent.change.status : view.isFavorite === intent.change.isFavorite;
  }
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
      // 排队补发期间不出隐藏结论：这张卡的选择还没落定，按旧状态把卡藏掉会让用户点了找不到。
      const judgeable = display && !state.reading && !state.busy && !state.pending && !state.error && !dirty.has(siteMovieKey(state.ref));
    const baseReasons = judgeable ? movieCardFilterReasons(view, display, settings.categoryFilter) : [];
    // WP-2 演员判定与状态判定同门控：读写忙/脏/错误期不出结论，未解析卡由判定层自然返回空。
    const actorReasons = judgeable ? actorExtras?.reasons(state.ref, settings) ?? [] : [];
    filtering.set(root, actorReasons.length ? [...baseReasons, ...actorReasons] : baseReasons);
      mount.badge.textContent = view ? (view.status ? labels[view.status] : view.group?.conflicts.status ? '状态有分歧' : '关联不可用') + (view.isFavorite ? ' · 收藏' : '') : '正在读取…';
      mount.badge.dataset.movieStatus = view?.status ?? '';
      mount.media.textContent = view?.authority.kind === 'legacy' ? mediaBadges(view.media).join(' · ') : '';
      mount.media.hidden = !settings.showStatusBadge || !mount.media.textContent;
      mount.badge.title = view?.group ? automaticMovieStateNotice(view) : view?.authority.kind === 'legacy' ? '共用已关联记录的状态' : '拓展本机状态';
      // 排队/在途都算「正在保存…」，与详情页同一说法；失败时错误文案优先，绝不让一次点击看上去没发生过。
      const busyNotice = !state.error && (state.busy || state.pending !== null);
      mount.feedback.textContent = state.error || (busyNotice ? '正在保存…' : '') || (view?.group && (view.group.conflicts.status || view.group.conflicts.favorite || view.group.conflicts.lists.length) ? '来源选择不一致，请在详情确认' : '') || (view?.authority.kind === 'unavailable' ? '请在详情页处理失效关联' : '');
      // 进度提示不是失败，不能用错误配色；其余既有说法维持原样式不变。
      mount.feedback.dataset.tone = busyNotice ? 'busy' : 'error';
      // 让读屏也知道这张卡还有未落定的操作；提示文字本身走 role="status" 播报。
      mount.host.setAttribute('aria-busy', String(busyNotice));
      mount.retry.hidden = !state.error;
      mount.retry.disabled = state.busy || state.reading;
      for (const button of mount.buttons) {
        if (button.dataset.favorite !== undefined) button.textContent = view?.isFavorite ? '已收藏' : '收藏';
        // 读取在途不再置灰：置灰会让浏览器直接吞掉这一击，用户点了完全没反应。改为可点，点击由 save() 排队补发。
        button.disabled = !accepts(state);
        const target = button.dataset.favorite !== undefined ? FAVORITE_TARGET : button.dataset.status ?? '';
        button.dataset.pending = state.pending?.target === target ? 'true' : 'false';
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
          if (current(token)) for (const { state } of batch) { state.reading = false; replay(state, token); render(state); }
        }
      }
    } finally { if (token === generation) running = false; }
  }
  /** 本次读取/写入落定后，把用户在这张卡上记下的那一档补发出去；卡片已换代、已被摘走或已经就是那一档，就把它清掉。 */
  function replay(state: State, token: number): void {
    const intent = state.pending;
    if (!intent) return;
    // 还有一次读写在途：继续排队，由那一次的落定处再补发，这里不抢先写。
    if (state.reading || state.busy) return;
    // 排队项只属于记下它的那一代：换页、换片（states 里已经不再是这个对象）、读失败后没读到可用结果、
    // 或落定后本机状态已经是那一档，都就此作废——不许把上一部的选择写到下一部上，也不许留一条挂死的"正在保存…"。
    if (!current(token) || states.get(siteMovieKey(state.ref)) !== state || !accepts(state) || satisfied(state.view, intent)) { state.pending = null; render(state); return; }
    void save(state, intent);
  }
  async function save(state: State, intent: CardIntent): Promise<void> {
    if (!accepts(state)) return;
    // 读或写还在途时这一击不许丢：记下用户点的那一档，等本次落定后自动补发（render 期间按钮就显示"正在保存…"）。
    if (state.busy || state.reading || !state.view) { state.pending = intent; render(state); return; }
    // 直接落写也把这一档记在卡片上：整段写入期间按钮都保持"正在处理"观感，落定后由 finally 撤下。
    const change = intent.change;
    const token = generation; state.pending = intent; state.busy = true; state.error = ''; render(state);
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
      if (current(token)) {
        state.busy = false;
        // 这一档刚刚已经试过了（无论成败）：这里只等写入期间新排进来的那一档；失败不自动重试，免得把错误提示冲掉、把后台写打成循环。
        if (state.pending === intent) state.pending = null;
        replay(state, token); render(state); schedule();
      }
    }
  }
  function mount(binding: MovieBinding, state: State): void {
    const root = binding.root;
    const href = binding.link?.href;
    // 快捷按钮的取舍一次判定（门控里已含主开关），下面三处都读这个结果而不是开关字段
    const quickAction = isMovieCardStatusQuickActionEnabled(settings);
    const host = document.createElement('div'); host.dataset.siteMovieCard = ''; host.dataset.javdbExtensionOwned = '';
    // 布局能力写在宿主属性上，CSS 用 :host([data-site-movie-card-layout="flow"]) 切换；缺省布局不写属性，存量 DOM 零变化。
    if (controlsLayout === 'flow') host.dataset.siteMovieCardLayout = 'flow';
    host.hidden = !settings.showStatusBadge && !quickAction;
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style'); style.textContent = styles;
    const section = document.createElement('section'); section.setAttribute('aria-label', '拓展影片状态');
    const badge = document.createElement('span'); badge.className = 'badge'; badge.hidden = !settings.showStatusBadge;
    const media = document.createElement('span'); media.className = 'badge media-badge'; media.hidden = true;
    const actions = document.createElement('div'); actions.className = 'actions';
    const buttons: HTMLButtonElement[] = [];
    if (quickAction) for (const [value, label] of Object.entries(labels)) {
      const button = document.createElement('button'); button.type = 'button'; button.dataset.status = value;
      button.textContent = label; button.title = `标记为${label}`;
      button.addEventListener('click', () => {
        if (!host.isConnected || !root.contains(host) || (binding.link && (!root.contains(binding.link) || binding.link.href !== href))) return;
        void save(state, { target: value, change: { status: value as VideoStatus } });
      }); actions.append(button); buttons.push(button);
    }
    if (quickAction) {
      const button = document.createElement('button'); button.type = 'button'; button.dataset.favorite = ''; button.setAttribute('aria-label', '拓展收藏');
      button.addEventListener('click', () => {
        if (!host.isConnected || !root.contains(host) || (binding.link && (!root.contains(binding.link) || binding.link.href !== href))) return;
        void save(state, { target: FAVORITE_TARGET, change: { isFavorite: state.view?.isFavorite !== true } });
      }); actions.append(button); buttons.push(button);
    }
    const feedback = document.createElement('span'); feedback.className = 'feedback'; feedback.setAttribute('role', 'status');
    const retry = document.createElement('button'); retry.type = 'button'; retry.textContent = '重新读取'; retry.hidden = true;
    retry.addEventListener('click', () => { dirty.add(siteMovieKey(state.ref)); schedule(); });
    section.append(badge, media, actions, feedback, retry); shadow.append(style, section);
    // 独立于原站链接：overlay 浮在卡片内不改变卡片高度；flow 走文档流撑高卡片，由站点布局按真实高度重排。
    let restorePosition = () => {};
    if (controlsLayout !== 'flow' && !host.hidden && root instanceof HTMLElement && (!getComputedStyle(root).position || getComputedStyle(root).position === 'static')) {
      const original = root.style.position; root.style.position = 'relative';
      restorePosition = () => { if (root.style.position === 'relative') root.style.position = original; };
    }
    host.addEventListener('click', event => { event.stopPropagation(); });
    root.append(host); mounts.set(root, { host, state, badge, media, buttons, feedback, retry, restorePosition }); render(state);
  }
  function update(page: SitePage): void {
    const actorActive = actorExtras?.hasActive(settings) === true;
    // 快捷按钮判定与 JavDB 遗留列表同源（子开关随主开关压制），两条路径不许各有各的说法
    if (!settings.enabled || (!settings.showStatusBadge && !isMovieCardStatusQuickActionEnabled(settings) && !hasMovieCardFilters(display, settings.categoryFilter, actorActive)) || page.snapshot.kind === 'unsupported' || page.snapshot.kind === 'detail') { clear(); return; }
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
      if (!state) { state = { ref, movie, busy: false, reading: false, error: '', pending: null }; states.set(key, state); dirty.add(key); }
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
