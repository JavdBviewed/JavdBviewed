// src/dashboard/tabs/sync.ts
// 数据同步标签页：站点总览 + 单站视图

import { showMessage } from '../ui/toast';
import { logAsync } from '../logger';
import { initDataSyncSection } from '../dataSync';
import { reconcileInterruptedSync } from '../dataSync/progressManager';
import { emit, on } from '../services/eventBus';
import { dashboardTabLifecycle } from './tabLifecycle';
import { collectSiteSyncSources, type SiteSyncSources } from '../../apps/dashboard/pages/dataSync/siteSyncSources';
import { SiteSyncView, type SiteSyncActions } from '../../apps/dashboard/pages/dataSync/siteSyncView';
import { SyncSettingsPanel } from '../../apps/dashboard/pages/dataSync/syncSettingsPanel';
import { resolveSyncRowExecutor } from '../../apps/dashboard/pages/dataSync/syncRowExecutors';
import { fetchOneSiteSession } from '../../apps/dashboard/pages/dataSync/siteSessionFetch';
import { getSettings } from '../../utils/storage';
import {
    readCachedSyncSettingsForm,
    saveActorSyncEnabled,
    saveSyncSettingsForm,
} from '../../apps/dashboard/pages/settings/sync/syncSettingsStore';
import {
    testActorSyncConnection,
    testActorSyncParsing,
} from '../../apps/dashboard/pages/settings/sync/syncSettingsActions';
import { runStripchatFollowRound } from '../stripchatFollowsEntry';
import { dbActorsPut, dbActorsQuery } from '../dbClient';
import { STRIPCHAT_SITE_ID } from '../../features/siteSupport/adapters/stripchat';
// StripChat 的显示名走站点身份唯一出口，不再在同步记录里第二处写死
import { siteDisplayName } from '../../shared/siteIdentity';
import { recordSiteSyncCompleted } from '../../platform/storage/siteLastSync';
import { recordSyncRun, waitForSyncHistoryWrites } from '../../platform/storage/syncHistory';
import type { ActorRecord } from '../../types';

/** 站点标识 → 现有可按这一站单独触发的动作。 */
type SiteActionHandler = (siteId: string) => Promise<string>;

/**
 * 同步类型 → 派发起点：这一处是「点了到底跑什么」的唯一落点。
 *
 * 12-08 之前这里只有一个入口（站点级卡上那枚按钮写死派发 `'all'`），
 * 于是 `syncContent` 无论哪一行都只能跟着派发 `'all'`，行名就成了纯装饰。
 * 现在行按 `syncRowExecutors` 登记的类型走到这里，各派各的。
 */
function dispatchSyncType(type: 'actors' | 'all'): void {
    document.dispatchEvent(new CustomEvent('sync-requested', { detail: { type } }));
}

/**
 * 单独动作的清单：只有下面这几条是仓里已经存在的真实流程。
 * 别的站点照样会自动出现一张卡，但按钮会置灰并说明"单独拉取还没有接上"——
 * 不拿一个点了没反应的按钮冒充能力。
 */
