/**
 * @file bootstrap.ts
 * @description bootstrap
 * @module apps/background
 */
// 背景入口：装配与注册各模块

// 必须在最前：Service Worker 缺少 window/document，先安装惰性垫片，
// 避免 Vite 动态 import 的 preload 辅助函数在后台抛出 ReferenceError。
import './swGlobalsGuard';

if (typeof self === 'undefined' || !(self as any).registration) {
  console.warn('[Background] Service Worker context not ready, waiting...');
}

import { installDrive115V2Proxy } from '../../features/drive115/v2/backgroundProxy';
import { installOpenListProxy } from '../../features/openlist/backgroundProxy';
import { ensureMigrationsStart } from '../../platform/storage/migrations';
import { registerMiscRouter } from './miscMessageRouter';
import { ensureDrive115GateCloudPort } from '../../features/drive115/gate/cloudGateSync';
import { registerWebDAVRouter } from '../../features/webdavSync/background/controller';
import { globalTaskCenter } from '../../background/globalTaskCenter';
import { registerNetProxyRouter } from '../../platform/network/backgroundFetchRouter';
import { installConsoleProxyWithSettings } from '../../platform/logging/backgroundConsole';
import { registerDbLogSink } from './dbLogMessageHandlers';
import { ensureWebDAVClientIdentity } from '../../features/webdavSync';
import {
  handleTelemetryRuntimeMessage,
  initializeTelemetryReporter,
} from '../../features/telemetry';
import { STORAGE_KEYS } from '../../utils/config';
import { getSettings, getValue, saveSettings } from '../../utils/storage';
import { initializeBackgroundAlarmWiring } from './alarmRouter';
import { registerDbMessageRouter } from './dbMessageRouter';
import { registerSiteMovieMessageRouter } from './siteMovieMessageRouter';
import { registerSourceSubscriptionMessageRouter } from './sourceSubscriptionMessageRouter';
import { registerSourceMovieMessageRouter } from './sourceMovieMessageRouter';
import { registerSiteDataMessageRouter } from './siteDataMessageRouter';
import { setupSiteDataSyncAlarm, warmSiteDataRuntime } from '../../features/siteData/siteDataRuntime';
import {
  registerDynamicContentScripts,
  registerEmbyDynamicContentScriptsOnStartup,
} from './dynamicContentScripts';
import { registerScoutDomainsOnStartup } from './scoutDomainRegister';
import { syncDrive115DailyAlarmFromSettings } from './drive115UserRefresh';
import { installCoversRefererDNR, installJdApiOriginDNR } from './dnrRules';
import { installAdBlockDnr } from './adDomainDnr';
import { registerInlinePlayerDnrRouter } from '../../features/inlinePlayer/background/inlinePlayerDnr';
import { registerBackgroundErrorHandlers } from './errorHandlers';
import { registerReleaseAnnouncementEvents } from './releaseAnnouncementEvents';
import { initializeRouteAutoUpdate } from './routeAutoUpdate';
import { initializeTelemetryAfterClientIdentity } from './telemetryStartup';
import { registerDevReloadChannel } from '../../features/devReload/background/devReloadHandler';
import { readDevReloadBuildConfig } from '../../shared/utils/devReloadBuildConfig';
import {
  parseBackgroundBootstrapSkipProfile,
  shouldRunBackgroundBootstrapStep,
} from './bootstrapProfile';

const skippedBootstrapSteps = parseBackgroundBootstrapSkipProfile(
  import.meta.env.VITE_JAVDB_PERF_BOOTSTRAP_SKIP,
);
const shouldRunBootstrapStep = (step: Parameters<typeof shouldRunBackgroundBootstrapStep>[1]) => (
  shouldRunBackgroundBootstrapStep(skippedBootstrapSteps, step)
);

if (skippedBootstrapSteps.length > 0) {
  console.info('[Background] Diagnostic bootstrap profile enabled', {
    skippedSteps: skippedBootstrapSteps,
  });
}

// 必须在 console 代理之前注册：SW 自身的 runtime.sendMessage 不会投递回自己，
// 没有这个 sink，SW 内 consoleProxy 与直接 enqueuePersistentLog 的条目整条静默丢失。
registerDbLogSink();
installConsoleProxyWithSettings();
if (shouldRunBootstrapStep('drive115-proxy')) installDrive115V2Proxy();
if (shouldRunBootstrapStep('openlist-proxy')) installOpenListProxy();
if (shouldRunBootstrapStep('migrations')) ensureMigrationsStart();
if (shouldRunBootstrapStep('release-announcement')) registerReleaseAnnouncementEvents();
if (shouldRunBootstrapStep('telemetry')) {
  initializeTelemetryAfterClientIdentity({
    ensureClientIdentity: () => ensureWebDAVClientIdentity({
      getSettings,
      saveSettings,
      // 竞态安全：身份补写基于原始存储值，避免启动期全默认值覆盖并发写入（如测试 seed）
      readRawSettings: () => getValue<any>(STORAGE_KEYS.SETTINGS, undefined),
    }),
    initializeTelemetry: initializeTelemetryReporter,
    logWarning: (message, context) => console.warn(message, context),
  }).catch(() => {});
}

