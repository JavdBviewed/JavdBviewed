/**
 * @file crosslineLogoutEvidence.ts
 * @description 可信退出的取证入口：在内容脚本的同步段挂载，不等配置与站点分块
 * @module apps/content
 */
import { sendRuntimeMessage } from '../../platform/browser/runtimeMessages';
import { JAVDB_LOGOUT_PATH } from '../../features/routeManagement/javdbLoginVerification';
import { crosslineMirrorHost } from '../../features/routeManagement/crosslineHostShape';

/** 一次页面交互里取证需要看的两个字段；真实事件与本模块的调用方都满足它。 */
export type CrosslineLogoutActivation = Pick<Event, 'isTrusted' | 'target'>;

/** 观察到可信退出的订阅者；只负责撤销本地界面，不参与投递。 */
export type CrosslineLogoutObserver = () => void;

const observers = new Set<CrosslineLogoutObserver>();

/** 取证窗口：是否已投递与卸载入口。同一文档只投递一次。 */
let watch: { delivered: boolean; detach: () => void } | undefined;

/**
 * 只在 JavDB 线路的 HTTPS 页面上取证；线路是否真的启用、退出落在哪个 cookie store
 * 一律由后台按发送者判定，内容脚本这边不读配置，免得取证被配置读取拖后。
 */
export function isCrosslinePageOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    return url.protocol === 'https:' && !url.port && crosslineMirrorHost(url.hostname) !== null;
  } catch {
    return false;
  }
}

/** 认站点自己的退出控件：可信交互、同源、命中既有退出路径；其余一律不算退出。 */
export function isTrustedCrosslineLogout(event: CrosslineLogoutActivation, origin: string): boolean {
  if (!event.isTrusted || !(event.target instanceof Element)) return false;
  const control = event.target.closest('a[href],form[action],button[formaction]');
  if (!control) return false;
  const raw = control.getAttribute('href') ?? control.getAttribute('action') ?? control.getAttribute('formaction');
  if (!raw) return false;
  try {
    const url = new URL(raw, origin);
    return url.origin === origin && JAVDB_LOGOUT_PATH.test(url.pathname);
  } catch {
    return false;
  }
}

/**
 * 把一次页面交互按可信退出投递给后台，再通知本地界面撤销。
 * 顺序不能反：退出导航可能在本帧内就把文档带走，先撤界面会把投递一起带走。
 */
export function captureCrosslineLogout(event: CrosslineLogoutActivation, origin: string): void {
  if (watch?.delivered || !isTrustedCrosslineLogout(event, origin)) return;
  if (watch) watch.delivered = true;
  void sendRuntimeMessage({ type: 'JAVDB_CROSSLINE_PAGE:LOGOUT' }).catch(() => undefined);
  for (const observer of [...observers]) observer();
}

/**
 * 挂载可信退出取证：内容入口在同步段调用一次即够；登录提示模块再调用时复用同一窗口，
 * 因此同一次退出只投递一次。返回的卸载函数由最早的调用方持有。
 */
export function installCrosslineLogoutEvidence(options: { origin?: string } = {}): () => void {
  if (watch) return watch.detach;
  const origin = options.origin ?? location.origin;
  if (!isCrosslinePageOrigin(origin)) return (): void => { /* 不在取证范围内的页面无需卸载。 */ };
  const onActivation = (event: Event): void => { captureCrosslineLogout(event, origin); };
  const detach = (): void => {
    document.removeEventListener('click', onActivation, true);
    document.removeEventListener('submit', onActivation, true);
    if (watch && watch.detach === detach) watch = undefined;
  };
  document.addEventListener('click', onActivation, true);
  document.addEventListener('submit', onActivation, true);
  watch = { delivered: false, detach };
  return detach;
}

/** 订阅本站的可信退出（用于撤销提示界面），返回取消订阅。 */
export function onCrosslineLogout(observer: CrosslineLogoutObserver): () => void {
  observers.add(observer);
  return () => { observers.delete(observer); };
}
