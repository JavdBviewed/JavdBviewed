/**
 * @file index.ts
 * @description 站点内容适配公共入口
 * @module features/siteSupport
 */
/** 仅提供页面适配；认证及持久化仍由各自模块负责。 */
export { createSitePageSession } from './application/pageSession';
export { createSiteRegistry } from './application/siteRegistry';
export { javdbAdapter, classifyJavdbRoute, collectJavdbListRecordIds } from './adapters/javdb';
export { missavAdapter, classifyMissavRoute } from './adapters/missav';
export { javbusAdapter, classifyJavbusRoute } from './adapters/javbus';
export { avmooAdapter, classifyAvmooRoute } from './adapters/avmoo';
export { javlibraryAdapter, classifyJavlibraryRoute } from './adapters/javlibrary';
// 123av 轻量内容站点：不进名册/线路表，仅内容装配面使用（origins 与站点字面量由适配器自带）。
export { av123Adapter, classify123avRoute, AV123_SITE_ID, AV123_BUILTIN_ORIGINS } from './adapters/av123';
export {
  STRIPCHAT_SITE_ID,
  STRIPCHAT_CANONICAL_ORIGIN,
  STRIPCHAT_FOLLOWS_PATH,
  STRIPCHAT_FOLLOWS_URL,
  isStripchatHost,
  isStripchatPageUrl,
  isStripchatFollowsPageUrl,
} from './adapters/stripchat';
export { collectStripchatFollows, probeStripchatFollowsPage, STRIPCHAT_FOLLOWS_SCHEMA_VERSION } from './adapters/stripchatFollows';
export type { StripchatFollowCollection, StripchatFollowEntry, StripchatCollectOptions, StripchatFollowsProbe } from './adapters/stripchatFollows';
export { unsupportedPage } from './domain/types';
export { applyPanelLightTheme } from './lightPanelTheme';
export {
  adapterDataKinds,
  createDataKindLookup,
  hasDataKind,
  siteDataKinds,
  siteHasDataKind,
  NO_DATA_KINDS,
  REGISTERED_SITE_IDS,
  SITE_DATA_KINDS,
  VIDEO_SITE_IDS,
} from './domain/dataKinds';
// 站点名册的主机名归站口径：谁需要「这个域名算哪一站」都走这里，不各自抄域名
export {
  listRosterSiteIds,
  hostMatchesSite,
  resolveSiteIdByHost,
  resolveSiteIdByUrl,
} from './domain/siteHosts';
export type { SiteHostRoutes } from './domain/siteHosts';
export type { SiteAdapter, SiteContext, SiteDataKind, SiteEntityRef, SiteId, SitePage, SiteRegistration, SiteRoute, PageSnapshot, PageBindings, PageField, MovieSnapshot, MovieBinding } from './domain/types';
