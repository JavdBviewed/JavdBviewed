/**
 * @file types.ts
 * @description 页内播放（12-15 MVP）领域类型：源、解析结果、失败原因
 * @module features/inlinePlayer
 */

/** 首版接入的解析源（顺序即优先级：MISSAV → JPTT → JavRate） */
export type InlineSourceId = 'MISSAV' | 'JPTT' | 'JavRate';

export const INLINE_SOURCE_ORDER: readonly InlineSourceId[] = ['MISSAV', 'JPTT', 'JavRate'];

export interface InlineSourceSuccess {
  ok: true;
  sourceId: InlineSourceId;
  /** 可播放的 m3u8；JavRate 为带 token 的签名地址 */
  url: string;
  /** JavRate 未签名原始 m3u8（供 120s 重新换 token；其它源不带） */
  signSourceUrl?: string;
  /** 是否中字（MISSAV/JPTT 首版不判定，恒 false） */
  hasSub: boolean;
  /** 源站页面地址，用于 DNR 注入 Referer */
  referer: string;
}

export interface InlineSourceFailure {
  ok: false;
  sourceId: InlineSourceId;
  reason: string;
}

export type InlineSourceAttempt = InlineSourceSuccess | InlineSourceFailure;

export interface InlinePlayResolveOk {
  status: 'ok';
  code: string;
  url: string;
  sourceId: InlineSourceId;
  hasSub: boolean;
  referer: string;
  attempts: InlineSourceAttempt[];
}

export interface InlinePlayResolveFail {
  status: 'fail';
  code: string;
  /** 各源原因串，给诊断与失败态小字用 */
  diag: string;
  attempts: InlineSourceAttempt[];
}

export type InlinePlayResolveResult = InlinePlayResolveOk | InlinePlayResolveFail;

/** 文本抓取抽象：生产走 background 代理，单测注入假实现 */
export type InlineFetchText = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number },
) => Promise<{ ok: boolean; status: number; text: string }>;
