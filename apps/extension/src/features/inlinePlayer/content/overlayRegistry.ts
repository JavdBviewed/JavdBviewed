/**
 * @file overlayRegistry.ts
 * @description 弹层开关的轻量登记处：让入口控制器无需静态引用 React/播放器模块即可关闭弹层
 * @module features/inlinePlayer
 */
type OverlayCloser = () => void;

let closer: OverlayCloser | null = null;

export function registerOverlayCloser(next: OverlayCloser | null): void {
  closer = next;
}

export function closeRegisteredOverlay(): boolean {
  if (!closer) return false;
  const fn = closer;
  closer = null;
  fn();
  return true;
}

export function hasRegisteredOverlay(): boolean {
  return closer !== null;
}
