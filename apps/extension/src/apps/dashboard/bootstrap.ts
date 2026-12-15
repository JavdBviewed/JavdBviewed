/**
 * @file bootstrap.ts
 * @description bootstrap
 * @module apps/dashboard
 */
// @ts-nocheck

import { initializeGlobalState, STATE, cleanupSearchEngines } from '../../dashboard/state';
import { initTabs } from '../../dashboard/tabs/navigation';
import { ensureModalsMounted } from '../../dashboard/modals/init';
// initAdvancedSettingsTab 已迁移到模块化设置系统
// initLogsTab 已迁移到模块化设置系统
// initAISettingsTab 已迁移到模块化设置系统
// initializeNetworkTestTab 已迁移到模块化设置系统
// drive115 功能已迁移到模块化设置系统
// import { logAsync } from './logger';
// import { showMessage } from './ui/toast';
// import { VIDEO_STATUS } from '../utils/config';
// import { showWebDAVRestoreModal } from './webdavRestore';
// import { setValue, getValue } from '../utils/storage';
// import { STORAGE_KEYS } from '../utils/config';
import { initDashboardUserMenu } from '../../dashboard/userMenu';
import { initDashboardLastPageResume } from '../../dashboard/lastPage';
// import { initDataSyncSection } from './dataSync';
import { ensureMounted } from '../../dashboard/loaders/partialsLoader';
import { bindInsightsListeners } from '../../dashboard/listeners/insights';
import { initTopbarIcons } from '../../dashboard/topbar/icons';
import { bindTopbarStarButton } from '../../dashboard/topbar/starButton';
import { bindTopbarImageToggleButton } from '../../dashboard/topbar/imageToggleButton';
import { bindImageDisplayDom, initImageDisplay } from './imageDisplay';
import { initVersionBadge } from '../../dashboard/topbar/versionChecker';
import { updateSyncStatus as updateSyncStatusModule } from '../../dashboard/backup/syncStatus';
import { runQASelfCheck as runQASelfCheckModule } from '../../dashboard/qa/selfCheck';
import { bindUiListeners } from '../../dashboard/listeners/ui';
// 首页图表改为事件触发时动态加载（见下方 loadHomeChartsModule），不再静态进 dashboard 入口闭包
import { STORAGE_KEYS } from '../../utils/config';
import { getSettings } from '../../utils/storage';
// cloudflareVerification 改为消息监听内动态加载（S1-C：~14.5KB 不进 dashboard 入口闭包）
import { mountDashboardReleaseAnnouncement } from './releaseAnnouncementBootstrap';
import { mountDashboardMessageCenter } from './messageCenterBootstrap';
import { reportDashboardOpenTelemetry } from './telemetryDashboardOpen';
import { installDashboardConsoleProxy } from './consoleBootstrap';
import { installStructureProbeConsoleEntry } from '../../dashboard/structureProbeEntry';
import { installStripchatFollowConsoleEntry } from '../../dashboard/stripchatFollowsEntry';
import { installBackupDiagConsoleEntry } from '../../dashboard/backupDiagEntry';
import { installSiteSessionNamesConsoleEntry } from '../../dashboard/siteSessionNamesEntry';
import { installProfileDiagConsoleEntry } from '../../dashboard/profileDiagEntry';
import { initializeDashboardPrivacy, registerDashboardPrivacyLockHandler } from './privacyBootstrap';
import {
    initializeDashboardThemeEarly,
    initializeDashboardThemeForDom,
    mountDashboardThemeSwitcher,
} from './themeBootstrap';
import { mountDashboardShell } from './shell/mountDashboardShell';
import { installModalScrollGuard } from '../../dashboard/ui/modalScrollGuard';

// 首页图表模块懒加载（S1-C 架构级入口拆分）：charts.ts 依赖子树（overview/renderScheduler/snapshot 等，~84KB 源码）
// 不再进 dashboard 入口闭包，由 home:init-required / tab:show 事件触发时动态加载。
let homeChartsModulePromise: Promise<typeof import('../../dashboard/home/charts')> | null = null;
function loadHomeChartsModule(): Promise<typeof import('../../dashboard/home/charts')> {
    if (!homeChartsModulePromise) {
        homeChartsModulePromise = import('../../dashboard/home/charts').catch((error) => {
            homeChartsModulePromise = null; // 失败后允许下次事件重试
            throw error;
        });
    }
    return homeChartsModulePromise;
}