const SITE_ACTION_HANDLERS: Readonly<Record<string, SiteActionHandler>> = {
  // JavDB 的记录拉取：沿用既有流程，拉「已观看 + 想看」
  javdb: async () => {
    dispatchSyncType('all');
    return '已开始拉取 JavDB 的记录，进度显示在页面下方';
  },
  // StripChat 的主播关注：后台自己找关注页标签，没有就开一个用完关掉，不上传登录态
  [STRIPCHAT_SITE_ID]: async () => {
    const startedAt = Date.now();
    const loadActors = async (): Promise<ActorRecord[]> => {
      const all: ActorRecord[] = [];
      const pageSize = 500;
      for (let offset = 0; ; offset += pageSize) {
        const page = await dbActorsQuery({ offset, limit: pageSize, site: STRIPCHAT_SITE_ID });
        all.push(...page.items);
        if (all.length >= page.total || page.items.length === 0) break;
      }
      return all;
    };
    const result = await runStripchatFollowRound({ apply: true }, { loadActors, upsertActor: dbActorsPut });
    if (!result.ok) {
        // 这一轮没跑成也发一条：界面可能已经写进一部分结果，这一页要当场重看
        // 这里不等它写完就把消息发出去（发完还要立刻把那句话交回卡片），
        // "记录先落地、页面再重画"由重画那一头保证：见 refreshView 里的 waitForSyncHistoryWrites
        void recordSyncRun({
            kind: 'site',
            siteId: STRIPCHAT_SITE_ID,
            label: siteDisplayName(STRIPCHAT_SITE_ID),
            startedAt,
            outcome: 'failed',
            message: result.message || result.reason,
        });
        emit('data-sync-error', { error: result.reason });
        return result.message ? `关注页采集没有完成：${result.message}` : `关注页采集没有完成：${result.reason}`;
    }
    // 采集跑完一轮就是这一站同步过一次：时刻记在这里，不记在界面渲染时
    await recordSiteSyncCompleted(STRIPCHAT_SITE_ID);
    await recordSyncRun({
        kind: 'site',
        siteId: STRIPCHAT_SITE_ID,
        label: siteDisplayName(STRIPCHAT_SITE_ID),
        startedAt,
        outcome: 'ok',
        message: result.applied ? `关注列表已更新，写入 ${result.written} 条` : '关注列表和本机一致，这次没有要写入的内容',
        syncedCount: result.applied ? result.written : 0,
        progressPercent: 100,
    });
    // 时刻记完发一条，让这一页当场把"上次同步"和计数重看一遍
    emit('data-sync-completed', { result: { siteId: STRIPCHAT_SITE_ID } });
    if (!result.applied) {
      return result.plan.trusted
        ? '关注列表和本机一致，这次没有要写入的内容'
        : '采集到的条目缺少可核对的编号，这次没有写入';
    }
    return `关注列表已更新，写入 ${result.written} 条`;
  },
};

export class SyncTab {
    private isInitialized = false;
    private view: SiteSyncView | null = null;
    /** 最近一次取数结果，用来在提示语里说得出站点名 */
    private lastSources: SiteSyncSources | null = null;
    /** 事件订阅的解绑句柄，页面释放时逐个调用，不留悬挂监听 */
    private unsubscribers: Array<() => void> = [];
    /** 标签页生命周期的登记句柄，用于页面释放时收到 dispose */
    private lifecycleUnregister: (() => void) | null = null;

