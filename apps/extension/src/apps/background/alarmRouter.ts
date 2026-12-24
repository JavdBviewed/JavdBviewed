/**
 * @file alarmRouter.ts
 * @description alarmRouter
 * @module apps/background
 */
import { handleAlarmAsync, compensateOnStartup, INSIGHTS_ALARM, registerMonthlyAlarm } from './scheduler';
import { handleSiteDataSyncAlarm, SITE_DATA_SYNC_ALARM } from '../../features/siteData/siteDataRuntime';
import { runLocalBackupBackfill } from '../../features/siteData/localBackupBackfill';
import { runLegacyInheritanceOnce } from '../../features/siteData/legacyInheritance';
import { runSiteMovieEntityBackfill } from '../../features/siteData/siteMovieEntityBackfill';
import { newWorksManager, newWorksScheduler } from '../../features/newWorks';
import { handleTelemetryAlarm, syncTelemetryHeartbeatAlarm, TELEMETRY_HEARTBEAT_ALARM } from '../../features/telemetry';
import { getSettings } from '../../utils/storage';
import { registerDynamicContentScripts } from './dynamicContentScripts';
import { describeLogError, recordLogCenter } from '../../platform/logging/logCenter';
import {
  EMBY_LIBRARY_SYNC_ALARM,
  handleEmbyLibraryAlarm,
  handleEmbyLibraryStateStorageChange,
  syncEmbyLibrarySyncAlarmFromCurrentSettings,
  syncEmbyLibrarySyncAlarmFromSettings,
} from '../../features/embyLibrary/background/scheduler';
import {
  DRIVE115_USER_REFRESH_ALARM,
  handleDrive115Alarm,
  handleDrive115SettingsChange,
} from './drive115UserRefresh';
import {
  DRIVE115_LIBRARY_INDEX_RESUME_ALARM,
  ensureDrive115MediaLibraryResumeAlarm,
  handleDrive115MediaLibraryResumeAlarm,
} from '../../features/drive115/mediaLibrary';
import { viewedPurgeExpired, actorsPurgeExpired } from '../../platform/storage/indexedDb';
import { actorIndexSnapshot } from './actorIndexSnapshot';
import {
  ALARM_DIAGNOSTICS_STORAGE_KEY,
  getAlarmNextScheduledAt,
  readAlarmDiagnostics,
  recordAlarmFire,
  withAlarmDiagnostics,
} from './alarmDiagnostics';
import {
  CLOUD_AUTO_SYNC_ALARM,
  CLOUD_PENDING_DRAIN_ALARM,
  handleCloudAutoSyncAlarm,
  handleCloudPendingDrainAlarm,
  registerCloudSyncMessageHandler,
  registerCloudSyncStorageListener,
  setupCloudAutoSyncAlarm,
} from '../../features/cloudSync/backgroundCloudSync';
import { initJavdbSessionCookieWatcher } from '../../features/cloudSync/javdbSessionVault';
import { initSiteSessionCookieWatcher } from '../../features/cloudSync/siteSessionVault';
import { initJavdbCrosslineCookieBridge } from '../../features/routeManagement/crosslineCookieBridge';
import { initSiteCookieReuseBridge } from '../../features/routeManagement/siteCookieReuse';

// re-export for message handlers / tests
export { ALARM_DIAGNOSTICS_STORAGE_KEY, readAlarmDiagnostics, recordAlarmFire };

const RECYCLE_BIN_CLEANUP_ALARM = 'RECYCLE_BIN_CLEANUP';
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

export function initializeBackgroundAlarmWiring(): void {
  syncInsightsMonthlyAlarmFromSettings();
  syncEmbyLibrarySyncAlarmFromCurrentSettings().catch(() => {});
  void import('../../features/media/mediaScanPersistence').then(({ backfillMediaScan }) => backfillMediaScan()).catch(() => {
    recordLogCenter('WARN', '[MEDIA] 观看历史和资料回补未完成，将在下次扫描时重试');
  });
  ensureDrive115MediaLibraryResumeAlarm().catch(() => {});
  registerNewWorksStartupInitializer();
  registerRecycleBinCleanupAlarm();
  registerBackgroundAlarmRouter();
  registerBackgroundSettingsChangeRouter();
  // Cloud 自动同步：消息 + storage 监听 + 冷启动 ensure alarm
  try {
    registerCloudSyncMessageHandler();
    registerCloudSyncStorageListener();
    setupCloudAutoSyncAlarm().catch(() => {});
    initJavdbSessionCookieWatcher(); // javdb 会话 cookie 变更 watcher（幂等；10-19 线 2）
    initJavdbCrosslineCookieBridge();
    initSiteSessionCookieWatcher(); // site-cookie-sync：javbus/missav 会话 vault watcher（幂等）
    initSiteCookieReuseBridge(); // site-cookie-sync：javbus/missav 镜像站会话复用桥（幂等）
  } catch {}
  // 冷启动也 ensure 新作品 alarm（onStartup 之外）
  newWorksScheduler.initialize().catch((e: any) => {
    recordLogCenter('WARN', '[NEWWORKS] 启动时初始化新作品调度失败', { error: describeLogError(e) });
  });
}

