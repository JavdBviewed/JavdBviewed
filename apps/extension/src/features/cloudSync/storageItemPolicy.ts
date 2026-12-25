/**
 * @file storageItemPolicy.ts
 * @description Cloud 同步 Chrome Storage 兜底项过滤规则
 * @module features/cloudSync
 */
import { STORAGE_KEYS } from '../../utils/config';
import type { SyncEntity } from '@javdb/sync-protocol';
import type { IndexReportKind } from '@javdb/sync-client';
import { getIndexReportKinds } from './indexReportOutbox';
import { getCloudStorageAssetPolicy, resolveChromeStorageAssetPolicy } from '../../shared/dataAssets/assetRegistry';

export const STORAGE_ITEM_TYPE = 'storage_item';

export function shouldSyncStorageItemKey(key: string): boolean {
  if (!key || key.trim() === STORAGE_KEYS.LOCAL_MEDIA_LIBRARY_STATE) return false;
  const cloud = getCloudStorageAssetPolicy(key)?.cloud;
  if (cloud?.full !== true) return false;
  // 专用实体通道（如 imageSearchHistory → image_search_record 按条 LWW）不能再被
  // storage_item 整包收一遍：否则全量/onChanged 会推整数组，旧包可以回滚新记录、复活删除。
  return !cloud.entityType || cloud.entityType === STORAGE_ITEM_TYPE;
}

/** 入站允许只读聚合；出站仍使用shouldSyncStorageItemKey。 */
export function shouldReceiveStorageItemKey(key: string): boolean {
  return key === STORAGE_KEYS.LOCAL_MEDIA_LIBRARY_STATE || shouldSyncStorageItemKey(key);
}

const DEVICE_PRIVACY_KEYS = new Set<string>([
  STORAGE_KEYS.PRIVACY_STATE, STORAGE_KEYS.PRIVACY_SESSION, 'privacy_encryption_key',
  // 控制面板图片显示开关：设备本地语义，永久排除出同步实体（未注册 assetRegistry 已默认不同步，此为双保险）
  STORAGE_KEYS.DASHBOARD_IMAGE_DISPLAY,
]);

/** 阻挡历史pending与入站别名，防止id和payload.key互相绕过。 */
export function isDevicePrivacyEntity(entity: SyncEntity): boolean {
  if (entity.type !== STORAGE_ITEM_TYPE) return false;
  const payload = entity.payload;
  const key = payload && typeof payload === 'object' && 'key' in payload ? payload.key : undefined;
  return [entity.id, key].some(value => typeof value === 'string' && DEVICE_PRIVACY_KEYS.has(value.trim()));
}

function isLocalMediaAggregate(entity: SyncEntity): boolean {
  if (entity.type !== STORAGE_ITEM_TYPE) return false;
  const payload = entity.payload;
  const key = payload && typeof payload === 'object' && 'key' in payload ? payload.key : undefined;
  return [entity.id, key].some((value) => typeof value === 'string'
    && value.trim() === STORAGE_KEYS.LOCAL_MEDIA_LIBRARY_STATE);
}

const INDEX_AGGREGATES: Readonly<Record<string, IndexReportKind>> = {
  emby_library_state: 'emby',
  drive115_library_state: 'drive115',
};

/** Also filters pre-existing base/delta entries, including aggregate tombstones. */
export async function filterOutgoingSyncEntities(entities: SyncEntity[]): Promise<SyncEntity[]> {
  const outgoing = entities.filter((entity) => {
    if (isLocalMediaAggregate(entity) || isDevicePrivacyEntity(entity)) return false;
    if (entity.type !== STORAGE_ITEM_TYPE) return true;
    const payload = entity.payload && typeof entity.payload === 'object' ? entity.payload as Record<string, unknown> : {};
    const key = typeof payload.key === 'string' && payload.key.trim() ? payload.key.trim() : entity.id;
    // 只剔除「已登记走专用实体通道」的整包副本（如 imageSearchHistory → image_search_record）；
    // 未登记的历史 legacy 键维持原 enqueue 兼容行为，由隐私过滤等既有规则单独处理。
    const entityType = resolveChromeStorageAssetPolicy(key)?.cloud.entityType;
    return !entityType || entityType === STORAGE_ITEM_TYPE;
  });
  if (!outgoing.some((e) => e.type === STORAGE_ITEM_TYPE && Object.prototype.hasOwnProperty.call(INDEX_AGGREGATES, e.id))) return outgoing;
  const kinds = await getIndexReportKinds();
  return outgoing.filter((entity) => entity.type !== STORAGE_ITEM_TYPE
    || !Object.prototype.hasOwnProperty.call(INDEX_AGGREGATES, entity.id)
    || !kinds.includes(INDEX_AGGREGATES[entity.id]));
}
