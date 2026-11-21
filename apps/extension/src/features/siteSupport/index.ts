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
export type { SiteAdapter, SiteContext, SiteEntityRef, SiteId, SitePage, SiteRegistration, SiteRoute, PageSnapshot, PageBindings, PageField, MovieSnapshot, MovieBinding } from './domain/types';
