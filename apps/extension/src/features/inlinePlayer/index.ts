/**
 * @file index.ts
 * @description 页内播放（12-15 MVP）公开出口：开关解析、入口控制器、解析编排与测试夹具
 * @module features/inlinePlayer
 */
export { isInlinePlayerEnabled } from './gate';
export { inlinePlayerEntryController } from './content/entries';
export { resolveInlinePlay, INLINE_RESOLVE_BUDGET_MS, INLINE_SUB_WAIT_MS, INLINE_CF_RESOLVE_BUDGET_MS } from './application/resolve';
export { InlinePlayCache, inlineCacheKey, inlinePlayCache, INLINE_CACHE_FAILURE_TTL_MS, INLINE_CACHE_SUCCESS_TTL_MS } from './domain/cache';
export { pickByPriority } from './domain/selection';
export { pageCodeOk } from './domain/pageGuard';
export type {
  InlineFetchText,
  InlinePlayResolveFail,
  InlinePlayResolveOk,
  InlinePlayResolveResult,
  InlineSourceAttempt,
  InlineSourceId,
} from './domain/types';
export { INLINE_SOURCE_ORDER } from './domain/types';
export {
  extractJavrateDetail,
  extractJavrateDetailHref,
  extractJavrateSignedUrl,
  extractJpttM3u8,
  extractMissavM3u8,
  jpttPageUrl,
  javrateSearchUrl,
  missavPageUrl,
  missavFallbackPageUrl,
  missavPageUrls,
  MISSAV_MIRROR_ORIGIN,
  MISSAV_FALLBACK_ORIGIN,
} from './sources/extractors';
export { resolveInlineSource } from './sources/resolveSource';
export {
  buildInlinePlayerDnrRules,
  registerInlinePlayerDnrRouter,
  syncInlinePlayerDnr,
  registrableDomainOf,
  INLINE_PLAYER_RULE_ID_BASE,
  INLINE_PLAYER_RULE_ID_MAX,
} from './background/inlinePlayerDnr';
export { resolutionFailureHeadline, playbackFailurePresentation } from './domain/failureMessage';