initializeDashboardThemeEarly();
installDashboardConsoleProxy();
// 弹窗滚动守卫：弹窗开着的时候背景不许滚（html/body 锁住 + 遮罩上滚轮/触摸不穿透），
// 关干净后还原。装在最前面，保证第一个弹窗打开时就已在看。
installModalScrollGuard();
// 下面几行是控制台上的诊断/探针入口，只在扩展页面可用（网页里拿不到）。
// 默认形态统一成「只报数不改数据」：只读的随便敲；会发请求或会写库的要显式传参才真动手。
// 结构探针入口：只读，按真实 DOM 定解析层
installStructureProbeConsoleEntry();
// StripChat 关注页采集入口：默认只报数（不发请求、不写库），collect 才采、apply 才写进演员库
installStripchatFollowConsoleEntry();
// 资料备份诊断入口：只读，列出本机六张表里卡住备份的段位/行/键/规则（不回显任何值）
installBackupDiagConsoleEntry();
// 站点 cookie 名实勘入口：只读，列出某一站本机存着哪些名字（值一律不出门）
installSiteSessionNamesConsoleEntry();
// 账号信息实勘入口：默认只报数；它背后会读账号页并把账号信息写回本机，所以 apply:true 才真发
installProfileDiagConsoleEntry();
// 资料库状态回写取证入口：真实已看没写回番号库时，一行问清断在九环里的第几环（只读，不回显凭据）。
// 动态装载：这个入口要复用整条判定链（媒体状态模型 + 115 索引子树），静态引会把那棵子树拉进入口闭包，
// 与 S1-C 的入口拆分方向反着走；控制台调用发生在页面加载之后，晚几个微任务挂载不影响使用。
void import('../../dashboard/mediaStateDiagEntry')
    .then((module) => module.installMediaStateDiagConsoleEntry())
    .catch(() => {});

// 图片显示开关（设备本地）：先绑 DOM 协调器再异步播种存储；数据渲染远晚于此 promise，
// init 前默认开启，init 读到关时经订阅即时回写根属性（首屏竞态仅多默认态一瞬，不发多余请求之外的口子由消费点闸住）。
bindImageDisplayDom();
void initImageDisplay();

// 首页聚合工具已迁移到 ./home/charts

// 监听 Insights 变更，自动刷新首页图表
bindInsightsListeners();
// 监听 UI 级消息（toast等）
bindUiListeners();

// 监听来自 background 的 Cloudflare 验证请求 + popup「更多过滤」深链（接收端与 apps/popup/dashboardTab.ts 的
// DASHBOARD_DEEP_LINK_MESSAGE_TYPE='dashboard-deep-link' 字面量保持一致，改字面量需两侧同步）
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type === 'dashboard-deep-link') {
        const hash = typeof message.hash === 'string' ? message.hash : '';
        if (hash) {
            // 直接修改 location.hash，会自动触发 hashchange 事件（initTabs 全局监听接管路由）
            window.location.hash = hash;
        }
        sendResponse({ ok: Boolean(hash) });
        return;
    }
    if (message.type === 'cloudflare-verification-request') {
        const url = message.url;
        
        // 处理验证（S1-C：cloudflareVerification 仅在实际收到验证请求时动态加载）
        import('../../dashboard/dataSync/cloudflareVerification')
            .then(({ handleCloudflareVerification }) => handleCloudflareVerification(url))
            .then((result) => {
                sendResponse(result);
            }).catch((error) => {
                sendResponse({ success: false, error: (error && error.message) || '验证失败' });
            });
        
        return true; // 保持消息通道开启
    }
});

// 首页 ECharts 兜底渲染已迁移到 ./home/charts

