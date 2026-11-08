/**
 * @file index.ts
 * @description 媒体服务器匹配能力的无 DOM 公共入口
 * @module features/embyEnhancement
 */
export { getEffectiveEmbyMatchUrls, matchesEmbyUrlPattern, normalizeEmbyServerMatchUrl } from './domain/matchUrls';
export type { EmbyMatchUrlConfig } from './domain/matchUrls';
