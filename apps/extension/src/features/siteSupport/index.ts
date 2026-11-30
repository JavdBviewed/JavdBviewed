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
export { unsupportedPage } from './domain/types';
export { applyPanelLightTheme } from './lightPanelTheme';
export {
  adapterDataKinds,
  createDataKindLookup,
  hasDataKind,
  isStreamerSource,
  siteDataKinds,
  NO_DATA_KINDS,
  STREAMER_SITE_DATA_KINDS,
  STREAMER_SITE_IDS,
  VIDEO_SITE_DATA_KINDS,
} from './domain/dataKinds';
export type { SiteAdapter, SiteContext, SiteDataKind, SiteEntityRef, SiteId, SitePage, SiteRegistration, SiteRoute, PageSnapshot, PageBindings, PageField, MovieSnapshot, MovieBinding } from './domain/types';
