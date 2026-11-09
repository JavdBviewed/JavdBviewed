/** @file index.ts @description 跨页面复用的媒体状态判定 @module features/media */
export { buildMediaStateHitMap, getMediaStateRecordKey, normalizeMediaStateOverrides } from './mediaStateModel';
export type { MediaStateHit, BuildMediaStateHitMapInput } from './mediaStateModel';
