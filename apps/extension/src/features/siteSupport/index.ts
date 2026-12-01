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
} from './domain/dataKinds';
export type { SiteAdapter, SiteContext, SiteDataKind, SiteEntityRef, SiteId, SitePage, SiteRegistration, SiteRoute, PageSnapshot, PageBindings, PageField, MovieSnapshot, MovieBinding } from './domain/types';
