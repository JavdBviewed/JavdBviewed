/**
 * @file imageToggleButton.ts
 * @description topbar「图片显示」眼睛开关：共享稳定 id 与 legacy 绑定。
 *   React 壳（DashboardShell）以 useDashboardImagesEnabled + setImageDisplayEnabled 渲染交互；
 *   legacy fallback partial 以 bindTopbarImageToggleButton 在 bootstrap 兜底路径绑一次。
 *   语义：闸开（显示图片）→ fa-eye + aria-pressed=false；闸关 → fa-eye-slash + aria-pressed=true。
 * @module dashboard/topbar
 */
import {
  isDashboardImagesEnabled,
  setImageDisplayEnabled,
  subscribeDashboardImagesEnabled,
} from '../../apps/dashboard/imageDisplay';

/** topbar 图片开关按钮稳定 id（React 壳与 legacy partial 一致） */
export const TOPBAR_IMAGE_TOGGLE_BTN_ID = 'topbar-image-toggle-btn';

/** 按钮标题/aria-label 文案（两轨共用）：闸开=动作「隐藏图片」，闸关=动作「显示图片」 */
export function getImageToggleLabel(enabled: boolean): string {
  return enabled ? '隐藏图片' : '显示图片';
}

/** 按钮图标类名（两轨共用） */
export function getImageToggleIconClass(enabled: boolean): string {
  return enabled ? 'fas fa-eye' : 'fas fa-eye-slash';
}

/** 按闸状态刷新按钮图标/标题/aria（legacy 轨使用） */
export function renderImageToggleState(btn: HTMLElement, enabled: boolean): void {
  const icon = btn.querySelector('i');
  if (icon) {
    icon.className = getImageToggleIconClass(enabled);
  }
  const label = getImageToggleLabel(enabled);
  btn.setAttribute('title', label);
  btn.setAttribute('aria-label', label);
  btn.setAttribute('aria-pressed', enabled ? 'false' : 'true');
}

/**
 * 为 legacy topbar 中的图片开关绑定点击与状态刷新（幂等；按钮不存在时 no-op）。
 * 返回解绑函数（订阅释放），与 bindTopbarStarButton 的 fire-and-forget 略有不同，
 * 因状态订阅需要生命周期管理。
 */
export function bindTopbarImageToggleButton(): () => void {
  const btn = document.getElementById(TOPBAR_IMAGE_TOGGLE_BTN_ID);
  if (!btn) return () => {};
  if (btn.dataset.imageToggleBound === '1') return () => {};
  btn.dataset.imageToggleBound = '1';

  renderImageToggleState(btn, isDashboardImagesEnabled());
  btn.addEventListener('click', () => {
    void setImageDisplayEnabled(!isDashboardImagesEnabled());
  });
  return subscribeDashboardImagesEnabled((enabled) => {
    renderImageToggleState(btn, enabled);
  });
}