function registerRecycleBinCleanupAlarm(): void {
  try {
    chrome.alarms.create(RECYCLE_BIN_CLEANUP_ALARM, { periodInMinutes: 360 }); // 每6小时
  } catch {}
}

async function handleRecycleBinCleanup(): Promise<void> {
  const purgedVideos = await viewedPurgeExpired(THIRTY_DAYS_MS).catch(() => 0);
  const purgedActors = await actorsPurgeExpired(THIRTY_DAYS_MS).catch(() => 0);
  if (purgedActors > 0) {
    actorIndexSnapshot.invalidate();
  }
  if (purgedVideos > 0 || purgedActors > 0) {
    console.log(`[RecycleBin] 清理过期记录: 番号 ${purgedVideos} 条, 演员 ${purgedActors} 条`);
  }
}

export function syncInsightsMonthlyAlarmFromSettings(): void {
  try {
    (async () => {
      try {
        const settings = await getSettings();
        const ins = settings?.insights || {};
        if (ins.autoMonthlyEnabled) {
          const minute = Number(ins.autoMonthlyMinuteOfDay ?? 10);
          registerMonthlyAlarm({ enabled: true, minuteOfDay: Number.isFinite(minute) ? minute : 10 });
        } else {
          try { chrome.alarms?.clear?.(INSIGHTS_ALARM); } catch {}
        }
      } catch {}
    })();
  } catch {}
}

export function registerNewWorksStartupInitializer(): void {
  try {
    chrome.runtime.onStartup.addListener(async () => {
      try {
        await ensureDrive115MediaLibraryResumeAlarm();
        await newWorksScheduler.initialize();
        try {
          const settings = await getSettings();
          syncEmbyLibrarySyncAlarmFromSettings(settings);
          const ins = settings?.insights || {};
          if (ins.autoCompensateOnStartupEnabled) {
            compensateOnStartup();
          }
        } catch {}
      } catch (e: any) {
        recordLogCenter('WARN', '[NEWWORKS] 初始化新作品调度失败', { error: describeLogError(e) });
      }
    });
  } catch {}
}


export function registerBackgroundAlarmRouter(): void {
  try {
    chrome.alarms.onAlarm.addListener((alarm) => {
      const name = alarm?.name || '';

      // 115 用户刷新：同步返回，但仍记录诊断
      if (name === DRIVE115_USER_REFRESH_ALARM) {
        void withAlarmDiagnostics(name, async () => {
          handleDrive115Alarm(name);
          return true;
        }, () => 'drive115-user-refresh').catch(() => {});
        return;
      }

      if (name === DRIVE115_LIBRARY_INDEX_RESUME_ALARM) {
        void withAlarmDiagnostics(
          name,
          () => handleDrive115MediaLibraryResumeAlarm(name),
          () => 'drive115-library-index-resume',
        ).catch(() => {});
        return;
      }

      // 回收站清理
      if (name === RECYCLE_BIN_CLEANUP_ALARM) {
        void withAlarmDiagnostics(name, () => handleRecycleBinCleanup(), () => 'recycle-bin-cleanup').catch(() => {});
        return;
      }

      // Cloud 自动同步
      if (name === CLOUD_AUTO_SYNC_ALARM) {
        void withAlarmDiagnostics(
          name,
          async () => {
            await handleCloudAutoSyncAlarm(name);
            return true;
          },
          () => 'cloud-auto-sync',
        ).catch(() => {});
        return;
      }

      // site-data 新域同步循环（P7b）：bootstrap/changes 拉取 + outbox flush
      if (name === SITE_DATA_SYNC_ALARM) {
        void withAlarmDiagnostics(
          name,
          async () => {
            await handleSiteDataSyncAlarm();
            // 4b 历史回填：接线前写下的本地记录一次性补入队（幂等/断点续跑；未接线零副作用）。
            void runLocalBackupBackfill().catch(() => {});
            // 3a 旧库存量继承：搭 site-data-sync 低频闹钟顺带跑（不新建闹钟=最小改动；闹钟注册沿用
            // bootstrap 既有 site-data-sync 分支）。fire-and-forget 不 await，避免拖住既有 await；
            // 未登录可跑（纯本地）；done 后零副作用直接返回；kill-switch 见 legacyInheritance。
            void runLegacyInheritanceOnce().catch(() => {});
            // 3b 历史纯站点行回填（site_movie 实体通道）：只捞 legacyRecordId 为空的行，与 3a
            // 继承（只写带 legacyRecordId 行）集合不相交⇒无互相饿死；未登录零副作用、done 后
            // 即返回不占闹钟窗口；批间让出事件循环，靠断点键跨轮续跑。
            void runSiteMovieEntityBackfill().catch(() => {});
            return true;
          },
          () => 'site-data-sync',
        ).catch(() => {});
        return;
      }

      // Cloud pending 补发兜底：SW 休眠丢了 1s 内存定时器时，由持久闹钟补触发
      if (name === CLOUD_PENDING_DRAIN_ALARM) {
        void withAlarmDiagnostics(
          name,
          async () => {
            await handleCloudPendingDrainAlarm(name);
            return true;
          },
          () => 'cloud-pending-drain',
        ).catch(() => {});
        return;
      }

      const keepAlive = setInterval(() => {
        try { chrome.storage.local.get('_keepalive', () => {}); } catch {}
      }, 20000);
      const done = () => clearInterval(keepAlive);
      try {
        const p = (async () => {
          // 新作品周期检查（与 drive115 同层 early-return）
          const handledNewWorks = await newWorksScheduler.handleAlarm(name);
          if (handledNewWorks) {
            const nextScheduledAt = await getAlarmNextScheduledAt(name);
            await recordAlarmFire(name, 'success', {
              summary: 'new-works-check',
              nextScheduledAt,
            });
            return;
          }

          if (await handleTelemetryAlarm(name)) {
            const nextScheduledAt = await getAlarmNextScheduledAt(name);
            await recordAlarmFire(name, 'success', {
              summary: name === TELEMETRY_HEARTBEAT_ALARM ? 'telemetry-heartbeat' : 'telemetry',
              nextScheduledAt,
            });
            return;
          }

          if (await handleEmbyLibraryAlarm(name)) {
            const nextScheduledAt = await getAlarmNextScheduledAt(name);
            await recordAlarmFire(name, 'success', {
              summary: name === EMBY_LIBRARY_SYNC_ALARM ? 'emby-library-sync' : 'emby',
              nextScheduledAt,
            });
            return;
          }

          await withAlarmDiagnostics(name, () => handleAlarmAsync(name), () => 'scheduler-async');
        })();
        p.then(done).catch(async (error) => {
          try {
            await recordAlarmFire(name, 'error', {
              error: error instanceof Error ? error.message : String(error),
            });
          } catch {}
          done();
        });
      } catch { done(); }
    });
  } catch {}
}

