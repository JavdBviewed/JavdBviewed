/**
 * @file entries.ts
 * @description 页内播放入口注入与生命周期（javbuddy 融合定稿 · 页内播放）：
 *              - 列表卡：封面左下「播放」胶囊 + 右上角「3 源」角标；
 *              - 详情页：标题行下方操作条（播放 / 用 PotPlayer 打开 / 3 个源可播）；
 *              - 由 veEnableInlinePlayer 开关控制，关掉立即撤掉入口并关闭播放器。
 * @module features/inlinePlayer
 */
import { extractVideoId, extractVideoIdFromPage } from '../../../platform/browser';
import { closeRegisteredOverlay, hasRegisteredOverlay } from './overlayRegistry';
import { INLINE_PLAYER_CSS, INLINE_PLAYER_STYLE_ID } from './styles';
import { clearInlinePlayerDnr } from './dnrClient';
import { isInlinePlayerEnabled } from '../gate';
import { ensureCoverHost } from '../../../utils/coverHost';

const ENTRY_ATTR = 'data-jdb-inline-entry';
const SCAN_THROTTLE_MS = 120;

const PLAY_ICON = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>';
const PAUSE_ICON = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4" height="14"/><rect x="14" y="5" width="4" height="14"/></svg>';

interface EntrySnapshot {
  code: string;
  title: string;
  kind: 'list' | 'detail';
}

function isJavdbHost(): boolean {
  const host = window.location.hostname;
  // JavBus/AVMOO/JAVLibrary 列表卡封面左下同样挂「在线播放」入口；详情页 JavBus 无 .movie-panel-info，scanDetail 自然不落点。
  return host.includes('javdb') || host.includes('javbus') || host.includes('avmoo') || host.includes('javlibrary');
}

function isDetailRoute(): boolean {
  return /^\/v\//.test(window.location.pathname);
}

function ensureStyle(): void {
  if (document.getElementById(INLINE_PLAYER_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = INLINE_PLAYER_STYLE_ID;
  style.textContent = INLINE_PLAYER_CSS;
  document.head.appendChild(style);
}

function ensurePositioned(target: HTMLElement): void {
  const position = window.getComputedStyle(target).position;
  if (position === 'static' || !position) {
    target.style.position = 'relative';
  }
}

function setCapsuleState(button: HTMLElement, state: 'idle' | 'playing' | 'disabled', kind: 'list' | 'detail'): void {
  const icon = button.querySelector('.jdb-ip-entry__icon');
  const label = button.querySelector('.jdb-ip-entry__label');
  button.classList.toggle('jdb-ip-entry--playing', state === 'playing');
  button.classList.toggle('jdb-ip-entry--disabled', state === 'disabled');
  (button as HTMLButtonElement).disabled = state === 'disabled';
  if (state === 'disabled') {
    if (icon) icon.remove();
    if (label) label.textContent = '暂不可播';
    button.title = '未能识别番号，暂不可播';
    return;
  }
  if (label) label.textContent = state === 'playing' ? '播放中' : '播放';
  button.title = state === 'playing' ? '页内播放中' : '在线播放：去源站找可播版本';
  if (icon) icon.innerHTML = state === 'playing' ? PAUSE_ICON : PLAY_ICON;
  else {
    const span = document.createElement('span');
    span.className = 'jdb-ip-entry__icon';
    span.innerHTML = state === 'playing' ? PAUSE_ICON : PLAY_ICON;
    button.insertBefore(span, label || null);
  }
}

function createCapsule(kind: 'list' | 'detail', snapshot: EntrySnapshot): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.setAttribute(ENTRY_ATTR, kind);
  button.setAttribute('data-code', snapshot.code || '');
  button.className = `jdb-ip-entry jdb-ip-entry--${kind}`;

  const icon = document.createElement('span');
  icon.className = 'jdb-ip-entry__icon';
  icon.innerHTML = PLAY_ICON;
  const label = document.createElement('span');
  label.className = 'jdb-ip-entry__label';
  label.textContent = '播放';
  button.append(icon, label);

  if (kind === 'list') {
    const markHover = (hovering: boolean) => {
      const card = button.closest('.item, .enhanced-cover-container, .column-video-cover');
      if (card) card.classList.toggle('jdb-ip-hovering', hovering);
    };
    button.addEventListener('mouseenter', () => markHover(true));
    button.addEventListener('mouseleave', () => markHover(false));
  }

  if (!snapshot.code) {
    setCapsuleState(button, 'disabled', kind);
    return button;
  }
  setCapsuleState(button, 'idle', kind);

  button.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    openOverlayFor(snapshot);
  });
  return button;
}

