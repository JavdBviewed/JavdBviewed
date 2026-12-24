/**
 * @file overlay.ts
 * @description 页内播放弹层承载：创建遮罩/面板 DOM，挂 React 包装层，负责卸载与层级
 * @module features/inlinePlayer
 */
import { createRoot, type Root } from 'react-dom/client';
import { InlinePlayerPanel } from '../ui/InlinePlayerPanel';
import { closeRegisteredOverlay, hasRegisteredOverlay, registerOverlayCloser } from './overlayRegistry';

export interface InlinePlayerOverlayHandle {
  close: () => void;
}

const OVERLAY_ATTR = 'data-jdb-inline-player';

function ensureStyle(): void {
  // 样式由 entries 注入；这里只做兜底，避免弹层在无入口页打开时裸奔
  void import('./styles').then(({ INLINE_PLAYER_CSS, INLINE_PLAYER_STYLE_ID }) => {
    if (document.getElementById(INLINE_PLAYER_STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = INLINE_PLAYER_STYLE_ID;
    style.textContent = INLINE_PLAYER_CSS;
    document.head.appendChild(style);
  });
}

/** 打开弹层；重复调用会先关掉上一个，保证同页只有一个播放器 */
export function openInlinePlayerOverlay(
  options: { code: string; title: string; onStateChange?: (playing: boolean) => void },
): InlinePlayerOverlayHandle {
  closeInlinePlayerOverlay();
  ensureStyle();

  const overlay = document.createElement('div');
  overlay.className = 'jdb-ip-overlay';
  overlay.setAttribute(OVERLAY_ATTR, '1');

  const panel = document.createElement('div');
  panel.className = 'jdb-ip-panel';

  overlay.appendChild(panel);
  document.body.appendChild(overlay);

  const root: Root = createRoot(panel);

  const close = () => {
    root.unmount();
    overlay.remove();
    document.removeEventListener('keydown', onKeydown, true);
    overlay.removeEventListener('click', onBackdropClick);
    registerOverlayCloser(null);
    options.onStateChange?.(false);
    // 关闭后让入口控制器立即重扫一次：页面局部重绘若把入口行带走，这里能马上补回
    document.dispatchEvent(new Event('jdb-inline-player-closed'));
  };

  const onKeydown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      close();
    }
  };

  const onBackdropClick = (event: MouseEvent) => {
    if (event.target === overlay) close();
  };

  overlay.addEventListener('click', onBackdropClick);
  document.addEventListener('keydown', onKeydown, true);

  root.render(
    <InlinePlayerPanel
      code={options.code}
      title={options.title}
      onClose={close}
    />,
  );

  const handle: InlinePlayerOverlayHandle = {
    close,
  };
  registerOverlayCloser(close);
  options.onStateChange?.(true);
  return handle;
}

export function closeInlinePlayerOverlay(): void {
  if (!hasRegisteredOverlay()) return;
  closeRegisteredOverlay();
}