document.addEventListener('DOMContentLoaded', async () => {
    // 添加全局事件委托来处理设置页面的返回按钮
    document.addEventListener('click', (e) => {
        const target = e.target as HTMLElement;
        const backBtn = target.closest('[data-action="back-to-settings"]');
        if (backBtn) {
            console.log('[SETTINGS] 点击返回设置按钮');
            console.log('[SETTINGS] 当前 URL:', window.location.href);
            
            e.preventDefault();
            e.stopPropagation();
            
            // 直接修改 location.hash，这会自动触发 hashchange 事件
            console.log('[SETTINGS] 准备跳转到: /dashboard/dashboard.html#tab-settings');
            window.location.hash = '#tab-settings';
        }
    }, true); // 使用捕获阶段
    
    await initializeDashboardThemeForDom();

    // W2: React shell owns chrome layout (topbar + tab hosts). Less dual-track than skeleton partials.
    // layout.css 已由 dashboard.css @import，勿再 ensureStylesLoaded 二次注入（会改变 cascade / 加重闪变）。
    try {
        mountDashboardShell('#app-root');
        console.debug('[Dashboard] React shell mounted');
    } catch (error) {
        console.error('[Dashboard] React shell mount failed, falling back to HTML skeleton', error);
        try {
            await ensureMounted('#app-root', 'layout/skeleton.html');
            await ensureMounted('#layout-topbar-root', 'layout/topbar.html');
            await ensureMounted('#layout-tabs-nav-root', 'layout/tabs-nav.html');
            // React 壳失败走 legacy partial：星星按钮为静态 HTML，此处补一次点击绑定（幂等）
            bindTopbarStarButton();
            // 图片开关同理：静态按钮补点击绑定 + 订阅刷新（返回解绑函数，页面级单例无需持有）
            bindTopbarImageToggleButton();
        } catch {}
    }

    registerDashboardPrivacyLockHandler();

    await initializeGlobalState();
    reportDashboardOpenTelemetry();

    try {
        if (!(window as any).__SETTINGS_ON_CHANGED_BOUND__) {
            chrome.storage.onChanged.addListener((changes, areaName) => {
                try {
                    if (areaName !== 'local') return;
                    if (!changes || !changes[STORAGE_KEYS.SETTINGS]) return;
                    getSettings().then((s) => {
                        try { STATE.settings = s; } catch {}
                        try { updateSyncStatusModule(); } catch {}
                    }).catch(() => {});
                } catch {}
            });
            (window as any).__SETTINGS_ON_CHANGED_BOUND__ = true;
        }
    } catch {}
    // Modals 常驻挂载
    try { await ensureModalsMounted(); } catch {}

    // 日志控制器已在模块加载时自动初始化，这里无需重复初始化

    // 清理搜索引擎配置中的测试数据
    await cleanupSearchEngines();

    // QA 自检（开发期）：检查基础样式与模态框唯一性/挂载状态
    try { runQASelfCheckModule(); } catch {}

    await initializeDashboardPrivacy();

    initTopbarIcons();
    mountDashboardThemeSwitcher();
    
    // 初始化版本检测和显示（异步，不阻塞页面）
    initVersionBadge().catch(error => {
        console.error('Failed to initialize version badge:', error);
    });

    // 通过统一路由按需初始化 115 服务

    // 监听首页初始化事件（由 navigation.ts 触发），集中处理首页的概览与图表
    try {
        if (!(window as any).__HOME_INIT_REQUIRED_BOUND__) {
            window.addEventListener('home:init-required' as any, async () => {
                try {
                    const charts = await loadHomeChartsModule();
                    try { charts.bindHomeChartsRangeControls(); } catch {}
                    try { await charts.refreshHomeOverview(); } catch {}
                    try { charts.bindHomeRefreshButton(); } catch {}
                } catch (error) {
                    console.error('[Dashboard] 加载首页图表模块失败:', error);
                }
            });
            (window as any).__HOME_INIT_REQUIRED_BOUND__ = true;
        }
    } catch {}

    await initTabs();
    // initActorsTab(); // 延迟初始化，仅在用户点击“演员库”标签页时加载
    // initNewWorksTab(); // 延迟初始化，仅在用户点击“新作”标签页时加载
    // initSyncTab(); // lazy: moved to tab click and hash init
    // initSettingsTab(); // lazy: moved to tab click and hash init
    // initAdvancedSettingsTab(); // 已迁移到模块化设置系统
    // initAISettingsTab(); // 已迁移到模块化设置系统
    // initDrive115Tab(); // 已迁移到模块化设置系统
    // initLogsTab(); // 已迁移到模块化设置系统
    initDashboardUserMenu();
    void initDashboardLastPageResume();
    // initDataSyncSection(); // 移除重复调用，由 initSyncTab 处理
    updateSyncStatusModule();
    mountDashboardReleaseAnnouncement().catch(error => {
        console.warn('[Dashboard] 发布提示弹窗挂载失败:', error);
    });
    mountDashboardMessageCenter().catch(error => {
        console.warn('[Dashboard] 消息中心挂载失败:', error);
    });
    try {
        if (!(window as any).__HOME_TAB_SHOW_BOUND__) {
            window.addEventListener('tab:show' as any, async (e: any) => {
                const id = e?.detail?.tabId;
                if (id === 'tab-home') {
                    try { loadHomeChartsModule().then((charts) => { charts.bindHomeChartsRangeControls(); }).catch(() => {}); } catch {}
                }
            });
            (window as any).__HOME_TAB_SHOW_BOUND__ = true;
        }
    } catch {}
});

/**
 * 初始化演员库标签页
 */
async function initActorsTab(): Promise<void> {
    try {
        const { actorsTab } = await import('../../dashboard/tabs/actors');
        await actorsTab.initActorsTab();
    } catch (error) {
        console.error('初始化演员库标签页失败:', error);
    }
}

/**
 * 初始化新作标签页
 */
async function initNewWorksTab(): Promise<void> {
    try {
        const { newWorksTab } = await import('../../dashboard/tabs/newWorks');
        await newWorksTab.initialize();
    } catch (error) {
        console.error('初始化新作标签页失败:', error);
    }
}

/**
 * 初始化数据同步标签页
 */
async function initSyncTab(): Promise<void> {
    try {
        const { syncTab } = await import('../../dashboard/tabs/sync');
        await syncTab.initSyncTab();
    } catch (error) {
        console.error('初始化数据同步标签页失败:', error);
    }
}