function createSourceCountBadge(text: string, className: string): HTMLSpanElement {
  const badge = document.createElement('span');
  badge.className = className;
  badge.textContent = text;
  return badge;
}

async function launchPotPlayerFor(snapshot: EntrySnapshot): Promise<void> {
  if (!snapshot.code) return;
  const [{ resolveInlinePlay }, { launchPotPlayer }, { showToast }] = await Promise.all([
    import('../application/resolve'),
    import('./potplayer'),
    import('../../../platform/browser/toast'),
  ]);
  const result = await resolveInlinePlay({ code: snapshot.code, title: snapshot.title });
  // PotPlayer 优先不校验 Referer 的 JPTT，其次任意已解析成功的源
  const success = result.attempts.filter((attempt) => attempt.ok);
  const preferred = success.find((attempt) => attempt.sourceId === 'JPTT') || success[0];
  if (!preferred) {
    if (result.status === 'ok') {
      const fallback = await launchPotPlayer(result.url, result.referer, snapshot.title);
      if (!fallback) showToast('PotPlayer 唤起失败，请检查本机协议处理程序', 'error');
      return;
    }
    showToast('未找到可交给 PotPlayer 的播放源', 'error');
    return;
  }
  const launched = await launchPotPlayer(preferred.url, preferred.referer, snapshot.title);
  if (!launched) showToast('PotPlayer 唤起失败，请检查本机协议处理程序', 'error');
}

function syncPlayingState(code: string, playing: boolean): void {
  const entries = document.querySelectorAll<HTMLElement>(`[${ENTRY_ATTR}][data-code="${CSS.escape(code)}"]`);
  entries.forEach((entry) => {
    const kind = (entry.getAttribute(ENTRY_ATTR) === 'detail' ? 'detail' : 'list') as 'list' | 'detail';
    if (!entry.classList.contains('jdb-ip-entry--disabled')) {
      setCapsuleState(entry, playing ? 'playing' : 'idle', kind);
    }
  });
}

function openOverlayFor(snapshot: EntrySnapshot): void {
  // 动态加载弹层（React + 播放器 + hls）避免拖慢页面启动，也避免入口单测加载播放器依赖
  void import('./overlay').then(({ openInlinePlayerOverlay }) => {
    openInlinePlayerOverlay({
      code: snapshot.code,
      title: snapshot.title,
      onStateChange: (playing) => syncPlayingState(snapshot.code, playing),
    });
  });
}

// —— 详情页 ——

function readDetailTitle(): string {
  const el = document.querySelector('h2.current-title strong') || document.querySelector('.video-title strong') || document.querySelector('h2.title strong');
  const raw = el?.textContent?.trim() || document.title.replace(/\s*[|｜]\s*JavDB[\s\S]*$/i, '').trim();
  return raw.slice(0, 140);
}

