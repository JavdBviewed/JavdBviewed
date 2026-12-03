/**
 * @file siteDisplayName.ts
 * @description 兼容转出口：站点显示名的唯一定义点已升格到 `shared/siteIdentity.ts`（本轮把
 *              显示名、图标、站点 origin 三类站点身份收成一处）。本文件只转出，不再定义任何
 *              口径——想改显示名请改 `siteIdentity.ts`，不要在这里加第二份表。
 * @module shared/records
 */
export { hasSiteDisplayName, siteDisplayName } from '../siteIdentity';
