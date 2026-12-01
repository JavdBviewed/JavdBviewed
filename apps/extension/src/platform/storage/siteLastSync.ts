/**
 * @file siteLastSync.ts
 * @description 各站点最近一次同步完成的时刻：一个存储键里放一张「站点名 → 毫秒」的表
 * @module platform/storage
 *
 * 为什么只需要这一个键：界面要回答的只是"这一站最近一次真正跑完是什么时候"，
 * 跑完这件事在同步流程的结束回调里已经知道了，当场记一下就够，
 * 不需要批次表、不需要历史列表，也不需要新的存储键体系。
 *
 * 这个键属于本机运行态：换设备或恢复备份后，这一台机器并没有替这些站点跑过同步，
 * 所以它不备份、不进云端（登记见 shared/dataAssets/assetRegistry.ts 的 storage.siteLastSyncAt）。
 * 没记过的站点一律缺席，界面显示"从未同步"，不拿估算值顶。
 */
import { STORAGE_KEYS } from '../../utils/config';
import { getValue, setValue } from '../../utils/storage';

/** 站点名 → 最近一次同步完成的 Unix 毫秒。 */
export type SiteLastSyncMap = Record<string, number>;

/** 读取用的宽松归一：存储内容不可信，坏值当缺席，不猜也不报错。 */
export function normalizeSiteLastSync(raw: unknown): SiteLastSyncMap {
  if (!raw || typeof raw !== 'object') return {};
  const out: SiteLastSyncMap = {};
  for (const [siteId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!siteId) continue;
    const ts = Number(value);
    if (Number.isFinite(ts) && ts > 0) out[siteId] = ts;
  }
  return out;
}

/** 读出全部站点的最近同步时刻；读失败按"没记过"处理。 */
export async function readSiteLastSync(): Promise<SiteLastSyncMap> {
  try {
    return normalizeSiteLastSync(await getValue<unknown>(STORAGE_KEYS.SITE_LAST_SYNC, {}));
  } catch {
    return {};
  }
}

/**
 * 记一次同步完成。只在同步流程真正结束的那一刻调用（见 dashboard/dataSync/ui.ts 与
 * dashboard/tabs/sync.ts 的写入点），界面渲染不会写这里。
 */
export async function recordSiteSyncCompleted(siteId: string, now: number = Date.now()): Promise<void> {
  if (!siteId || !Number.isFinite(now) || now <= 0) return;
  try {
    const current = await readSiteLastSync();
    current[siteId] = now;
    await setValue(STORAGE_KEYS.SITE_LAST_SYNC, current);
  } catch {
    // 记时刻失败不影响同步本身：下一次跑完会再记一次
  }
}