function scanDetail(): void {
  const existing = document.querySelector<HTMLElement>('.jdb-ip-detail-actions');
  const panel = document.querySelector<HTMLElement>('.movie-panel-info');
  // 已有入口行且仍在详情信息栏里（或页面没有信息栏）就复用；
  // 若被站点重排移出信息栏，则回收后在当前锚点重建，保证不重复、不丢。
  if (existing && (!panel || existing.closest('.movie-panel-info') === panel)) return;
  if (existing) existing.remove();

  const code = extractVideoIdFromPage() || '';
  const snapshot: EntrySnapshot = { code, title: readDetailTitle(), kind: 'detail' };

  const row = document.createElement('div');
  row.className = 'jdb-ip-detail-actions';
  const play = createCapsule('detail', snapshot);
  const pot = document.createElement('button');
  pot.type = 'button';
  pot.className = 'jdb-ip-pot-btn';
  pot.textContent = '用 PotPlayer 打开';
  pot.disabled = !snapshot.code;
  pot.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    void launchPotPlayerFor(snapshot);
  });
  const badge = createSourceCountBadge('3 个源可播', 'jdb-ip-entry-badge');
  row.append(play, pot, badge);

  // 详情页右侧信息栏：放在「下載 / 釘住（訂正）」按钮块下方、想看/看过统计上方。
  if (panel) {
    row.classList.add('panel-block');
    // 站点的操作按钮块可能直接挂在 .movie-panel-info 下，也可能包在 .review-buttons 等容器里
    // （线上页面的「下載/釘住/訂正」块就嵌在 .review-buttons 内）。两种结构都要能找到，
    // 且入口行始终插在该容器（panel 的直接子节点）之后，作为 panel 的稳定直接子节点，
    // 避免被站点重绘内部容器时一起带走。
    const topLevelChildOfPanel = (el: HTMLElement): HTMLElement => {
      let current: HTMLElement = el;
      while (current.parentElement && current.parentElement !== panel) {
        current = current.parentElement;
      }
      return current;
    };
    const blocks = Array.from(panel.querySelectorAll<HTMLElement>('.panel-block'));
    const isActionButton = (block: HTMLElement): boolean =>
      Array.from(block.querySelectorAll<HTMLElement>('a.button, button.button')).some((button) =>
        /下載|下载|釘住|钉住|訂正|订正/.test((button.textContent || '').trim()),
      );
    const actionBlock = [...blocks].reverse().find(isActionButton);
    if (actionBlock) {
      const anchor = topLevelChildOfPanel(actionBlock);
      anchor.insertAdjacentElement('afterend', row);
      return;
    }
    const statsBlock = blocks.find((block) => /人想看|人看過|人看过/.test(block.textContent || ''));
    if (statsBlock) {
      const anchor = topLevelChildOfPanel(statsBlock);
      anchor.insertAdjacentElement('beforebegin', row);
      return;
    }
    panel.appendChild(row);
    return;
  }

  // 找不到详情页右栏结构时，回落到标题行下方；再找不到才回落到封面（保证入口仍可用）
  const titleHost = document.querySelector<HTMLElement>('.video-title, h2.current-title, h2.title.is-4, h2.title, .title.is-4');
  if (titleHost && titleHost.parentElement) {
    titleHost.insertAdjacentElement('afterend', row);
    return;
  }
  const fallback = (document.querySelector('.enhanced-cover-container') || document.querySelector('.column-video-cover')) as HTMLElement | null;
  if (!fallback) return;
  ensurePositioned(fallback);
  fallback.appendChild(row);
}

// —— 列表卡 ——