export function registerBackgroundSettingsChangeRouter(): void {
  try {
    chrome.storage.onChanged.addListener(async (changes, area) => {
      handleEmbyLibraryStateStorageChange(changes, area);

      if (area === 'local' && changes['settings']) {
        try {
          const settings = await getSettings();
          const ins = settings?.insights || {};
          if (ins.autoMonthlyEnabled) {
            const minute = Number(ins.autoMonthlyMinuteOfDay ?? 10);
            registerMonthlyAlarm({ enabled: true, minuteOfDay: Number.isFinite(minute) ? minute : 10 });
          } else {
            try { chrome.alarms?.clear?.(INSIGHTS_ALARM); } catch {}
          }
          syncTelemetryHeartbeatAlarm(settings);
          syncEmbyLibrarySyncAlarmFromSettings(settings);

          const oldSettings = changes['settings']?.oldValue as any;
          const newSettings = changes['settings']?.newValue as any;
          const oldRoutes = oldSettings?.routes;
          const newRoutes = newSettings?.routes;
          if (JSON.stringify(oldRoutes) !== JSON.stringify(newRoutes)) {
            console.info('[Background] Routes config changed, re-registering dynamic content scripts');
            await registerDynamicContentScripts(true);
          }

          handleDrive115SettingsChange(oldSettings, newSettings);
        } catch {}
      }

      // 新作品配置变更时同步 alarm
      if (area === 'local' && changes['new_works_config']) {
        try {
          // 批 3a：先刷新 manager 内存全局配置再重同步 alarm——
          // NewWorksManager.initialize 幂等（isLoaded）只读一次存储，
          // 存活 SW 的内存配置不会随 storage 变更自动更新（run10 真机实证：
          // 保存类别白/黑名单后单演员检查仍按旧配置执行）。
          // 与 'new-works-scheduler-restart' 消息路径的 reload 为有意冗余（双入口消除
          // 消息/事件竞态，~ms 级开销，幂等）。
          // O1：reload 独立 try/catch——reload 抛错时其后 alarm 重同步仍执行
          //（同一 try 会被整体跳过，配置变更后 alarm 停留在旧状态）。
          await newWorksManager.reloadGlobalConfig();
        } catch (e) {
          recordLogCenter('WARN', '[NEWWORKS] 重新加载新作品全局配置失败', { error: describeLogError(e) });
        }
        try {
          await newWorksScheduler.initialize();
        } catch {}
      }
    });
  } catch {}
}

export async function getBackgroundAlarmDiagnosticsSnapshot(): Promise<{
  diagnostics: Awaited<ReturnType<typeof readAlarmDiagnostics>>;
  storageKey: string;
}> {
  return {
    diagnostics: await readAlarmDiagnostics(),
    storageKey: ALARM_DIAGNOSTICS_STORAGE_KEY,
  };
}
