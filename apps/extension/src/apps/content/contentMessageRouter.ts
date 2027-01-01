/**
 * @file contentMessageRouter.ts
 * @description contentMessageRouter
 * @module apps/content
 */
import { getSettings, getValue } from '../../utils/storage';
import { STORAGE_KEYS } from '../../utils/config';
import { STATE, log } from '../../features/contentState';
import { isVideoEnhancementSubOn } from '../../features/videoDetail/videoEnhancementGate';
import { processVisibleItems } from '../../features/listEnhancement/content/itemProcessor';
import { scheduleEmbyStateRerun } from '../../features/listEnhancement/content/embyStateRerun';
import { showToast } from '../../platform/browser/toast';
import { extractVideoIdFromPage } from '../../platform/browser';
import { videoDetailEnhancer } from '../../features/videoDetail';
import { refreshActorMarksOnPage, runActorRemarksQuick } from '../../features/videoDetail';
import { contentFilterManager } from '../../features/contentFilter';
import { listEnhancementManager } from '../../features/listEnhancement';
import { resolveCategoryFilterEnabled } from '../../features/list-hiding';
import { actorEnhancementManager } from '../../features/actorEnhancement';
import { magnetCommentQuickSearchManager } from '../../features/magnets';
import { renderDetailLibraryStatus } from '../../features/embyLibrary/content/statusBadges';
import type { EmbyLibraryState } from '../../features/embyLibrary/types';
import { destroySuperRankingNav, initializeSuperRankingNav, isSuperRankingSupportedHost } from '../../features/rankings';
// isJavdbAppearanceSupportedHost 在本文件还被「实体快捷收藏」的站点门复用，停用外观包不能改动它的判定。
import { isJavdbAppearanceSupportedHost, siteAppearanceManager, syncSiteAppearance } from '../../features/siteAppearance';
import { resyncStatusFaviconForCurrentPage, resyncStatusTitleForCurrentPage } from '../../features/videoStatus/statusManager';
import { resyncNavbarBadge } from './pageChrome';
import { collectionQuickActionsManager } from '../../features/collectionQuick';
import { isEntityQuickCollectionEnabled } from '../../shared/utils/builtinPromoteGates';
import { inlinePlayerEntryController } from '../../features/inlinePlayer/content/entries';