if (shouldRunBootstrapStep('task-center-restore')) {
  globalTaskCenter.restoreFromStorage().catch(console.warn);
}

chrome.tabs.onRemoved.addListener((tabId) => {
  try {
    console.log('[Background] Tab removed, canceling tasks', { tabId });
    globalTaskCenter.cancelTasksByTabId(tabId, 'page-closed-by-user');
  } catch (err) {
    console.warn('[Background] cancelTasksByTabId failed:', err);
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (handleTelemetryRuntimeMessage(message, sendResponse)) {
    return true;
  }
  if (typeof message?.type === 'string' && message.type.startsWith('task-center:')) {
    globalTaskCenter.handleMessage(message, sender, sendResponse);
    return globalTaskCenter.isAsyncMessage(message.type) || undefined;
  }
  if (message?.type === 'CANCEL_STALE_LEASE') {
    try {
      const { taskId, reason } = message.payload || {};
      if (taskId) {
        globalTaskCenter.cancelTask(taskId, reason || 'hidden-timeout');
        sendResponse({ ok: true });
      } else {
        sendResponse({ ok: false, error: 'missing-task-id' });
      }
    } catch (err) {
      sendResponse({ ok: false, error: String(err) });
    }
    return false;
  }
  return false;
});

if (shouldRunBootstrapStep('dynamic-content-scripts')) registerDynamicContentScripts();
if (shouldRunBootstrapStep('scout-domains')) registerScoutDomainsOnStartup().catch(() => {});
if (shouldRunBootstrapStep('emby-content-scripts')) registerEmbyDynamicContentScriptsOnStartup();
if (shouldRunBootstrapStep('route-auto-update')) initializeRouteAutoUpdate();

if (shouldRunBootstrapStep('webdav-router')) registerWebDAVRouter();
if (shouldRunBootstrapStep('db-router')) { registerDbMessageRouter(); registerSiteMovieMessageRouter(); registerSourceMovieMessageRouter(); registerSourceSubscriptionMessageRouter(); }
if (shouldRunBootstrapStep('site-data-router')) registerSiteDataMessageRouter();
if (shouldRunBootstrapStep('site-data-sync')) {
  setupSiteDataSyncAlarm();
  // 闹钟首轮是 delayInMinutes:1，且 SW 空闲后可能要到下一次 15 分钟触发；
  // 这里在已有登录态时立刻跑一轮，把「启动即点标记被丢弃」的窗口缩到几秒。
  void warmSiteDataRuntime('sw-start').catch(() => {});
}
if (shouldRunBootstrapStep('misc-router')) registerMiscRouter();
// 115 账号级请求闸门：按当前 Cloud 连接注入闸门端口（未登录/未连接则保持纯本地闸门）
void ensureDrive115GateCloudPort();
if (shouldRunBootstrapStep('net-proxy-router')) registerNetProxyRouter();
// 页内播放防盗链：按解析出的 m3u8 域名动态安装 Referer/CORS 规则（规则段 22000+）
if (shouldRunBootstrapStep('net-proxy-router')) registerInlinePlayerDnrRouter();

if (shouldRunBootstrapStep('covers-referer-dnr')) installCoversRefererDNR();
if (shouldRunBootstrapStep('jd-api-origin-dnr')) installJdApiOriginDNR();
if (shouldRunBootstrapStep('ad-domain-dnr')) installAdBlockDnr();
if (shouldRunBootstrapStep('drive115-alarm')) syncDrive115DailyAlarmFromSettings().catch(() => {});
if (shouldRunBootstrapStep('alarm-wiring')) initializeBackgroundAlarmWiring();
if (shouldRunBootstrapStep('error-handlers')) registerBackgroundErrorHandlers();

// 开发期远程重载通道：只在带 VITE_JAVDB_DEV_RELOAD=1 的构建里注册监听器。
// 判断写成「把 import.meta.env 的单个键直接和字面量比」而不是把整个 env 对象交给解析函数：
// 前者能在打包时折成 false，整段（连同 handler 模块）被摇掉，正式产物里连死代码都不留；
// 后者会把 env 对象原样留到运行时，等于把这条通道的代码和默认 token 一起发出去。
const devReloadFlag = import.meta.env.VITE_JAVDB_DEV_RELOAD;
if (shouldRunBootstrapStep('dev-reload') && devReloadFlag === '1') {
  const devReloadConfig = readDevReloadBuildConfig({
    VITE_JAVDB_DEV_RELOAD: devReloadFlag,
    VITE_JAVDB_DEV_RELOAD_TOKEN: import.meta.env.VITE_JAVDB_DEV_RELOAD_TOKEN,
  });
  registerDevReloadChannel({ token: devReloadConfig.token });
  console.info('[DevReload] 远程重载通道已开启', {
    usingDefaultToken: devReloadConfig.usingDefaultToken,
  });
}

try {
  console.info('[Background] Service Worker ready', { ts: new Date().toISOString() });
} catch {}
