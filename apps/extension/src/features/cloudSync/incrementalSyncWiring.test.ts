/**
 * @file incrementalSyncWiring.test.ts
 * @description 11-17 incremental-sync 链路接线回归（跨文件接线，源码扫描式）：
 * - 闹钟路由必须挂 drain 补发；backgroundCloudSync 必须 re-export 防抖模块符号
 * - user_profile 写入点必须显式入队（该存储键不在白名单，实体同步是唯一上行通道）
 * - 手动兜底链路：facade 透传 CloudSyncNowOptions，runCloudSyncNow 消费 forceFullSnapshot
 * @module features/cloudSync
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const read = (...parts: string[]) => readFileSync(join(here, ...parts), 'utf8');

describe('增量同步链路接线（11-17）', () => {
  it('alarmRouter 路由 cloud-pending-drain 到补发处理器', () => {
    const source = read('../../apps/background/alarmRouter.ts');
    expect(source).toContain('CLOUD_PENDING_DRAIN_ALARM');
    expect(source).toContain('handleCloudPendingDrainAlarm(name)');
  });

  it('backgroundCloudSync re-export 防抖模块符号（调用点导入路径不变）', () => {
    const source = read('./backgroundCloudSync.ts');
    expect(source).toContain("export {\n  CLOUD_PENDING_DRAIN_ALARM,\n  handleCloudPendingDrainAlarm,\n  runCloudSyncExclusive,\n  scheduleCloudSyncAfterLocalChange,\n} from './localChangeDebounce';");
  });

  it('user_profile 写入点显式入队 user_profile 实体', () => {
    const source = read('../../apps/background/userProfileMessageHandler.ts');
    expect(source).toContain('enqueueUserProfileChange(profile)');
    expect(source).toContain('scheduleEnqueue');
  });

  it('scheduleEnqueue 统一触发防抖上行（死角 #1 中心接线）', () => {
    const source = read('./enqueueLocalChange.ts');
    expect(source).toContain("import('./localChangeDebounce')");
    expect(source).toContain('scheduleCloudSyncAfterLocalChange()');
  });

  it('settings 入队路径静态引用 Emby 索引刷新：MV3 SW 里运行时 import(extensionEntityStore) 会直接抛错', () => {
    const source = read('./enqueueLocalChange.ts');
    expect(source).not.toContain("import('./extensionEntityStore')");
    expect(source).toContain("import { rehydrateLocalEmbyIndexImages } from './embyIndexImageRehydrate';");
    expect(read('./embyIndexImageRehydrate.ts')).toContain('export async function rehydrateLocalEmbyIndexImages');
  });

  it('手动全量兜底参数贯通 runCloudSyncNow → preparePushQueueStats → ensureInitialPending', () => {
    expect(read('./runCloudSyncNow.ts')).toContain('forceFullSnapshot');
    expect(read('./extensionEntityStore.ts')).toContain('forceFullSeed');
    expect(read('./chromePendingStore.ts')).toContain('opts.force');
  });
});