export function installContentMessageRouter(): void {
    try {
        window.addEventListener('actor-state-changed', async () => {
            try {
                listEnhancementManager.reapplyActorHidingForAll?.();
            } catch (e) {
                log('Failed to reapply actor-based list hiding after actor state change:', e as any);
            }

            try {
                if (window.location.pathname.startsWith('/v/')) {
                    await refreshActorMarksOnPage();
                }
            } catch (e) {
                log('Failed to refresh actor marks after actor state change:', e as any);
            }
        });
    } catch (e) {
        log('Failed to bind actor-state-changed listener:', e as any);
    }

    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
        if (message.type === 'settings-updated') {
            log('Settings updated, reloading settings and reprocessing items');
            Promise.resolve((message && message.settings) || null).then(async (incomingSettings) => {
                const loadedSettings = await getSettings();
                const settings = incomingSettings
                    ? { ...loadedSettings, ...incomingSettings, emby: { ...loadedSettings.emby, ...(incomingSettings as any).emby } }
                    : loadedSettings;
                STATE.settings = settings;
                // 「更换网页图标」开关即时生效：开=按当前记录贴图标，关=恢复站点原图标。
                try {
                    resyncStatusFaviconForCurrentPage();
                } catch (e) {
                    log('Failed to resync status favicon after settings update:', e as any);
                }
                // 「标签页标题状态后缀」开关即时生效：开=按当前记录贴后缀，关=剥离已贴后缀。
                try {
                    resyncStatusTitleForCurrentPage();
                } catch (e) {
                    log('Failed to resync status title suffix after settings update:', e as any);
                }
                // 「导航栏助手角标」开关即时生效：开=注入角标，关=移除。
                try {
                    resyncNavbarBadge(settings);
                } catch (e) {
                    log('Failed to resync navbar badge after settings update:', e as any);
                }
                // 「实体快捷收藏」开关即时生效：开=装配（幂等），关=destroy 全量释放。
                try {
                    if (isJavdbAppearanceSupportedHost(window.location.hostname) && window.location.pathname.startsWith('/v/')) {
                        if (isEntityQuickCollectionEnabled(settings)) {
                            collectionQuickActionsManager.ensureInit();
                        } else {
                            collectionQuickActionsManager.destroy();
                        }
                    }
                } catch (e) {
                    log('Failed to resync entity quick collection after settings update:', e as any);
                }
                // 页内播放：关掉后立即撤入口并关播放器；打开后补注入（幂等）
                try {
                    inlinePlayerEntryController.sync(settings);
                } catch (e) {
                    log('Failed to resync inline player after settings update:', e as any);
                }
                // 站点外观包入口：与页面启动同一条判定，停用期只清理痕迹（总闸见 features/siteAppearance）。
                syncSiteAppearance(siteAppearanceManager, window.location.hostname, settings.siteAppearance);
                try {
                    if (isSuperRankingSupportedHost() && (settings.userExperience as any)?.enableSuperRanking !== false) {
                        initializeSuperRankingNav();
                    } else {
                        destroySuperRankingNav();
                    }
                } catch (e) {
                    log('Failed to refresh super ranking navigation after settings update:', e as any);
                }
                log('Updated display settings:', settings.display);
                log('Updated translation targets:', (STATE.settings as any)?.translation?.targets);
                processVisibleItems({ force: true });
                // 依据最新开关对所有卡片重算隐藏（状态/VR/演员来源），
                // 使 display 开关切换即时生效（列表增强未启用时的兜底）。
                try {
                    listEnhancementManager.recomputeAllListHiding?.();
                } catch (e) {
                    log('Failed to recompute list hiding after settings update:', e as any);
                }

                try {
                    listEnhancementManager.updateConfig({
                        enableActorPenetration: (settings.listEnhancement as any)?.enableActorPenetration === true,
                        enableCategoryFilter: (settings.listEnhancement as any)?.enableCategoryFilter === true,
                        // 09-29-cftabs：三态下线 → 总开关；enabled 缺失时按旧三态/旧键迁移（blacklist→开，whitelist/off→关）
                        categoryFilter: {
                            enabled: resolveCategoryFilterEnabled(settings.listEnhancement as any),
                            black: Array.isArray((settings.listEnhancement as any)?.categoryFilter?.black)
                                ? (settings.listEnhancement as any).categoryFilter.black.filter((k: unknown): k is string => typeof k === 'string')
                                : [],
                        },
                        enableActorNameMarks: isVideoEnhancementSubOn(settings, 'enableActorNameMarks'),
                        hideBlacklistedActorsInList: (settings.listEnhancement as any)?.hideBlacklistedActorsInList === true,
                        hideNonFavoritedActorsInList: (settings.listEnhancement as any)?.hideNonFavoritedActorsInList === true,
                        hideUnrecognizedActorsInList: (settings.listEnhancement as any)?.hideUnrecognizedActorsInList === true, // 默认false（空演员库保护）
                        hideSubscribedActorsInList: (settings.listEnhancement as any)?.hideSubscribedActorsInList === true, // 默认false（09-30 只计启用中的订阅）
                        enableVideoPreviewList: (settings.listEnhancement as any)?.enableVideoPreviewList !== false,
                        preferredPreviewSource: (settings.listEnhancement as any)?.preferredPreviewSource || 'auto',
                        listDisplayControl: {
                            enabled: (settings.listEnhancement as any)?.listDisplayControl?.enabled !== false,
                            columnCount: (settings.listEnhancement as any)?.listDisplayControl?.columnCount || 4,
                            containerWidth: (settings.listEnhancement as any)?.listDisplayControl?.containerWidth || 100,
                            enableContainerExpansion: (settings.listEnhancement as any)?.listDisplayControl?.enableContainerExpansion === true,
                        },
                        popularityEffects: {
                            enabled: (settings.listEnhancement as any)?.popularityEffects?.enabled === true,
                            minRating: Math.max(0, Math.min(5, parseFloat(String((settings.listEnhancement as any)?.popularityEffects?.minRating ?? 4)) || 4)),
                            minRatingCount: Math.max(0, parseInt(String((settings.listEnhancement as any)?.popularityEffects?.minRatingCount ?? 350), 10) || 350),
                        },
                        sorting: {
                            enabled: (settings.listEnhancement as any)?.sorting?.enabled === true,
                            appendStrategy: (settings.listEnhancement as any)?.sorting?.appendStrategy === 'auto-resort' ? 'auto-resort' : 'prompt',
                            autoResortPosition: (settings.listEnhancement as any)?.sorting?.autoResortPosition === 'top' ? 'top' : 'preserve',
                        },
                    });
                    listEnhancementManager.reapplyActorHidingForAll?.();
                } catch (e) {
                    log('Failed to reapply actor-based list hiding after settings update:', e as any);
                }

                if (settings.userExperience.enableContentFilter) {
                    setTimeout(() => {
                        const keywordRules = settings.contentFilter?.keywordRules || [];
                        contentFilterManager.updateKeywordRules(keywordRules);
                        // 页面加载时内容过滤关闭、后来在设置里打开：单例可能从未 initialize，这里补一次（幂等）
                        void contentFilterManager.initialize();
                        log('Content filter reapplied after settings update');
                    }, 100);
                }

                // 磁力区评论区选文快速搜索：live reapply（不刷新页面也要即时生效）。
                // 该开关此前只在 bootstrap 首屏读取一次，导致「设置里开了开关 → 回到已打开的
                // 影片页选文却不出 🔎 浮标」，且关闭后监听/样式残留（09-29 真机红绿取证）。
                try {
                    magnetCommentQuickSearchManager.reapplyFromSettings(
                        (settings.userExperience as any)?.enableMagnetCommentQuickSearch,
                        window.location.pathname.startsWith('/v/'),
                    );
                } catch (e) {
                    log('Failed to reapply magnet comment quick search after settings update:', e as any);
                }

                try {
                    if (window.location.pathname.startsWith('/v/')) {
                        const videoId = extractVideoIdFromPage();
                        if (videoId) {
                            renderDetailLibraryStatus(videoId);
                        }
                        await videoDetailEnhancer.refreshTranslationFromSettings();
                        await refreshActorMarksOnPage();
                        await runActorRemarksQuick();
                        log('Video detail enhancement reapplied after settings update');
                    }
                } catch (e) {
                    log('Failed to reapply video detail enhancement after settings update:', e as any);
                }
            });
            return false;
        } else if (message.type === 'EMBY_LIBRARY_STATE_UPDATED') {
            getValue<EmbyLibraryState>(STORAGE_KEYS.EMBY_LIBRARY_STATE, { entries: {}, updatedAt: 0 })
                .then((state) => {
                    STATE.embyLibraryState = state;
                    const processed = processVisibleItems({ force: true });
                    if (!processed) {
                        // 10-15 A1-1/A1-2：首次 pass 被页面就绪门控整批拦截（广播落在页面未就绪窗）
                        // → 有界重跑（400/1500/4000ms 自门控，新广播重置，末次 recomputeAllListHiding 兜底），
                        // 修复「隐藏已入库」概率性幻视；健康页零成本。
                        scheduleEmbyStateRerun();
                    }
                    const videoId = extractVideoIdFromPage();
                    if (videoId) {
                        renderDetailLibraryStatus(videoId);
                    }
                    sendResponse({ success: true });
                })
                .catch((error) => {
                    log('Failed to reload Emby library state:', error as any);
                    sendResponse({ success: false, error: error instanceof Error ? error.message : String(error) });
                });
            return true;
        } else if (message.type === 'show-toast') {
            log('Received toast message:', message.message, message.toastType);
            try {
                showToast(message.message, message.toastType || 'info');
            } catch (err) {
                console.error('[JavDB Ext] Failed to show toast:', err);
            }
            return false;
        } else if (message.type === 'UPDATE_CONTENT_FILTER') {
            if (message.keywordRules) {
                processVisibleItems({ force: true });
                setTimeout(() => {
                    contentFilterManager.updateKeywordRules(message.keywordRules);
                    void contentFilterManager.initialize();
                    log(`Content filter rules updated: ${message.keywordRules.length} rules`);
                }, 100);
            }
            return false;
        } else if (message.type === 'ACTOR_ENHANCEMENT_SAVE_FILTER') {
            actorEnhancementManager.saveCurrentTagFilter()
                .then(() => {
                    sendResponse({ success: true });
                })
                .catch((error: any) => {
                    console.error('保存演员页过滤器失败:', error);
                    sendResponse({ success: false, error: (error && error.message) || String(error) });
                });
            return true;
        } else if (message.type === 'ACTOR_ENHANCEMENT_CLEAR_FILTERS') {
            actorEnhancementManager.clearSavedFilters()
                .then(() => {
                    sendResponse({ success: true });
                })
                .catch((error: any) => {
                    console.error('清除演员页过滤器失败:', error);
                    sendResponse({ success: false, error: (error && error.message) || String(error) });
                });
            return true;
        } else if (message.type === 'ACTOR_ENHANCEMENT_GET_STATUS') {
            try {
                sendResponse(actorEnhancementManager.getStatus());
            } catch (error: any) {
                console.error('获取演员页状态失败:', error);
                sendResponse({ error: error.message });
            }
            return false;
        }
        return false;
    });
}
