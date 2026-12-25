/**
 * @file embyIndexImageRehydrate.ts
 * @description settings 到达或 Emby 凭据轮换后，刷新本机资料库索引的已认证图片地址
 * @module features/cloudSync
 *
 * 独立成模块供 extensionEntityStore 与 enqueueLocalChange 静态引用：
 * MV3 Service Worker 禁止运行时 import()；设置变更入队路径原先为规避循环依赖用动态
 * import 取本函数，导致后台保存设置时入队任务直接抛错（重试耗尽后才靠下一轮同步兜底）。
 */
import { STORAGE_KEYS } from '../../utils/config';
import { getSettings, getValue, setValue } from '../../utils/storage';
import { hydrateLocalIndexImages } from '../embyLibrary/domain/localIndexImages';
import { markCloudStorageWrite } from './storageChangeGate';

/** Refresh locally authenticated images after settings arrive or credentials rotate. */
export async function rehydrateLocalEmbyIndexImages(): Promise<void> {
  const settings = await getSettings();
  const value = await getValue<unknown>(STORAGE_KEYS.EMBY_LIBRARY_STATE, undefined);
  if (!value || typeof value !== 'object') return;
  const hydrated = hydrateLocalIndexImages(value, settings);
  if (JSON.stringify(hydrated) === JSON.stringify(value)) return;
  markCloudStorageWrite(STORAGE_KEYS.EMBY_LIBRARY_STATE, hydrated);
  await setValue(STORAGE_KEYS.EMBY_LIBRARY_STATE, hydrated);
}
