/**
 * @file index.ts
 * @description 磁力搜索（多源并发搜索、结果合并、推送到115）统一导出
 * @module features/magnets
 */
export type {
  MagnetExternalSearchResult,
  MagnetResult,
  MagnetSearchConfig,
  MagnetSortMode,
  MagnetSourceKey,
  MagnetSourceSettings,
  MagnetSourceRunState,
  MagnetSearchConfigUpdate,
  MagnetSourceSearchState,
} from './domain/types';
export {
  appendMagnetResults,
  extractMagnetHash,
  getResultSources,
} from './application/resultMerge';
export {
  buildMagnetPaginationState,
  MAGNET_PAGINATION_PAGE_SIZE,
  MAGNET_PAGINATION_THRESHOLD,
  type MagnetPaginationState,
} from './application/pagination';
export {
  buildMagnetSourceTagView,
  countUniqueResultsBySource,
  getMagnetSourceLabel,
  type MagnetSourceTagView,
} from './application/sourceTagState';
export {
  MAGNET_SOURCE_BACKOFF_MS,
  clearMagnetSourceBackoff,
  describeMagnetSourceBackoff,
  getMagnetSourceBackoff,
  recordMagnetSourceFailure,
  recordMagnetSourceSuccess,
  shouldSkipMagnetSource,
  type MagnetSourceBackoffEntry,
  type MagnetSourceBackoffState,
} from './application/sourceBackoff';
export {
  deduplicateMagnetResults,
  detectMagnetQuality,
  detectMagnetSubtitle,
  extractHashFromMagnet,
  getVideoIdMatchCandidates,
  isCrackedVersion,
  isLtxEnhanced,
  isValidMagnetResultName,
  normalizeMagnetDate,
  parseRelativeMagnetDate,
  parseSizeToBytes,
  sortMagnetResults,
} from './application/resultMetadata';
export {
  calculateMagnetQualityScore,
  type MagnetQualityLevel,
  type MagnetQualityScore,
} from './application/qualityScore';
export {
  normalizeMagnetSortMode,
  sortMagnetResultsByMode,
} from './application/resultSort';
export {
  buildJavbusAjaxUrl,
  extractJavbusAjaxParams,
  getJavbusResponseDiagnostics,
  parseJavbusFallbackMagnets,
  parseJavbusMagnetRows,
  type JavbusAjaxParams,
  type JavbusResponseDiagnostics,
} from './adapters/javbus/source';
export {
  U9A9_BASE_URL,
  U9A9_REFERER,
  buildU9a9SearchUrl,
  getU9a9RequestHeaders,
  isU9a9ResponseUsable,
  parseU9a9MagnetRows,
} from './adapters/u9a9/source';
export {
  SOKITTY_BASE_URL,
  SOKITTY_REFERER,
  buildSokittySearchUrl,
  extractSokittyHash,
  getSokittyRequestHeaders,
  isSokittyResponseUsable,
  parseSokittyMagnetRows,
} from './adapters/sokitty/source';
export {
  BTSEARCH_BASE_URL,
  BTSEARCH_SIGN_KEY,
  buildBtsearchApiRequest,
  buildBtsearchSearchPageUrl,
  createBtsearchNonce,
  createBtsearchSearchParams,
  formatBtsearchSize,
  parseBtsearchResponse,
  signBtsearch,
  type BtsearchApiRequest,
  type BtsearchSearchParams,
} from './adapters/btsearch/source';
export {
  DEFAULT_MAGNET_SOURCES,
  mergeMagnetSourceSettings,
} from './domain/sourceDefaults';
export {
  MagnetSearchManager,
  magnetSearchManager,
} from './ui/magnetSearchManager';
export {
  COMMENT_QUICK_SEARCH_MAX_LENGTH,
  COMMENT_QUICK_SEARCH_MIN_LENGTH,
  COMMENT_QUICK_SEARCH_SCOPE_SELECTOR,
  COMMENT_QUICK_SEARCH_SCOPE_SELECTORS,
  buildCommentQuickSearchUrl,
  computeCommentQuickSearchPosition,
  decideCommentQuickSearch,
  isCommentQuickSearchActive,
  isCommentQuickSearchLengthAllowed,
  normalizeCommentQuickSearchQuery,
  type CommentQuickSearchActivationInput,
  type CommentQuickSearchDecision,
  type CommentQuickSearchRejectReason,
} from './application/commentQuickSearch';
export {
  MAGNET_COMMENT_QUICK_SEARCH_FLOAT_ID,
  MAGNET_COMMENT_QUICK_SEARCH_STYLE_ID,
  MagnetCommentQuickSearchManager,
  magnetCommentQuickSearchManager,
} from './ui/magnetCommentQuickSearch';