    /**
     * 旧「设置 → 同步设置」深链（已并入本页）：
     * 展开页面底部同步设置卡片并滚过去。展开后把地址收敛为不含子路径的规范地址，
     * 这样用户手动收起后，下次切回这一页不会被再次自动展开。
     */
    private revealSyncSettingsFromHash(): void {
        const raw = window.location.hash.replace(/^#/, '').split('?')[0];
        const [head = '', second = ''] = raw.split('/');
        const legacy = head === 'tab-settings' && second === 'sync-settings';
        const deep = (head === 'tab-tasks-sync' || head === 'tab-sync') && second === 'settings';
        if (!legacy && !deep) return;
        this.view?.openSettings(true);
        if (this.view) {
            history.replaceState(null, '', '#tab-tasks-sync');
        }
    }

    /**
     * 初始化数据同步标签页
     */
    async initSyncTab(): Promise<void> {
        if (this.isInitialized) {
            this.revealSyncSettingsFromHash();
            return;
        }

        try {
            await this.setupDataSync();
            this.setupEventListeners();
            await this.refreshView();
            this.isInitialized = true;
            this.revealSyncSettingsFromHash();
        } catch (error: any) {
            console.error('[Sync] Failed to initialize sync tab:', error);
            showMessage('初始化数据同步页面失败', 'error');
        }
    }

    /**
     * 装配站点视图：取数全部走现成来源，读不到的字段由界面如实留空
     */
    private buildView(): SiteSyncView {
        const syncSite = async (siteId: string): Promise<string> => {
            const handler = SITE_ACTION_HANDLERS[siteId];
            if (!handler) return '这一站的单独拉取还没有接上';
            return handler(siteId);
        };
        // 「获取登录态」这一个入口共用这一份接线：取数走现成通道（fetchSiteSessionOnDemand →
        // pushSiteSessionVault），刷新靠 12-01 就接通的这两个现成事件，不新增事件名、不排定时器。
        const sessionFetchEvents = {
            emitFetched: (payload: { siteId?: string; siteIds?: string[]; cookieCount: number }) => {
                emit('data-sync-completed', { result: payload });
            },
            emitNotFetched: (payload: { error: string }) => {
                emit('data-sync-error', payload);
            },
            displayNameOf: (siteId: string): string => this.lastSources?.displayNameOf(siteId) || siteId,
        };
        const actions: SiteSyncActions = {
            syncSite,
            // 这一站的站点级那一趟会带回什么：照 SITE_ACTION_HANDLERS 真跑的流程逐站说，不写通用套话。
            // 按钮上的字按"这一趟真会带回什么"给：StripChat 带回来的是关注的主播，
            // JavDB 是已观看+想看；一句「拉回这一站的记录」对哪一个都不准确。
            sitePullActionLabel: siteId => {
                if (siteId === STRIPCHAT_SITE_ID) return '同步关注的主播';
                if (siteId === 'javdb') return '同步已观看与想看';
                return '这一站还没有单独拉取';
            },
            sitePullHint: siteId => {
                if (siteId === STRIPCHAT_SITE_ID) {
                    return '把这一站关注的主播取回来，存进演员库：只有点了才跑一次，不排定时。';
                }
                if (siteId === 'javdb') {
                    return '把账号里的「已观看」和「想看」两份名单取回来，存进本机的番号记录：只有点了才跑一次。';
                }
                return '这一站还没有单独拉取现成流程：接上之后，这一枚会把账号里属于这一站的内容取回来。';
            },
            syncContent: async (siteId, rowName) => {
                // 行名只在这里当"查表键"用：查到什么执行者就派发什么，查不到就不该有按钮。
                // 之前这一行是 `${rowName}：${await syncSite(siteId)}`——名字进文案、动作一律走站点级，
                // 点「演员库」跑的是已观看+想看。现在派发与行名由同一张表决定（见 syncRowExecutors.ts）。
                const executor = resolveSyncRowExecutor(siteId, rowName);
                if (!executor) {
                    // 界面已经不给这一行画按钮；真走到这里说明有人绕过了界面，如实说不冒充。
                    return `${rowName}：这一项没有单独的一次可做`;
                }
                if (executor.syncType === 'actors') {
                    const settings = await getSettings();
                    if (!settings.actorSync?.enabled) {
                        // 旧提示会让人去已删除的设置页；开关现在就挂在同一行，直接指回来。
                        return '演员同步还没开启：先打开「演员库」这一行右侧的开关，再点「同步」。';
                    }
                }
                dispatchSyncType(executor.syncType);
                return `已开始拉取这一站的${rowName}，进度显示在页面下方`;
            },
            fetchSession: (siteId) => fetchOneSiteSession(siteId, sessionFetchEvents),
            canSyncSite: siteId => Object.prototype.hasOwnProperty.call(SITE_ACTION_HANDLERS, siteId),
            siteActionHint: siteId => {
                if (Object.prototype.hasOwnProperty.call(SITE_ACTION_HANDLERS, siteId)) return '';
                const name = this.lastSources?.displayNameOf(siteId) || siteId;
                return `${name} 还在适配中，同步功能暂不可用`;
            },
        };
        const settingsPanel = new SyncSettingsPanel({
            readForm: readCachedSyncSettingsForm,
            saveForm: saveSyncSettingsForm,
            saveActorEnabled: saveActorSyncEnabled,
            testConnection: testActorSyncConnection,
            testParsing: testActorSyncParsing,
        });
        return new SiteSyncView({
            actions,
            notify: (text, tone) => showMessage(text, tone || 'info'),
            settings: settingsPanel,
        });
    }

    /**
     * 设置数据同步功能
     */
    private async setupDataSync(): Promise<void> {
        try {
            // 既有拉取流程（进度、取消）继续由数据同步模块负责
            await initDataSyncSection();
        } catch (error: any) {
            logAsync('ERROR', '数据同步功能初始化失败', { error: error.message });
        }
    }

    /**
     * 重新读取来源并重画界面
     *
     * 先等一次同步记录的写入，再取数：这一页是听到"跑完了 / 没跑成"才重画的，
     * 而那两条消息都可能在自己的记录还没写完时就发出来（见 `platform/storage/syncHistory.ts`
     * 的 `waitForSyncHistoryWrites`）。不等这一句，读到的就是写入前那张表——
     * 刚跑失败的那条当场看不见，要刷新一次页面才出现。
     */
    private async refreshView(): Promise<void> {
        try {
            // 进页先补记上一次没来得及收尾的中断（页面关闭/刷新），再读同步记录
            await reconcileInterruptedSync();
            await waitForSyncHistoryWrites();
            const sources = await collectSiteSyncSources();
            this.lastSources = sources;
            if (!this.view) this.view = this.buildView();
            this.view.render(sources.model, sources.history);
        } catch (error: any) {
            logAsync('ERROR', '读取站点同步信息失败', { error: error.message });
            showMessage('读取站点同步信息失败', 'error');
        }
    }


    /**
     * 设置事件监听器
     *
     * 「取消同步」那颗按钮不在这里绑：按钮长在同步进度那块里，它的点击、接收与复位都在
     * 数据同步模块（`dashboard/dataSync/ui.ts` 的 `bindCancelSyncEvent()` → `sync-cancel-requested`
     * → `dataSync/index.ts` 的 `handleCancelSyncRequest`）。这里再绑一次会让一次点击派发两次
     * 取消请求；而本方法每次重新初始化这一页都会再跑一遍、又没人解绑，点一下的派发次数会一路涨。
     */
    private setupEventListeners(): void {
        this.bindEventBusListeners();
    }

    /**
     * 绑定事件总线监听器
     */
    private bindEventBusListeners(): void {
        // 云端登录状态只影响"能不能上云"，不影响这一页显示什么：
        // 每个站点能不能取数据由这一站自己的登录态决定，所以这里不再按账号登录与否整块隐藏。
        this.unsubscribers.push(
            on('user-login-status-changed', () => { void this.refreshView(); }),
            on('user-logout', () => { void this.refreshView(); }),
            on('data-sync-status-changed', () => { void this.refreshView(); }),
            // 同步跑完（无论成败）由同步流程本身发消息（见 dataSync/ui.ts 与各站点动作的结束处），
            // 这里只重新取数、重画，绝不再触发一次同步动作。
            on('data-sync-completed', () => { void this.refreshView(); }),
            on('data-sync-error', () => { void this.refreshView(); }),
        );
        // 页面释放（关闭、导航重建）时解绑上面的监听；切走不释放，
        // 事件来了也只是重画一块隐藏的区域，不会报错。
        if (!this.lifecycleUnregister) {
            this.lifecycleUnregister = dashboardTabLifecycle.register('tab-sync', {
                onDispose: () => this.teardownEventListeners(),
            });
        }
    }

    /**
     * 解绑全部事件监听并释放生命周期登记；下一次进入这一页会重新初始化
     */
    private teardownEventListeners(): void {
        for (const unsubscribe of this.unsubscribers) {
            try {
                unsubscribe();
            } catch (error: any) {
                logAsync('ERROR', '解绑数据同步页事件监听失败', { error: error.message });
            }
        }
        this.unsubscribers = [];
        this.lifecycleUnregister?.();
        this.lifecycleUnregister = null;
        // 视图连同它在页面元素上挂的点击转接一起放掉，下一次进入重新绑定
        this.view = null;
        this.lastSources = null;
        this.isInitialized = false;
    }

    /**
     * 刷新标签页
     */
    async refresh(): Promise<void> {
        await this.refreshView();
    }
}

// 导出单例实例
export const syncTab = new SyncTab();
