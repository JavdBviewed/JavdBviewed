/**
 * @file actorAutoSyncRetired.test.ts
 * @description 演员「自动同步」开关撤除锁：空转开关不许被写回设置页、类型、默认值或遥测台账
 * @module tests/regression
 *
 * 立约原因（2026-12-08）：`actorSync.autoSync` / `actorSync.syncInterval` 这枚开关在设置页与遗留面板里
 * 写着「定期自动同步演员数据，避免手动操作」，但全仓没有任何调度消费者——没有闹钟、没有定时器、
 * 没有 `sync-requested` 派发，勾上保存后演员闹钟 0 个、请求 0 次、actors 表 0 行变化。
 * 同族的 `actorSync.batchSize`、`actorSync.urls.actorDetail`、`actorSync.forceUpdate` 同样是
 * 「看着能调、执行侧不读」。界面承诺了机器没做的事，比缺一个功能更坏。
 *
 * 本文件锁四件事，逐条写清拦得住什么：
 * 1. 四个控件出口（React 页、React 模型、遗留面板类、遗留 HTML 模板）都不许再出现
 *    `actorAutoSync` / `actorSyncInterval` / `actorSyncBatchSize` / `actorSyncDetailUrl`
 *    （拦：任一处把开关加回去——界面重新承诺一件不存在的事）；
 * 2. `ActorSyncConfig` 与 `DEFAULT_ACTOR_SYNC_CONFIG` 不再携带 autoSync / syncInterval / batchSize /
 *    actorDetail / forceUpdate（拦：只在界面删、类型和默认值里又留着，下一个人照着类型把界面写回来）；
 * 3. 遥测台账与负载类型都不含 `actorAutoSyncEnabled`（拦：Cloud 侧「开了演员自动同步的用户数」
 *    继续统计一个不做事的复选框）；
 * 4. 执行侧真在读的演员字段（enabled / collectionActors / requestInterval / maxRetries）仍在
 *    （拦：清理过头，把能用的接线一起拔掉）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_ACTOR_SYNC_CONFIG } from '../../apps/extension/src/utils/config';
import {
  buildTelemetryFeatures,
  TELEMETRY_FEATURE_CATALOG,
} from '../../apps/extension/src/features/telemetry/domain/featureCatalog';

const root = process.cwd();

function readSource(relativePath: string): string {
  return fs.readFileSync(path.resolve(root, relativePath), 'utf8');
}

/** 设置页的四个出口：React 页 / React 模型 / 遗留面板类 / 遗留 HTML 模板。 */
const SETTINGS_SURFACES = [
  'apps/extension/src/apps/dashboard/pages/settings/sync/syncSettingsModel.ts',
  'apps/extension/src/apps/dashboard/pages/settings/sync/syncSettingsStore.ts',
  'apps/extension/src/apps/dashboard/pages/dataSync/syncSettingsPanel.ts',
  'apps/extension/src/apps/dashboard/pages/dataSync/siteSyncView.ts',
  'apps/extension/src/dashboard/tabs/sync.ts',
];

const RETIRED_CONTROL_IDS = [
  'actorAutoSync',
  'actorSyncInterval',
  'actorSyncBatchSize',
  'actorSyncDetailUrl',
];

describe('演员自动同步开关撤除锁', () => {
  it('keeps the retired control ids out of every settings surface', () => {
    for (const surface of SETTINGS_SURFACES) {
      const source = readSource(surface);
      for (const id of RETIRED_CONTROL_IDS) {
        expect(source, `${surface} 又画出了 ${id}`).not.toContain(id);
      }
    }
  });

  it('drops the retired fields from the actor sync type and defaults', () => {
    const typesSource = readSource('apps/extension/src/types/index.ts');
    const interfaceStart = typesSource.indexOf('export interface ActorSyncConfig {');
    expect(interfaceStart).toBeGreaterThan(-1);
    const interfaceBlock = typesSource.slice(interfaceStart, typesSource.indexOf('\n}', interfaceStart));
    for (const field of ['autoSync', 'syncInterval', 'batchSize', 'actorDetail', 'forceUpdate']) {
      expect(interfaceBlock, `ActorSyncConfig 又带上了 ${field}`).not.toContain(field);
    }

    expect(Object.keys(DEFAULT_ACTOR_SYNC_CONFIG).sort()).toEqual([
      'enabled',
      'maxRetries',
      'requestInterval',
      'urls',
    ]);
    expect(Object.keys(DEFAULT_ACTOR_SYNC_CONFIG.urls || {})).toEqual(['collectionActors']);
  });

  it('stops reporting actor auto-sync as a feature flag', () => {
    expect(TELEMETRY_FEATURE_CATALOG.map((feature) => feature.key)).not.toContain(
      'actorAutoSyncEnabled',
    );

    const features = buildTelemetryFeatures({
      actorSync: { enabled: true, autoSync: true },
    });
    expect(Object.keys(features)).not.toContain('actorAutoSyncEnabled');

    const telemetryTypes = readSource('apps/extension/src/features/telemetry/domain/types.ts');
    expect(telemetryTypes).not.toContain('actorAutoSyncEnabled');
  });

  it('keeps the actor sync fields that the executor actually reads and drops the retired pre-switch gate', () => {
    const service = readSource('apps/extension/src/features/actors/actorSync.ts');
    expect(service, '演员同步不再需要 actorSync.enabled 预开关').not.toContain('config.enabled');
    expect(service).not.toContain('演员同步功能未启用');
    expect(service).toContain('config.urls?.collectionActors');
    expect(service).toContain('config.requestInterval');
    expect(service).toContain('config.maxRetries');
  });
});
