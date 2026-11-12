/**
 * @file nativeWriteCapability.ts
 * @description 原站写前置的只读能力探测：不发起任何写请求，只读当前DOM证据
 *   - JavBus详情：登录态才渲染的写锚点 .info .mypointer[value] + 每页CSRF的 input#token
 *   - 探测失败只给ready=false与固定说明，token值本身不进入结果（防泄漏）
 * @module features/workMetadata
 */
import type { NativeWriteCapability } from '../../shared/protocols/siteMovie';

/** 写锚点选择器：JavBus仅在登录态渲染的收藏按钮（10-24 P2实勘，匿名HTML无此元素）。 */
const JAVBUS_ANCHOR_SELECTOR = '.info .mypointer';
/** 每页轮换的CSRF输入框；匿名页也在，故它只能作辅助证据。 */
const JAVBUS_TOKEN_SELECTOR = 'input#token';

function originOf(document: Document): string {
  try { return document.location ? document.location.origin : ''; } catch { return ''; }
}

function readJavbusDetail(document: Document, siteId: string): NativeWriteCapability {
  const base: Omit<NativeWriteCapability, 'ready' | 'reason'> = { siteId, origin: originOf(document), probedAt: Date.now() };
  try {
    const anchors = [...document.querySelectorAll<HTMLElement>(JAVBUS_ANCHOR_SELECTOR)];
    const anchor = anchors.find(item => (item.getAttribute('value') ?? '').trim().length > 0);
    if (!anchor) return { ...base, ready: false, reason: '页面未出现原站收藏按钮（当前可能未登录或页面结构不同），功能待真实登录态验证' };
    const token = document.querySelector<HTMLInputElement>(JAVBUS_TOKEN_SELECTOR);
    if (!token || !(token.value ?? '').trim()) return { ...base, ready: false, reason: '页面缺少原站写所需的会话令牌，功能待真实登录态验证' };
    return { ...base, ready: true };
  } catch {
    return { ...base, ready: false, reason: '页面状态读取失败，功能待真实登录态验证' };
  }
}

/**
 * 只读探测：给定当前文档判断「现在能否向原站发起本片收藏写」。
 * 永不抛错、永不发请求；ready=true 也只代表前置证据在位，不代表写会成功。
 */
export function probeNativeWriteCapability(document: Document, siteId: string): NativeWriteCapability {
  if (siteId === 'javbus') return readJavbusDetail(document, siteId);
  return { siteId, origin: originOf(document), ready: false, reason: '该站点暂未接入原站写能力，功能待真实登录态验证', probedAt: Date.now() };
}
