/**
 * @file entries.ts
 * @description 页内播放入口注入与生命周期：
 *              - 详情页封面右下 148×44 胶囊（挂 .enhanced-cover-container，缺失时回落原封面容器）；
 *              - 列表卡封面左下 56×25 胶囊（挂 .movie-list .item 的 .cover）；
 *              - 由 veEnableInlinePlayer 开关控制，关掉立即撤掉入口并关闭播放器。
 *              按番号触发「在线播放」，不劫持卡片/封面其它区域的点击。
 * @module features/inlinePlayer
 */
import { extractVideoId, extractVideoIdFromPage } from '../../../platform/browser';
import { closeRegisteredOverlay, hasRegisteredOverlay } from './overlayRegistry';
import { INLINE_PLAYER_CSS, INLINE_PLAYER_STYLE_ID } from './styles';
import { clearInlinePlayerDnr } from './dnrClient';
import { isInlinePlayerEnabled } from '../gate';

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
  return host.includes('javdb');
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
  if (label) label.textContent = state === 'playing' ? '播放中' : '在线播放';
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
  icon.innerHTML = PLAY_ICON; // 样式条目（列表版）需要 SVG 尺寸
  const label = document.createElement('span');
  label.className = 'jdb-ip-entry__label';
  label.textContent = '在线播放';
  // 基础样式里 .jdb-ip-entry--list 的图标是 12×12，这里把 SVG 也设成 100%
  button.append(icon, label);

  const markHover = (hovering: boolean) => {
    const card = button.closest('.item, .enhanced-cover-container, .column-video-cover');
    if (card) card.classList.toggle('jdb-ip-hovering', hovering);
  };
  button.addEventListener('mouseenter', () => markHover(true));
  button.addEventListener('mouseleave', () => markHover(false));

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
  const el = document.querySelector('h2.current-title strong') || document.querySelector('.video-title strong');
  const raw = el?.textContent?.trim() || document.title.replace(/\s*[|｜]\s*JavDB[\s\S]*$/i, '').trim();
  return raw.slice(0, 140);
}

function scanDetail(): void {
  const target = (document.querySelector('.enhanced-cover-container') ||
    document.querySelector('.column-video-cover')) as HTMLElement | null;
  if (!target) return;
  if (target.querySelector(`[${ENTRY_ATTR}="detail"]`)) return;
  ensurePositioned(target);
  const code = extractVideoIdFromPage() || '';
  const snapshot: EntrySnapshot = { code, title: readDetailTitle(), kind: 'detail' };
  target.appendChild(createCapsule('detail', snapshot));
}

// —— 列表卡 ——

function scanList(): void {
  const items = document.querySelectorAll<HTMLElement>('.movie-list .item');
  items.forEach((item) => {
    if (item.querySelector(`[${ENTRY_ATTR}="list"]`)) return;
    const cover = (item.querySelector('.cover') || item.querySelector('a.box') || item) as HTMLElement;
    ensurePositioned(cover);
    const codeText = item.querySelector('div.video-title > strong')?.textContent || '';
    const code = codeText ? (extractVideoId(codeText) || '') : '';
    const titleText = item.querySelector('div.video-title')?.textContent?.trim().slice(0, 140) || '';
    const snapshot: EntrySnapshot = { code, title: titleText, kind: 'list' };
    cover.appendChild(createCapsule('list', snapshot));
  });
}

// —— 控制器 ——

class InlinePlayerEntryController {
  private installed = false;
  private enabled = false;
  private observer: MutationObserver | null = null;
  private scanTimer: number | null = null;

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
    if (isDetailRoute()) scanDetail();
    else scanList();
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
    this.installed = false;
    document.querySelectorAll(`[${ENTRY_ATTR}]`).forEach((el) => el.remove());
    document.querySelectorAll('.jdb-ip-hovering').forEach((el) => el.classList.remove('jdb-ip-hovering'));
    if (hasRegisteredOverlay()) {
      closeRegisteredOverlay();
    }
    void clearInlinePlayerDnr();
    document.getElementById(INLINE_PLAYER_STYLE_ID)?.remove();
  }
}

export const inlinePlayerEntryController = new InlinePlayerEntryController();
