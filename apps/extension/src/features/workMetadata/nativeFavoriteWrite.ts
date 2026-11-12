/**
 * @file nativeFavoriteWrite.ts
 * @description 原站收藏写执行端（content script）：用户显式发起的单品原站收藏写
 *   - 目标：详情页登录态才渲染的写锚点 .info .mypointer[value]；value 必须与本片番号一致，否则不发请求
 *   - 令牌：页面 input#token（或写成功后内存中的轮换值）；缺失时不发请求
 *   - POST /ajax/addfavorite.php?code=&token=&floor=（10-24 P2 实勘契约），credentials: include，超时中止
 *   - 结果分类：2xx+JSON{act,token} → known-success（act=='err' → known-fail）；
 *     网络中断/超时/非2xx/无法解析 → unknown（结果未确认，永不自动重试）
 *   - 永不抛错；日志条目不携带响应体与令牌原文
 * @module features/workMetadata
 */
import type { NativeWriteJournalEntry, NativeWriteResult, SiteMovieRef } from '../../shared/protocols/siteMovie';

/** 原站写请求超时（ms）；与演员collect同一量级。 */
export const NATIVE_WRITE_POST_TIMEOUT_MS = 8000;
/** JavBus登录态写锚点（匿名HTML无此元素）。 */
const ANCHOR_SELECTOR = '.info .mypointer';
/** 每页轮换的CSRF输入框。 */
const TOKEN_SELECTOR = 'input#token';

export interface NativeFavoriteWriteDeps {
  fetchImpl?: typeof fetch;
  doc?: Document;
  origin?: string;
  getToken?: () => string | null;
  timeoutMs?: number;
  random?: () => number;
  now?: () => number;
  newId?: () => string;
}

export type NativeFavoriteWriteOutcome =
  | { kind: 'not-sent'; reason: string }
  | { kind: 'sent'; result: NativeWriteResult; reason?: string; entry: NativeWriteJournalEntry; rotatedToken?: string };

/** 构造原站收藏端点；floor 由调用方拼在末尾（1-1000，防缓存）。 */
export function buildNativeFavoriteWriteUrl(origin: string, target: string, token: string): string {
  const base = origin.replace(/\/+$/, '');
  return `${base}/ajax/addfavorite.php?code=${encodeURIComponent(target)}&token=${encodeURIComponent(token)}`;
}

/** 读当前页写锚点的目标番号；无锚点或无value返回null（只读）。 */
export function readNativeFavoriteTarget(doc: Document): string | null {
  try {
    const anchor = doc.querySelector<HTMLElement>(ANCHOR_SELECTOR);
    const value = anchor?.getAttribute('value')?.trim() ?? '';
    return value.length ? value : null;
  } catch {
    return null;
  }
}

/** 读当前页令牌（只读；值只用于请求参数，不进入日志）。 */
export function readNativeFavoriteToken(doc: Document): string | null {
  try {
    const token = doc.querySelector<HTMLInputElement>(TOKEN_SELECTOR);
    const value = token?.value ?? '';
    return value.trim().length ? value.trim() : null;
  } catch {
    return null;
  }
}

/**
 * 执行一次显式原站写（单品、单请求、永不重试）：
 * 前置守卫（目标/令牌）→ 单次POST → 响应分类 → 生成日志条目。
 * not-sent 表示请求未发出（前置不满足），不产生日志；sent 的条目由UI经后台落库。
 */
export async function writeNativeFavorite(ref: SiteMovieRef, deps: NativeFavoriteWriteDeps = {}): Promise<NativeFavoriteWriteOutcome> {
  try {
    const doc = deps.doc ?? (typeof document !== 'undefined' ? document : undefined);
    if (!doc) return { kind: 'not-sent', reason: '页面状态不可读，请刷新后重试' };
    const origin = deps.origin ?? (typeof doc.location?.origin === 'string' ? doc.location.origin : '');
    if (!origin) return { kind: 'not-sent', reason: '页面来源不可读，请刷新后重试' };
    const target = readNativeFavoriteTarget(doc);
    if (!target || target !== ref.externalId) return { kind: 'not-sent', reason: '页面目标与本片不符，请刷新后重试' };
    const token = (deps.getToken ?? (() => readNativeFavoriteToken(doc)))();
    if (!token) return { kind: 'not-sent', reason: '页面会话令牌缺失，请刷新页面后重试' };
    const fetchImpl = deps.fetchImpl ?? (typeof fetch === 'function' ? fetch : undefined);
    if (typeof fetchImpl !== 'function') return { kind: 'not-sent', reason: '网络请求不可用，请刷新后重试' };
    const entry: NativeWriteJournalEntry = {
      id: deps.newId?.() ?? (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `native-${Date.now()}-${Math.floor(Math.random() * 1e9)}`),
      siteId: ref.siteId, origin, ref, target, intent: 'favorite', at: deps.now?.() ?? Date.now(), result: 'unknown',
    };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? NATIVE_WRITE_POST_TIMEOUT_MS);
    let response: Response;
    try {
      const random = deps.random ?? Math.random;
      const floor = 1 + Math.floor(random() * 1000);
      response = await (fetchImpl as typeof fetch)(buildNativeFavoriteWriteUrl(origin, target, token) + `&floor=${floor}`, {
        method: 'POST', credentials: 'include', redirect: 'follow', signal: controller.signal,
      });
    } catch {
      entry.reason = '请求未确认，结果未确认，请手动核对原站';
      return { kind: 'sent', result: 'unknown', reason: entry.reason, entry };
    } finally {
      clearTimeout(timer);
    }
    let text = '';
    try { text = await response.text(); } catch {
      entry.reason = '原站响应不可读，结果未确认，请手动核对原站';
      return { kind: 'sent', result: 'unknown', reason: entry.reason, entry };
    }
    if (!response.ok) {
      entry.reason = '原站响应异常，结果未确认，请手动核对原站';
      return { kind: 'sent', result: 'unknown', reason: entry.reason, entry };
    }
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch {
      entry.reason = '原站响应格式变化，结果未确认，请手动核对原站';
      return { kind: 'sent', result: 'unknown', reason: entry.reason, entry };
    }
    const row = (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed as Record<string, unknown> : null;
    if (!row || typeof row.act !== 'string' || typeof row.token !== 'string' || !row.token) {
      entry.reason = '原站响应格式变化，结果未确认，请手动核对原站';
      return { kind: 'sent', result: 'unknown', reason: entry.reason, entry };
    }
    if (row.act === 'err') {
      entry.result = 'known-fail';
      entry.reason = '原站返回限流或操作失败，请手动核对原站';
      return { kind: 'sent', result: 'known-fail', reason: entry.reason, entry };
    }
    entry.result = 'known-success';
    return { kind: 'sent', result: 'known-success', entry, rotatedToken: row.token };
  } catch {
    return { kind: 'not-sent', reason: '写前置检查失败，请刷新后重试' };
  }
}
