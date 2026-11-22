/**
 * @file imageDisplay.ts
 * @description 控制面板「图片显示」设备本地全局闸：关闭时远程封面/缩略图不发请求。
 *   存储走 chrome.storage.local 独立 key `dashboard_image_display_v1`（值 {enabled:boolean}，默认 true）。
 *   该 key 未在 assetRegistry 注册 → shouldSyncStorageItemKey 恒 false，天然不进云同步；
 *   另已加入 storageItemPolicy.DEVICE_PRIVACY_KEYS 双保险。
 *   - React 消费点用 useDashboardImagesEnabled()（useSyncExternalStore，切换即时重渲染）。
 *   - 非 React 消费点用 isDashboardImagesEnabled()（同步读内存缓存）。
 *   - legacy DOM 渲染点在图片上标 data-dash-remote-src 属性；闸关时：新渲染不写 src，
 *     已有 src 的由 layout.css `html[data-dashboard-images=off] img[data-dash-remote-src]` 隐藏；
 *     重新开启时 bindImageDisplayDom 的协调器把 marker 补挂回 src（无需刷新页面）。
 * @module apps/dashboard
 */
import { useSyncExternalStore } from 'react';
import { STORAGE_KEYS } from '../../utils/config';

/** legacy 远程图 marker 属性：值=远程 URL，闸开渲染时也要写上（保证闸关可 CSS 隐藏 + 重开可补挂） */
export const DASH_REMOTE_SRC_ATTR = 'data-dash-remote-src';

/** 根元素属性：off 时触发全局隐藏规则 */
export const DASH_IMAGES_STATE_ATTR = 'data-dashboard-images';

type ImageDisplayState = { enabled?: boolean };

let enabledCache = true;
let initStarted = false;
const listeners = new Set<(enabled: boolean) => void>();

function hasChromeStorageLocal(): boolean {
  return typeof chrome !== 'undefined' && !!chrome?.storage?.local;
}

function readEnabledFlag(raw: unknown): boolean {
  // 非法/缺失值按默认开启处理；仅显式 {enabled:false} 关闭
  if (!raw || typeof raw !== 'object') return true;
  return (raw as ImageDisplayState).enabled !== false;
}

function notifyIfChanged(next: boolean): void {
  if (next === enabledCache) return;
  enabledCache = next;
  for (const cb of [...listeners]) cb(next);
}

/** 同步读当前闸状态（默认开启；init 前保持开启以贴合既有行为） */
export function isDashboardImagesEnabled(): boolean {
  return enabledCache;
}

/**
 * 从 chrome.storage.local 播种闸状态并挂 onChanged 桥接（幂等；无 chrome 环境 no-op）。
 */
export async function initImageDisplay(): Promise<void> {
  if (initStarted) return;
  initStarted = true;
  if (!hasChromeStorageLocal()) return;
  try {
    const res = await chrome.storage.local.get(STORAGE_KEYS.DASHBOARD_IMAGE_DISPLAY);
    notifyIfChanged(readEnabledFlag(res?.[STORAGE_KEYS.DASHBOARD_IMAGE_DISPLAY]));
  } catch (error) {
    console.warn('[dashboard] 图片显示开关初始化失败，按默认开启处理:', error);
  }
  try {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local') return;
      const change = changes?.[STORAGE_KEYS.DASHBOARD_IMAGE_DISPLAY];
      if (!change) return;
      notifyIfChanged(readEnabledFlag(change.newValue));
    });
  } catch (error) {
    console.warn('[dashboard] 图片显示开关 onChanged 桥接失败:', error);
  }
}

/**
 * 写入开关（设备本地）。先即时更新内存缓存并通知订阅者，再落盘；落盘失败不回滚 UI。
 */
export async function setImageDisplayEnabled(enabled: boolean): Promise<void> {
  notifyIfChanged(enabled);
  if (!hasChromeStorageLocal()) return;
  try {
    await chrome.storage.local.set({
      [STORAGE_KEYS.DASHBOARD_IMAGE_DISPLAY]: { enabled },
    });
  } catch (error) {
    console.warn('[dashboard] 图片显示开关持久化失败（仅本次会话生效）:', error);
  }
}

/** 订阅闸状态变化，返回取消订阅函数 */
export function subscribeDashboardImagesEnabled(cb: (enabled: boolean) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** React 消费点：闸状态 hook（切换即时重渲染） */
export function useDashboardImagesEnabled(): boolean {
  return useSyncExternalStore(
    (onStoreChange) => subscribeDashboardImagesEnabled(() => onStoreChange()),
    () => enabledCache,
    () => true,
  );
}

/**
 * 把 marker 属性对应的待载远程图补挂回 src（仅闸开时执行；已带 src 的跳过）。
 * onload 复用 records 封面语义：加 .loaded、移除父级 .skeleton、清理 data-src。
 */
export function hydratePendingDashboardImages(root: ParentNode = document): void {
  if (!enabledCache || typeof root?.querySelectorAll !== 'function') return;
  root.querySelectorAll(`img[${DASH_REMOTE_SRC_ATTR}]`).forEach((el) => {
    const img = el as HTMLImageElement;
    if (img.getAttribute('src')) return;
    const url = img.getAttribute(DASH_REMOTE_SRC_ATTR);
    if (!url) return;
    img.addEventListener('load', () => {
      img.classList.add('loaded');
      img.parentElement?.classList.remove('skeleton');
      img.removeAttribute('data-src');
    }, { once: true });
    img.setAttribute('src', url);
  });
}

function applyDashboardImagesStateAttr(): void {
  if (typeof document === 'undefined' || !document.documentElement) return;
  document.documentElement.setAttribute(
    DASH_IMAGES_STATE_ATTR,
    enabledCache ? 'on' : 'off',
  );
}

/**
 * 绑定闸状态到 DOM（根属性 + 重开补挂协调器）。幂等由调用方保证，返回解绑函数。
 */
export function bindImageDisplayDom(): () => void {
  applyDashboardImagesStateAttr();
  hydratePendingDashboardImages();
  return subscribeDashboardImagesEnabled(() => {
    applyDashboardImagesStateAttr();
    hydratePendingDashboardImages();
  });
}