function scanList(): void {
  // JavDB 列表在 .movie-list .item（封面 .cover/a.box）；JavBus 在 #waterfall .item（封面 .photo-frame，番号在 .photo-info 首枚 date，标题在 img[title]）；
  // AVMOO/JAVLibrary 封面是链接包裹的 img（.movie-card > a、.video > a），回落到 img 父节点，播放入口与水印同挂封面左下。
  const items = document.querySelectorAll<HTMLElement>('.movie-list .item, #waterfall .item, .movie-card, .videothumblist .video');
  items.forEach((item) => {
    if (item.querySelector(`[${ENTRY_ATTR}="list"]`)) return;
    const cover = ensureCoverHost((item.querySelector('.cover') || item.querySelector('.photo-frame') || item.querySelector('a.box') || item.querySelector('img.poster') || item.querySelector('img')?.parentElement || item) as HTMLElement);
    ensurePositioned(cover);
    const codeText = item.querySelector('div.video-title > strong')?.textContent || item.querySelector('.photo-info date')?.textContent || item.querySelector('.movie-meta span')?.textContent || item.querySelector('.id')?.textContent || '';
    const code = codeText ? (extractVideoId(codeText) || '') : '';
    const titleText = (item.querySelector('div.video-title')?.textContent?.trim() || item.querySelector('.photo-frame img')?.getAttribute('title')?.trim() || item.querySelector('img.poster')?.getAttribute('alt')?.trim() || item.querySelector('.movie-name span')?.textContent?.trim() || item.querySelector('.title')?.textContent?.trim() || '').slice(0, 140);
    const snapshot: EntrySnapshot = { code, title: titleText, kind: 'list' };
    cover.appendChild(createCapsule('list', snapshot));
    if (!cover.querySelector('.jdb-ip-source-count')) {
      cover.appendChild(createSourceCountBadge('3 源', 'jdb-ip-source-count'));
    }
  });
}

// —— 控制器 ——

class InlinePlayerEntryController {
  private installed = false;
  private enabled = false;
  private observer: MutationObserver | null = null;
  private scanTimer: number | null = null;
  private overlayClosedListener: (() => void) | null = null;

  /** 页面初始化与 settings-updated 时调用：开=注入入口；关=撤入口 + 关播放器 */
  sync(settings: unknown): void {
    const enabled = isInlinePlayerEnabled(settings) && isJavdbHost();
    this.enabled = enabled;
    if (!enabled) {
      this.dispose();
      return;
    }
    this.install();
  }

  private install(): void {
    if (this.installed) return;
    this.installed = true;
    ensureStyle();
    this.scanNow();
    this.overlayClosedListener = () => {
      // 关闭弹层：立刻补一次（不等 120ms 节流），再排一次兜底，覆盖站点/增强脚本的延迟重绘。
      this.scanNow();
      this.scheduleScan();
      window.setTimeout(() => this.scheduleScan(), 350);
    };
    document.addEventListener('jdb-inline-player-closed', this.overlayClosedListener);
    try {
      this.observer = new MutationObserver(() => this.scheduleScan());
      this.observer.observe(document.body, { childList: true, subtree: true });
    } catch {
      this.observer = null;
    }
  }

  private scheduleScan(): void {
    if (this.scanTimer !== null) return;
    this.scanTimer = window.setTimeout(() => {
      this.scanTimer = null;
      if (this.installed) this.scanNow();
    }, SCAN_THROTTLE_MS);
  }

  private scanNow(): void {
    try {
      if (isDetailRoute()) scanDetail();
      else scanList();
    } catch {
      // 站点重绘中间态可能让某次扫描抛错；不打断控制器，等下一次观察回调/兜底重扫补回。
    }
  }

  /** 撤掉入口、观察器、样式与已打开的播放器；关开关时立即生效 */
  dispose(): void {
    if (this.scanTimer !== null) {
      window.clearTimeout(this.scanTimer);
      this.scanTimer = null;
    }
    if (this.observer) {
      this.observer.disconnect();
      this.observer = null;
    }
    if (this.overlayClosedListener) {
      document.removeEventListener('jdb-inline-player-closed', this.overlayClosedListener);
      this.overlayClosedListener = null;
    }
    this.installed = false;
    document.querySelectorAll(`[${ENTRY_ATTR}]`).forEach((el) => el.remove());
    document.querySelectorAll('.jdb-ip-detail-actions, .jdb-ip-source-count, .jdb-ip-entry-badge').forEach((el) => el.remove());
    document.querySelectorAll('.jdb-ip-hovering').forEach((el) => el.classList.remove('jdb-ip-hovering'));
    if (hasRegisteredOverlay()) {
      closeRegisteredOverlay();
    }
    void clearInlinePlayerDnr();
    document.getElementById(INLINE_PLAYER_STYLE_ID)?.remove();
  }
}

export const inlinePlayerEntryController = new InlinePlayerEntryController();
