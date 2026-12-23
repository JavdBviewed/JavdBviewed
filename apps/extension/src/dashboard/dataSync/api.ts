/**
 * 数据同步API调用模块
 */

import { logAsync } from '../logger';
import type { VideoRecord, UserProfile, ListRecord } from '../../types';
import type {
    SyncType,
    SyncResponseData,
    SyncConfig
} from './types';
import { SyncCancelledError } from './types';
import { syncFailureText } from './failureText';
import {
    type CollectionListType,
    normalizeCollectionRecord,
} from '../../shared/utils/listRecordHelpers';
import { reconcileCollectionListRecords } from './collectionMirrorReconcile';
import { getSettings, getValue, setValue } from '../../utils/storage';
import { STORAGE_KEYS } from '../../utils/config';
import { dbViewedPut } from '../dbClient';
import { isCloudflareChallenge, handleCloudflareVerification } from './cloudflareVerification';
import { extractDetailCategoryTagsFromHTML } from './detailCategoryTags';
import { saveSyncProgress, getSavedSyncProgress, clearSyncProgress } from './progressManager';
import type { SavedSyncProgress } from '../config/syncConfig';
import { getJavDBRoute } from '../../features/routeManagement';

/** 等后台回"账号信息"的上限；超了就直说，不让界面无声空转 */
const PROFILE_FETCH_TIMEOUT_MS = 15_000;

/**
 * 这句报错是不是人机验证/验证页造成的。
 * 验证窗口被取消、打不开时抛出的原话不含 Cloudflare 字样，只看 'Cloudflare' 会当成普通失败继续跑。
 */
function isCloudflareInterruption(message: unknown): boolean {
    return typeof message === 'string'
        && /cloudflare|人机验证|验证页面|验证失败|取消验证|无法打开验证页面/i.test(message);
}

/**
 * 视频数据接口
 */
interface VideoData {
    urlId: string;
    realId?: string;
}

/**
 * 同步类型配置接口
 */
interface SyncTypeConfig {
    url?: string;
    status?: 'want' | 'viewed';
    displayName: string;
    countField?: 'wantCount' | 'watchedCount';
}

interface ListPageItem {
    id: string;
    name: string;
    moviesCount?: number;
    clickedCount?: number;
}

/** 收藏同步的四种页面模式，各自在真机上锁定的列表容器（2026-10-06，10-06-mk-dir-sync-pagination）。 */
const COLLECTION_SECTION_IDS = {
    series: '#series',
    labels: '#codes',
    makers: '#makers',
    directors: '#directors',
} as const;

type CollectionPageMode = keyof typeof COLLECTION_SECTION_IDS;

/**
 * 空收藏页在容器里正面写的那句话。
 *
 * 真机看到的是繁体「暫無內容」（10-06 recon2），简体的写法一并认；
 * 认不到这些字就当成"页面没告诉我们它是空的"，而不是"页面漏写了"——判不准时不清空。
 */
const COLLECTION_EMPTY_MARKERS = /暫無內容|暂无内容|還沒有收藏|还没有收藏|沒有收藏|没有收藏/;

/** 这一型收藏对用户开口时叫什么（与同步卡片上的标题同词，不另起一套叫法）。 */
const COLLECTION_TYPE_NAMES: Record<CollectionListType, string> = {
    series: '系列',
    label: '番号',
    maker: '片商',
    director: '導演',
};

/**
 * 空结果保护拦下那一趟时对用户说的话。
 *
 * 写成一句不带内部叫法的话，并且先说结论：这一型一条都没读到 → 不能断定账号里真没有 → 本机已有的没动。
 * 保持在 40 字以内，同步记录那一格装得下整句（超出会被裁进悬浮说明）。
 */
function collectionEmptyGuardText(type: CollectionListType): string {
    const noun = COLLECTION_TYPE_NAMES[type];
    return `一个${noun}收藏都没读到，又不能确定账号里真的没有，本机已有的收藏没有动`;
}

/**
 * 条目是从整页锚点回退捡来、因而不能拿去整替时对用户说的话。
 *
 * 与 `collectionEmptyGuardText` 同一族（都是"这一趟不算证据，本机一条没动"），原因不同：
 * 条数不是 0，读来的却是页面骨架里的链接，所以先把"读到了什么"说清楚，别让人以为账号真只剩这几个。
 */
function collectionFallbackGuardText(type: CollectionListType): string {
    const noun = COLLECTION_TYPE_NAMES[type];
    return `${noun}收藏这一页的容器没找到，读来的是页面骨架里的链接，不算数，本机已有的收藏没有动`;
}

/** 整替这一型收藏的结果。applied=false 表示被空结果保护拦下，本机一条都没动。 */
interface CollectionReplaceOutcome {
    applied: boolean;
    /** applied=false 时给用户看的那句话（人话）；applied=true 时是空字符串 */
    guardText: string;
}

/**
 * API客户端类
 */
export class ApiClient {
    private timeout: number;
    private retryCount: number;
    private retryDelay: number;

    constructor(config: {
        timeout?: number;
        retryCount?: number;
        retryDelay?: number;
    } = {}) {
        this.timeout = config.timeout ?? 30000;
        this.retryCount = config.retryCount ?? 3;
        this.retryDelay = config.retryDelay ?? 1000;
    }

    private getOriginFromUrl(url: string): string {
        try {
            const u = new URL(String(url));
            return u.origin;
        } catch {
            // 如果解析失败，返回空字符串，让调用方使用 getPreferredJavdbOrigin
            return '';
        }
    }

    private async getPreferredJavdbOrigin(): Promise<string> {
        try {
            const settings = await getSettings();
            const urls: any = settings?.dataSync?.urls || {};
            const candidate = String(urls.wantWatch || urls.watchedVideos || urls.collectionActors || '').trim();
            if (candidate) {
                const origin = this.getOriginFromUrl(candidate);
                if (origin) return origin;
            }
        } catch {
            // ignore
        }
        // 使用动态线路管理器获取当前 JavDB 线路
        return await getJavDBRoute();
    }

    /**
     * 同步数据到服务器
     */
    async syncData(
        type: SyncType,
        localData: VideoRecord[],
        userProfile: UserProfile,
        config: SyncConfig,
        onProgress?: (progress: any) => void,
        abortSignal?: AbortSignal
    ): Promise<SyncResponseData> {
        const typeConfig = await this.getSyncTypeConfig(type);
        
        logAsync('INFO', `开始${typeConfig.displayName}同步`, {
            type,
            localDataCount: localData.length,
            mode: config.mode
        });

        try {
            // 检查取消信号
            if (abortSignal?.aborted) {
                throw new SyncCancelledError('同步已取消');
            }

            // 模拟API调用 - 实际实现中这里会调用真实的API
            const result = await this.performSync(
                type,
                localData,
                userProfile,
                config,
                onProgress,
                abortSignal
            );

            logAsync('INFO', `${typeConfig.displayName}同步完成`, result);
            return result;

        } catch (error) {
            if (error instanceof SyncCancelledError) {
                throw error;
            }
            // 人机验证没完成不是普通失败：原样交给上层暂停并保留断点，不叠「失败：」名头
            if (error instanceof Error && isCloudflareInterruption(error.message)) {
                throw error;
            }
            
            const failure = syncFailureText(typeConfig.displayName, error);
            logAsync('ERROR', `${typeConfig.displayName}同步失败`, { error: failure });
            throw new Error(failure);
        }
    }

    /**
     * 执行实际的同步操作
     */
    private async performSync(
        type: SyncType,
        _localData: VideoRecord[],
        userProfile: UserProfile,
        config: SyncConfig,
        onProgress?: (progress: any) => void,
        abortSignal?: AbortSignal
    ): Promise<SyncResponseData> {
        // 对于想看和已观看类型，使用真实API同步
        if (type === 'want' || type === 'viewed') {
            return await this.syncUserVideos(type, userProfile, config, onProgress, abortSignal);
        }

        if (type === 'lists') {
            return await this.syncUserLists(userProfile, config, onProgress, abortSignal);
        }

        if (type === 'series') {
            return await this.syncUserSeries(userProfile, onProgress, abortSignal);
        }

        if (type === 'labels') {
            return await this.syncUserLabels(userProfile, onProgress, abortSignal);
        }

        if (type === 'makers') {
            return await this.syncUserMakers(userProfile, onProgress, abortSignal);
        }

        if (type === 'directors') {
            return await this.syncUserDirectors(userProfile, onProgress, abortSignal);
        }

        // 其他类型暂时返回空结果
        return {
            success: true,
            syncedCount: 0,
            skippedCount: 0,
            errorCount: 0,
            newRecords: 0,
            updatedRecords: 0,
            message: `${type} 类型同步暂未实现`
        };
    }

    /**
     * 同步用户视频（想看/已观看）
     */
    private async syncUserVideos(
        type: 'want' | 'viewed',
        userProfile: UserProfile,
        config: SyncConfig,
        onProgress?: (progress: any) => void,
        abortSignal?: AbortSignal
    ): Promise<SyncResponseData> {
        // 获取同步类型配置
        const syncConfig = await this.getSyncTypeConfig(type);
        if (!syncConfig.url || !syncConfig.countField || !syncConfig.status) {
            throw new Error('同步配置无效');
        }
        logAsync('INFO', `开始同步${syncConfig.displayName}视频列表`, {
            userEmail: userProfile.email,
            type,
            url: syncConfig.url,
            resumeMode: config.resumeFromProgress
        });

        try {
            // 1. 刷新用户账号信息，获取视频数量
            logAsync('INFO', '正在刷新用户账号信息...');
            const refreshedProfile = await this.refreshUserProfileWithReason();

            const profile = refreshedProfile.profile;
            const stats = profile?.serverStats;
            if (!stats) {
                throw new Error(`取不到 JavDB 账号信息：${refreshedProfile.reason}`);
            }

            // 根据同步类型获取对应的数量
            const videoCount = stats[syncConfig.countField] || 0;
            logAsync('INFO', `用户${syncConfig.displayName}统计`, {
                [syncConfig.countField]: videoCount,
                wantCount: stats.wantCount,
                watchedCount: stats.watchedCount
            });

            // 2. 计算页数（每页20个）
            const totalPages = Math.ceil(videoCount / 20);
            logAsync('INFO', `用户有${videoCount}个${syncConfig.displayName}视频，共${totalPages}页`);

            // 这一趟断点归哪条流程：普通同步就是自身类型；已观看+想看两段共用 'all'，靠 stage 区分
            const flowType: SyncType = config.flowType ?? type;
            const stage: 'viewed' | 'want' | undefined = flowType === 'all' ? type : undefined;
            const runStartedAt = config.runStartedAt ?? Date.now();

            // 3. 初始化同步状态
            const settings = await getSettings();
            const requestInterval = settings.dataSync.requestInterval * 1000; // 转换为毫秒

            let syncedCount = 0;
            let errorCount = 0;
            let newRecords = 0;
            let updatedRecords = 0;
            let processedVideos = 0; // 已处理的视频总数
            let startPage = 1;
            let startVideoIndex = 0;
            // 页内已经处理到的位置；人机验证/取消时按它保存，不重置为 0
            let lastVideoIndex = 0;

            // 断点落盘：每页开头、每条视频处理完、取消/人机验证时都调用
            const persistProgress = async (
                page: number,
                videoIndex: number,
                extra: Partial<SavedSyncProgress> = {}
            ): Promise<void> => {
                await saveSyncProgress({
                    type,
                    userEmail: userProfile.email,
                    currentPage: page,
                    currentVideoIndex: videoIndex,
                    totalPages,
                    videoCount,
                    syncedCount,
                    errorCount,
                    newRecords,
                    updatedRecords,
                    timestamp: Date.now(),
                    mode: config.mode || 'full',
                    flowType,
                    stage,
                    status: 'running',
                    runStartedAt,
                    heartbeatAt: Date.now(),
                    ...extra,
                });
            };

            // 本流程收尾：普通同步只清自己的断点；已观看+想看跑完已观看后把断点交给想看
            const finishFlowProgress = async (): Promise<void> => {
                if (flowType === 'all') {
                    if (type === 'viewed') {
                        await saveSyncProgress({
                            type: 'want',
                            userEmail: userProfile.email,
                            currentPage: 1,
                            currentVideoIndex: 0,
                            totalPages: 0,
                            videoCount: 0,
                            syncedCount: 0,
                            errorCount: 0,
                            newRecords: 0,
                            updatedRecords: 0,
                            timestamp: Date.now(),
                            mode: config.mode || 'full',
                            flowType: 'all',
                            stage: 'want',
                            status: 'running',
                            runStartedAt,
                            heartbeatAt: Date.now(),
                        });
                        logAsync('INFO', '已观看阶段完成，断点交给想看阶段');
                    } else {
                        await clearSyncProgress('all', userProfile.email);
                        logAsync('INFO', '已观看+想看同步完成，已清除本流程断点');
                    }
                } else {
                    await clearSyncProgress(flowType, userProfile.email);
                    logAsync('INFO', `${syncConfig.displayName}同步完成，已清除本流程断点`);
                }
            };

            if (videoCount === 0) {
                logAsync('INFO', `用户没有${syncConfig.displayName}的视频`);
                // 没有视频也算这一阶段跑完：已观看为空时照样把断点交给想看；单类型则清掉自己的
                await finishFlowProgress();
                return {
                    success: true,
                    syncedCount: 0,
                    skippedCount: 0,
                    errorCount: 0,
                    newRecords: 0,
                    updatedRecords: 0,
                    message: `没有找到${syncConfig.displayName}视频`
                };
            }

            // 检查是否有保存的进度
            let savedProgress: SavedSyncProgress | null = null;
            if (config.resumeFromProgress) {
                savedProgress = await getSavedSyncProgress(type, userProfile.email, flowType);
                if (savedProgress) {
                    // 恢复进度
                    startPage = savedProgress.currentPage;
                    startVideoIndex = savedProgress.currentVideoIndex;
                    syncedCount = savedProgress.syncedCount;
                    errorCount = savedProgress.errorCount;
                    newRecords = savedProgress.newRecords;
                    updatedRecords = savedProgress.updatedRecords;
                    processedVideos = syncedCount + errorCount;
                    
                    logAsync('INFO', `从上次进度继续同步`, {
                        startPage,
                        startVideoIndex,
                        syncedCount,
                        errorCount,
                        processedVideos
                    });
                }
            }

            // 增量同步相关变量
            const isIncrementalMode = config.mode === 'incremental';
            let existingRecordsCount = 0;
            let shouldStopIncremental = false;
            const incrementalTolerance = config.incrementalTolerance || 20;

            // 如果是增量同步，先获取本地已存在的记录
            let localRecords: Record<string, any> = {};
            if (isIncrementalMode) {
                try {
                    // 所有视频记录都存储在同一个键中，通过status字段区分
                    const allRecords = await getValue<Record<string, VideoRecord>>(STORAGE_KEYS.VIEWED_RECORDS, {});
                    // 过滤出对应类型的记录
                    localRecords = Object.fromEntries(
                        Object.entries(allRecords).filter(([_, record]) => record.status === type)
                    );
                    logAsync('INFO', `增量同步模式：本地已有${Object.keys(localRecords).length}条${type}记录`);
                } catch (error: any) {
                    logAsync('WARN', '获取本地记录失败，将使用全量同步模式', { error: error.message });
                }
            }

            // 4. 分页处理：获取一页就立即同步这一页的视频
            logAsync('INFO', `开始分页处理${syncConfig.displayName}视频...`, {
                startPage,
                totalPages,
                startVideoIndex
            });

            for (let page = startPage; page <= totalPages; page++) {
                try {
                    const pageStartIndex = (page === startPage) ? startVideoIndex : 0;
                    lastVideoIndex = pageStartIndex;
                    // 页级兜底：进入这一页先记下停在这一页开头，页内每处理完一条再往后推
                    await persistProgress(page, pageStartIndex);

                    // 检查是否已取消
                    if (abortSignal?.aborted) {
                        logAsync('INFO', `同步在第${page}页被取消，保存进度`);
                        await persistProgress(page, pageStartIndex, {
                            reasonCode: 'cancelled',
                            reason: '用户取消了同步',
                        });
                        throw new SyncCancelledError('用户取消了同步操作');
                    }

                    // 4.1 获取当前页的视频数据
                    logAsync('INFO', `正在获取第${page}页${syncConfig.displayName}视频...`);
                    const videoData = await this.fetchVideoDataFromPage(type, page);

                    // 更新页面进度
                    onProgress?.({
                        current: page,
                        total: totalPages,
                        percentage: Math.round((page / totalPages) * 100),
                        message: `获取${syncConfig.displayName}列表 (${page}/${totalPages}页)...`,
                        stage: 'pages'
                    });

                    logAsync('INFO', `获取第${page}页${syncConfig.displayName}视频完成`, {
                        page,
                        totalPages,
                        currentPageCount: videoData.length,
                        videoData: videoData.slice(0, 3) // 显示前3个作为示例
                    });

                    // 4.2 立即处理当前页的每个视频
                    // 如果是恢复的第一页，从保存的索引开始
                    const startIdx = (page === startPage) ? startVideoIndex : 0;
                    
                    for (let i = startIdx; i < videoData.length; i++) {
                        lastVideoIndex = i;
                        // 检查是否已取消
                        if (abortSignal?.aborted) {
                            logAsync('INFO', `同步在视频 ${i} 被取消，保存进度`);
                            await persistProgress(page, i, {
                                reasonCode: 'cancelled',
                                reason: '用户取消了同步',
                            });
                            throw new SyncCancelledError('用户取消了同步操作');
                        }

                        const video = videoData[i];
                        const urlVideoId = video.urlId;

                        try {
                            // 增量同步检查
                            if (isIncrementalMode && localRecords[urlVideoId]) {
                                existingRecordsCount++;
                                logAsync('INFO', `增量同步：跳过已存在的视频 ${urlVideoId}`, {
                                    existingRecordsCount,
                                    incrementalTolerance
                                });

                                // 检查是否超过容忍度
                                if (existingRecordsCount >= incrementalTolerance) {
                                    shouldStopIncremental = true;
                                    logAsync('INFO', `增量同步：达到容忍度${incrementalTolerance}，准备停止同步`);
                                    break;
                                }
                                continue;
                            }

                            // 获取视频详情页面
                            const videoDetail = await this.fetchVideoDetail(urlVideoId);

                            if (videoDetail) {
                                // 使用从详情页提取的真正ID，如果没有则使用URL ID
                                const realVideoId = videoDetail.id || urlVideoId;

                                // 检查是否为新记录
                                const existingRecords = await getValue<Record<string, VideoRecord>>(STORAGE_KEYS.VIEWED_RECORDS, {});
                                const isNewRecord = !existingRecords[realVideoId];

                                // 保存到本地存储，传入URL ID用于构建正确的javdbUrl
                                await this.saveVideoRecord(realVideoId, videoDetail, syncConfig.status, urlVideoId);
                                syncedCount++;

                                if (isNewRecord) {
                                    newRecords++;
                                } else {
                                    updatedRecords++;
                                }

                                logAsync('INFO', `成功同步${syncConfig.displayName}视频 ${realVideoId}`);
                                
                                // 通知UI添加到已获取列表
                                this.notifyVideoFetched(syncedCount, videoDetail.title || realVideoId, true);
                            } else {
                                errorCount++;
                                logAsync('ERROR', `视频详情获取失败: ${urlVideoId}`);
                                
                                // 通知UI添加失败项
                                this.notifyVideoFetched(syncedCount + errorCount, `${urlVideoId} (获取失败)`, false);
                            }
                        } catch (error: any) {
                            // 人机验证/验证页不是「这一个视频坏了」：停下来保留页内索引，下次从这里继续
                            if (isCloudflareInterruption(error?.message)) {
                                logAsync('WARN', `同步视频 ${urlVideoId} 时遇到人机验证，保存页内断点`, {
                                    page,
                                    videoIndex: i,
                                    totalPages,
                                });
                                await persistProgress(page, i, {
                                    reasonCode: 'cloudflare',
                                    reason: error.message,
                                });
                                throw error;
                            }
                            errorCount++;
                            logAsync('ERROR', `同步视频 ${urlVideoId} 失败`, { error: error.message });
                        }

                        // 更新视频处理进度
                        processedVideos++;
                        const detailProgress = Math.round((processedVideos / videoCount) * 100);
                        onProgress?.({
                            current: processedVideos,
                            total: videoCount,
                            percentage: detailProgress,
                            message: `同步${syncConfig.displayName}视频 (${processedVideos}/${videoCount})...`,
                            stage: 'details'
                        });

                        // 每处理完一条就落盘：页内索引指向下一条；到页尾把断点推到下一页开头
                        const nextIndex = i + 1;
                        if (nextIndex >= videoData.length && page < totalPages) {
                            lastVideoIndex = 0;
                            await persistProgress(page + 1, 0);
                        } else {
                            lastVideoIndex = nextIndex;
                            await persistProgress(page, nextIndex);
                        }

                        // 请求间隔
                        if (i < videoData.length - 1 || page < totalPages) {
                            await this.delay(requestInterval);
                        }
                    }

                    // 如果是增量同步且应该停止，则跳出页面循环
                    if (isIncrementalMode && shouldStopIncremental) {
                        logAsync('INFO', `增量同步提前结束，已处理${page}页，共${processedVideos}个视频`);
                        break;
                    }

                    // 页面间隔
                    if (page < totalPages) {
                        logAsync('INFO', `等待1秒后获取下一页...`);
                        await this.delay(1000); // 页面间隔1秒
                    }

                } catch (error: any) {
                    logAsync('ERROR', `处理第${page}页${syncConfig.displayName}视频失败`, {
                        page,
                        totalPages,
                        error: error.message
                    });

                    // 如果是取消错误，直接抛出
                    if (error instanceof SyncCancelledError) {
                        throw error;
                    }

                    // 如果是验证错误，按页内已经处理到的位置保存后抛出（不把索引重置为 0）
                    if (isCloudflareInterruption(error?.message)) {
                        logAsync('INFO', '遇到 Cloudflare 人机验证，保存当前页内断点', {
                            page,
                            videoIndex: lastVideoIndex,
                            totalPages,
                        });
                        await persistProgress(page, lastVideoIndex, {
                            reasonCode: 'cloudflare',
                            reason: error.message,
                        });
                        throw error;
                    }

                    // 其他错误继续处理下一页
                    errorCount++;
                }
            }

            // 这一阶段跑完：只收尾本流程自己的断点
            await finishFlowProgress();

            const result = {
                success: true,
                syncedCount,
                skippedCount: 0,
                errorCount,
                newRecords,
                updatedRecords,
                message: `同步完成：新增 ${newRecords}，更新 ${updatedRecords}`
            };

            logAsync('INFO', `${syncConfig.displayName}视频同步完成`, result);
            return result;

        } catch (error: any) {
            if (error instanceof SyncCancelledError) {
                logAsync('INFO', `${syncConfig.displayName}同步被用户取消`, { reason: error.message });
            } else {
                logAsync('ERROR', `同步${syncConfig.displayName}视频失败`, { error: error.message });
            }
            throw error;
        }
    }

    /**
     * 获取同步类型配置
     */
    private async getSyncTypeConfig(type: SyncType): Promise<SyncTypeConfig> {
        // 获取用户设置的URL
        const settings = await getValue<any>('settings', {});
        const dataSyncUrls = settings.dataSync?.urls || {};
        
        // 获取当前 JavDB 线路
        const javdbRoute = await getJavDBRoute();

        const configs: Record<SyncType, SyncTypeConfig> = {
            viewed: {
                url: dataSyncUrls.watchedVideos || `${javdbRoute}/users/watched_videos`,
                status: 'viewed',
                displayName: '已观看',
                countField: 'watchedCount'
            },
            want: {
                url: dataSyncUrls.wantWatch || `${javdbRoute}/users/want_watch_videos`,
                status: 'want',
                displayName: '想看',
                countField: 'wantCount'
            },
            actors: {
                url: dataSyncUrls.collectionActors || `${javdbRoute}/users/collection_actors`,
                status: 'viewed', // 演员同步使用viewed状态
                displayName: '演员',
                countField: 'watchedCount'
            },
            'actors-gender': {
                url: dataSyncUrls.collectionActors || `${javdbRoute}/users/collection_actors`,
                status: 'viewed',
                displayName: '演员性别',
                countField: 'watchedCount'
            },
            all: {
                url: dataSyncUrls.wantWatch || `${javdbRoute}/users/want_watch_videos`,
                status: 'viewed',
                displayName: '全部',
                countField: 'watchedCount'
            },
            lists: {
                url: `${javdbRoute}/users/lists`,
                displayName: '清单'
            },
            series: {
                url: `${javdbRoute}/users/collection_series`,
                displayName: '系列'
            },
            labels: {
                url: `${javdbRoute}/users/collection_codes`,
                displayName: '番号'
            },
            makers: {
                url: `${javdbRoute}/users/collection_makers`,
                displayName: '片商'
            },
            directors: {
                url: `${javdbRoute}/users/collection_directors`,
                displayName: '導演'
            }
        };

        const config = configs[type];
        const defaultUrl = (() => {
            switch (type) {
                case 'want':
                    return `${javdbRoute}/users/want_watch_videos`;
                case 'viewed':
                    return `${javdbRoute}/users/watched_videos`;
                case 'actors':
                    return `${javdbRoute}/users/collection_actors`;
                case 'actors-gender':
                    return `${javdbRoute}/users/collection_actors`;
                case 'all':
                    return `${javdbRoute}/users/want_watch_videos`;
                case 'lists':
                    return `${javdbRoute}/users/lists`;
                default:
                    return config?.url;
            }
        })();
        logAsync('INFO', `获取同步配置: ${type}`, {
            url: config.url,
            displayName: config.displayName,
            isCustomUrl: config.url !== defaultUrl
        });

        return config;
    }

    /**
     * 延迟函数
     */
    private delay(ms: number): Promise<void> {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    /**
     * 带重试与超时的请求封装（支持 Cloudflare 验证）
     */
    private async fetchWithRetry(url: string, init: RequestInit = {}): Promise<Response> {
        const maxAttempts = Math.max(1, this.retryCount);
        let lastError: any = null;
        
        for (let attempt = 0; attempt < maxAttempts; attempt++) {
            try {
                const signal = init.signal ?? AbortSignal.timeout(this.timeout);
                const res = await fetch(url, { ...init, signal });
                
                // 检查是否为 Cloudflare 验证页面
                if (res.ok || res.status === 403 || res.status === 503) {
                    const contentType = res.headers.get('content-type') || '';
                    if (contentType.includes('text/html')) {
                        const html = await res.text();
                        
                        // 检测 Cloudflare 验证
                        if (isCloudflareChallenge(html)) {
                            logAsync('WARN', 'Cloudflare 人机验证触发', { url, attempt });
                            
                            // 显示验证窗口
                            const verificationResult = await handleCloudflareVerification(url);
                            
                            if (!verificationResult.success) {
                                throw new Error(`Cloudflare 人机验证未完成：${verificationResult.error || 'Cloudflare 验证失败'}`);
                            }
                            
                            // 验证成功，重新请求
                            logAsync('INFO', 'Cloudflare 验证成功，重新请求', { url });
                            const retryRes = await fetch(url, { ...init, signal });
                            
                            // 再次检查是否还是验证页面
                            if (retryRes.ok || retryRes.status === 403 || retryRes.status === 503) {
                                const retryContentType = retryRes.headers.get('content-type') || '';
                                if (retryContentType.includes('text/html')) {
                                    const retryHtml = await retryRes.text();
                                    if (isCloudflareChallenge(retryHtml)) {
                                        throw new Error('验证后仍然遇到 Cloudflare 挑战，请稍后重试');
                                    }
                                    // 返回包含HTML的响应（需要重新构造）
                                    return new Response(retryHtml, {
                                        status: retryRes.status,
                                        statusText: retryRes.statusText,
                                        headers: retryRes.headers
                                    });
                                }
                            }
                            
                            return retryRes;
                        }
                        
                        // 不是验证页面，返回包含HTML的响应
                        return new Response(html, {
                            status: res.status,
                            statusText: res.statusText,
                            headers: res.headers
                        });
                    }
                }
                
                // 对 5xx/429 进行重试，其余错误直接返回
                if (!res.ok && (res.status >= 500 || res.status === 429)) {
                    throw new Error(`HTTP ${res.status}: ${res.statusText}`);
                }
                
                return res;
            } catch (err) {
                lastError = err;
                if (attempt < maxAttempts - 1) {
                    await this.delay(this.retryDelay);
                    continue;
                }
                throw err;
            }
        }
        throw lastError;
    }

    // 已移除未使用的网络连通性检查方法（checkNetworkStatus），避免 TS6133 未使用告警

    /**
     * 刷新用户账号信息，并把"为什么没拿到"一起带回
     *
     * 以前这里只回 null，后台已经说清的缘由（未登录 / 通行验证没过 / 线路不通）
     * 在界面上退化成了「无法获取用户账号信息或统计数据」，用户看不出下一步该做什么。
     */
    private async refreshUserProfileWithReason(): Promise<{ profile: UserProfile | null; reason: string }> {
        try {
            logAsync('INFO', '发送用户信息刷新请求到background script');

            return await new Promise((resolve) => {
                let settled = false;
                const finish = (profile: UserProfile | null, reason: string) => {
                    if (settled) return;
                    settled = true;
                    resolve({ profile, reason });
                };

                // 后台若一直不回话，界面不能一声不响地转圈
                const timer = setTimeout(() => {
                    logAsync('ERROR', '用户信息刷新超时', { timeoutMs: PROFILE_FETCH_TIMEOUT_MS });
                    finish(null, '后台在 15 秒内没回话（可能正忙或已被浏览器回收，重开一次页面再试）');
                }, PROFILE_FETCH_TIMEOUT_MS);

                chrome.runtime.sendMessage({ type: 'fetch-user-profile' }, (response) => {
                    clearTimeout(timer);
                    logAsync('INFO', '收到background script响应', {
                        success: response?.success,
                        hasProfile: !!response?.profile,
                        error: response?.error
                    });

                    if (response?.success) {
                        logAsync('INFO', '用户信息刷新成功', {
                            email: response.profile?.email,
                            username: response.profile?.username,
                            isLoggedIn: response.profile?.isLoggedIn,
                            hasServerStats: !!response.profile?.serverStats
                        });
                        finish(response.profile ?? null, '');
                    } else {
                        logAsync('ERROR', '用户信息刷新失败', { error: response?.error });
                        finish(null, response?.error ? String(response.error) : '后台没有说明原因');
                    }
                });
            });
        } catch (error: any) {
            logAsync('ERROR', '刷新用户账号信息异常', { error: error.message });
            return { profile: null, reason: error?.message ? String(error.message) : '刷新账号信息的请求没发出去' };
        }
    }
    

    /**
     * 从指定页面获取视频数据列表（包含URL ID和真实番号）
     */
    private async fetchVideoDataFromPage(type: 'want' | 'viewed', page: number): Promise<VideoData[]> {
        // 获取同步类型配置
        const syncConfig = await this.getSyncTypeConfig(type);
        const url = `${syncConfig.url}?page=${page}`;
        logAsync('INFO', `请求${syncConfig.displayName}视频页面`, { page, url, baseUrl: syncConfig.url });

        try {
            const response = await this.fetchWithRetry(url, {
                method: 'GET',
                headers: {
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
                    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                    'Accept-Language': 'zh-CN,zh;q=0.8,en-US;q=0.5,en;q=0.3',
                    'Accept-Encoding': 'gzip, deflate, br',
                    'DNT': '1',
                    'Connection': 'keep-alive',
                    'Upgrade-Insecure-Requests': '1',
                    'Sec-Fetch-Dest': 'document',
                    'Sec-Fetch-Mode': 'navigate',
                    'Sec-Fetch-Site': 'none',
                    'Cache-Control': 'max-age=0'
                }
            });

            logAsync('INFO', `${syncConfig.displayName}视频页面响应`, {
                page,
                status: response.status,
                statusText: response.statusText,
                ok: response.ok
            });

            if (!response.ok) {
                throw new Error(`HTTP ${response.status}: ${response.statusText}`);
            }

            const html = await response.text();
            logAsync('INFO', `${syncConfig.displayName}视频页面HTML获取成功`, {
                page,
                htmlLength: html.length,
                hasVideoContent: html.includes('/v/'),
                hasMovieList: html.includes('movie-list')
            });

            const videoData = this.parseVideoDataFromHTML(html);
            logAsync('INFO', `${syncConfig.displayName}视频页面解析完成`, {
                page,
                videoCount: videoData.length,
                withRealId: videoData.filter(v => v.realId).length,
                videoData: videoData.slice(0, 3) // 显示前3个作为示例
            });

            return videoData;

        } catch (error: any) {
            logAsync('ERROR', `获取${syncConfig.displayName}视频页面失败`, { page, url, error: error.message });
            throw error;
        }
    }

    /**
     * 从页面HTML中解析视频数据（URL ID和真实番号）
     */
    private parseVideoDataFromHTML(html: string): VideoData[] {
        const videoData: VideoData[] = [];

        try {
            logAsync('INFO', '开始解析视频页面HTML', {
                htmlLength: html.length,
                hasVideoLinks: html.includes('/v/'),
                hasMovieList: html.includes('movie-list'),
                hasVideoItems: html.includes('class="item"')
            });

            // 方法1：尝试同时获取URL ID和真实番号
            const itemRegex = /<a[^>]*href="\/v\/([a-zA-Z0-9\-_]+)"[^>]*>[\s\S]*?<div class="video-title"[^>]*>[\s\S]*?<strong[^>]*>([^<]+)<\/strong>[\s\S]*?<\/a>/g;
            let itemMatch;
            const processedUrlIds = new Set<string>();

            while ((itemMatch = itemRegex.exec(html)) !== null) {
                const urlId = itemMatch[1];
                const realId = itemMatch[2]?.trim();

                if (urlId && !processedUrlIds.has(urlId)) {
                    processedUrlIds.add(urlId);
                    videoData.push({ urlId, realId });
                    logAsync('INFO', `找到视频: ${urlId} -> ${realId || '未知番号'}`);
                }
            }

            // 方法2：如果方法1没有找到足够的数据，回退到简单的URL ID匹配
            if (videoData.length === 0) {
                logAsync('INFO', '使用备用解析方法（仅URL ID）');
                const hrefRegex = /href="\/v\/([a-zA-Z0-9\-_]+)"(?![^>]*reviews)/g;
                let hrefMatch;
                while ((hrefMatch = hrefRegex.exec(html)) !== null) {
                    const urlId = hrefMatch[1];
                    if (urlId && urlId.length >= 2 && !processedUrlIds.has(urlId)) {
                        processedUrlIds.add(urlId);
                        videoData.push({ urlId });
                        logAsync('INFO', `找到URL ID: ${urlId}`);
                    }
                }
            }

            logAsync('INFO', `HTML解析完成`, {
                totalMatches: videoData.length,
                withRealId: videoData.filter(v => v.realId).length,
                onlyUrlId: videoData.filter(v => !v.realId).length,
                videoData: videoData.slice(0, 5) // 显示前5个
            });

            return videoData;

        } catch (error: any) {
            logAsync('ERROR', '解析视频页面HTML失败', { error: error.message });
            return [];
        }
    }

    /**
     * 获取视频详情
     */
    private async fetchVideoDetail(urlVideoId: string): Promise<Partial<VideoRecord> | null> {
        const origin = await this.getPreferredJavdbOrigin();
        const detailUrl = `${origin}/v/${urlVideoId}`;
        logAsync('INFO', `获取视频详情: ${urlVideoId}`, { detailUrl });

        try {
            const response = await this.fetchWithRetry(detailUrl, {
                method: 'GET',
                headers: {
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
                    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                    'Accept-Language': 'zh-CN,zh;q=0.8,en-US;q=0.5,en;q=0.3',
                    'Accept-Encoding': 'gzip, deflate',
                    'Connection': 'keep-alive',
                    'Upgrade-Insecure-Requests': '1'
                },
                credentials: 'include'
            });

            if (!response.ok) {
                logAsync('ERROR', `视频详情页面请求失败: ${urlVideoId}`, {
                    status: response.status,
                    statusText: response.statusText
                });
                return null;
            }

            const html = await response.text();
            
            // 检查是否为验证页面
            if (isCloudflareChallenge(html)) {
                logAsync('WARN', `视频详情页面是验证页面，不保存这一条: ${urlVideoId}`);
                throw new Error(`Cloudflare 人机验证页面，视频详情 ${urlVideoId} 没有取到`);
            }
            
            logAsync('INFO', `视频详情页面HTML获取成功: ${urlVideoId}`, {
                htmlLength: html.length,
                hasTitle: html.includes('<title>'),
                hasVideoInfo: html.includes('video-meta')
            });

            // 解析视频详情
            const videoData = this.parseVideoDetailFromHTML(html, urlVideoId);

            if (videoData) {
                logAsync('INFO', `视频详情解析成功: ${urlVideoId}`, {
                    realId: videoData.id,
                    title: videoData.title?.substring(0, 50),
                    tagsCount: videoData.tags?.length || 0,
                    hasReleaseDate: !!videoData.releaseDate,
                    hasImage: !!videoData.javdbImage
                });
            } else {
                logAsync('WARN', `视频详情解析失败: ${urlVideoId}`);
            }

            return videoData;

        } catch (error: any) {
            logAsync('ERROR', `获取视频详情异常: ${urlVideoId}`, { error: error.message });
            // 人机验证交给上层保存断点并停下，不能当成这一个视频获取失败继续跑
            if (isCloudflareInterruption(error?.message)) throw error;
            return null;
        }
    }

    /**
     * 从HTML中解析视频详情
     */
    private parseVideoDetailFromHTML(html: string, urlVideoId: string): Partial<VideoRecord> | null {
        try {
            // 首先检查是否为验证页面（双重保险）
            if (isCloudflareChallenge(html)) {
                logAsync('WARN', `解析时检测到验证页面，拒绝解析: ${urlVideoId}`);
                return null;
            }
            
            // 检查是否有正常的视频内容
            const hasVideoContent = html.includes('video-meta') || 
                                   html.includes('video-detail') || 
                                   html.includes('panel-block');
            
            if (!hasVideoContent) {
                logAsync('WARN', `页面缺少视频内容，可能不是有效的详情页: ${urlVideoId}`);
                return null;
            }
            
            // 首先提取真正的视频ID
            const realVideoId = this.extractVideoIdFromDetailHTML(html);
            const videoId = realVideoId || urlVideoId; // 如果提取失败，使用URL中的ID作为备选

            logAsync('INFO', `视频ID解析结果`, {
                urlVideoId,
                realVideoId,
                finalVideoId: videoId
            });

            // 解析标题 - 优化逻辑，移除视频ID前缀
            let title = '';

            // 方法1: 从页面标题中获取并移除ID前缀
            const titleMatch = html.match(/<title>([^|]+)/);
            if (titleMatch) {
                const rawTitle = titleMatch[1].trim();
                
                // 检查标题是否包含验证相关关键词
                if (rawTitle.includes('Security Verification') || 
                    rawTitle.includes('Cloudflare')) {
                    logAsync('WARN', `标题包含验证关键词，拒绝解析: ${urlVideoId}`, { title: rawTitle });
                    return null;
                }
                
                // 移除视频ID前缀（如 "DVAJ-700 " -> ""）
                const titleWithoutId = rawTitle.replace(/^[A-Z0-9\-]+\s+/, '');
                title = titleWithoutId || rawTitle; // 如果移除后为空，使用原标题

                logAsync('INFO', `标题解析: "${rawTitle}" -> "${title}"`);
            }

            // 方法2: 如果标题为空，尝试从其他地方获取
            if (!title) {
                // 尝试从h2标题获取
                const h2TitleMatch = html.match(/<h2[^>]*class="[^"]*title[^"]*"[^>]*>[\s\S]*?<strong[^>]*>([^<]+)<\/strong>/);
                if (h2TitleMatch) {
                    const h2Title = h2TitleMatch[1].trim();
                    const titleWithoutId = h2Title.replace(/^[A-Z0-9\-]+\s+/, '');
                    title = titleWithoutId || h2Title;
                    logAsync('INFO', `从H2标题解析: "${h2Title}" -> "${title}"`);
                }
            }

            // 解析发布日期
            let releaseDate: string | undefined;

            // 方法1: 查找包含"日期"的panel-block
            const panelBlockRegex = /<div[^>]*class="[^"]*panel-block[^"]*"[^>]*>[\s\S]*?<strong[^>]*>[^<]*日期[^<]*<\/strong>[\s\S]*?<span[^>]*class="[^"]*value[^"]*"[^>]*>([^<]+)<\/span>/g;
            let match = panelBlockRegex.exec(html);
            if (match) {
                releaseDate = match[1].trim();
            }

            // 方法2: 如果没找到，尝试其他模式
            if (!releaseDate) {
                const dateRegex = /日期[^>]*>[\s\S]*?(\d{4}-\d{2}-\d{2})/;
                const dateMatch = html.match(dateRegex);
                if (dateMatch) {
                    releaseDate = dateMatch[1];
                }
            }

            // 解析标签：只读取详情页“類別/类别/Category”区块，避免把列表页默认导航标签写入记录。
            const tags = extractDetailCategoryTagsFromHTML(html);

            if (tags.length === 0) {
                logAsync('WARN', `未找到任何标签: ${urlVideoId}`);
            } else {
                logAsync('INFO', `标签解析完成: [${tags.join(', ')}]`);
            }

            // 解析封面图片 - 参考刷新源数据的完善逻辑
            let javdbImage: string | undefined;

            // 方法1：优先查找jdbstatic.com的封面图片（最可靠）
            const jdbstaticCoverMatch = html.match(/(?:data-fancybox="gallery"\s+href|<img[^>]*src)="(https:\/\/[^"]*\.jdbstatic\.com\/covers\/[^"]+)"/);
            if (jdbstaticCoverMatch) {
                javdbImage = jdbstaticCoverMatch[1];
                logAsync('INFO', `找到jdbstatic封面图片: ${javdbImage}`);
            }

            // 方法2：如果没找到，尝试video-cover类的img标签
            if (!javdbImage) {
                const coverImageRegex = /<img[^>]*class="[^"]*video-cover[^"]*"[^>]*src="([^"]+)"/;
                const coverMatch = html.match(coverImageRegex);
                if (coverMatch) {
                    javdbImage = coverMatch[1];
                    logAsync('INFO', `找到video-cover图片: ${javdbImage}`);
                }
            }

            // 方法3：尝试从fancybox链接获取
            if (!javdbImage) {
                const fancyboxRegex = /<a[^>]*data-fancybox="gallery"[^>]*href="([^"]+)"/;
                const fancyboxMatch = html.match(fancyboxRegex);
                if (fancyboxMatch) {
                    javdbImage = fancyboxMatch[1];
                    logAsync('INFO', `找到fancybox图片: ${javdbImage}`);
                }
            }

            // 方法4：尝试其他可能的封面图片模式
            if (!javdbImage) {
                // 尝试查找column-video-cover区域内的图片
                const columnCoverMatch = html.match(/<div[^>]*class="[^"]*column-video-cover[^"]*"[^>]*>[\s\S]*?<img[^>]*src="([^"]+)"/);
                if (columnCoverMatch) {
                    javdbImage = columnCoverMatch[1];
                    logAsync('INFO', `找到column-video-cover图片: ${javdbImage}`);
                }
            }

            // 方法5：最后尝试任何包含cover关键词的图片
            if (!javdbImage) {
                const anyCoverMatch = html.match(/<img[^>]*(?:class="[^"]*cover[^"]*"|alt="[^"]*cover[^"]*")[^>]*src="([^"]+)"/i);
                if (anyCoverMatch) {
                    javdbImage = anyCoverMatch[1];
                    logAsync('INFO', `找到cover关键词图片: ${javdbImage}`);
                }
            }

            if (!javdbImage) {
                logAsync('WARN', `未找到封面图片: ${urlVideoId}`);
            }

            // 从页面中推断 origin（兼容镜像站），避免写死 javdb.com
            const inferredOrigin = (() => {
                try {
                    const m1 = html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["'][^>]*>/i);
                    const m2 = html.match(/<meta[^>]+property=["']og:url["'][^>]+content=["']([^"']+)["'][^>]*>/i);
                    const url = (m1 && m1[1]) || (m2 && m2[1]) || '';
                    if (url) return this.getOriginFromUrl(url);
                } catch {}
                return 'https://javdb.com';
            })();

            const videoData: Partial<VideoRecord> = {
                id: videoId, // 返回真正的视频ID
                title,
                tags,
                releaseDate,
                javdbUrl: `${inferredOrigin}/v/${urlVideoId}`,
                javdbImage
            };

            logAsync('INFO', `视频详情解析结果: ${urlVideoId}`, {
                realId: realVideoId,
                finalVideoId: videoId,
                title: title.substring(0, 50),
                tagsCount: tags.length,
                hasReleaseDate: !!releaseDate,
                hasImage: !!javdbImage
            });

            return videoData;

        } catch (error: any) {
            logAsync('ERROR', `解析视频详情HTML失败: ${urlVideoId}`, { error: error.message });
            return null;
        }
    }

    /**
     * 智能提取视频ID，借鉴content script的逻辑
     */
    private extractVideoId(rawText: string): string | null {
        if (!rawText) return null;

        // 移除所有空格
        const trimmed = rawText.trim();

        // 常见的视频ID格式正则表达式
        const patterns = [
            // 标准格式: ABC-123, ABCD-123, etc.
            /^([A-Z]{2,6}-\d{2,6})/i,
            // 数字格式: 123456_01, 072625_01, etc.
            /^(\d{4,8}_\d{1,3})/,
            // 其他格式: FC2-PPV-123456, etc.
            /^(FC2-PPV-\d+)/i,
            // 纯数字格式: 123456789
            /^(\d{6,12})/,
            // 带字母的数字格式: 1pondo-123456_01
            /^([a-z0-9]+-\d+_\d+)/i,
        ];

        // 尝试每个模式
        for (const pattern of patterns) {
            const match = trimmed.match(pattern);
            if (match) {
                const extracted = match[1].toUpperCase();
                logAsync('INFO', `提取到视频ID: "${extracted}" 从原始文本: "${rawText}"`);
                return extracted;
            }
        }

        // 如果没有匹配到模式，尝试提取第一个单词（去掉中文字符）
        const firstWord = trimmed.split(/\s+/)[0];
        if (firstWord) {
            // 移除所有非ASCII字符（中文、日文等）
            const cleanId = firstWord.replace(/[^\x00-\x7F]/g, '').toUpperCase();
            if (cleanId.length >= 3) { // 至少3个字符才认为是有效ID
                logAsync('INFO', `备用提取视频ID: "${cleanId}" 从原始文本: "${rawText}"`);
                return cleanId;
            }
        }

        logAsync('WARN', `无法提取视频ID 从原始文本: "${rawText}"`);
        return null;
    }

    /**
     * 从详情页HTML中提取真正的视频ID
     */
    private extractVideoIdFromDetailHTML(html: string): string | null {
        let videoId: string | null = null;

        try {
            // 方法1: 从页面标题中获取 (新的页面结构)
            const titleRegex = /<h2[^>]*class="[^"]*title[^"]*is-4[^"]*"[^>]*>[\s\S]*?<strong[^>]*>([^<]+)<\/strong>/;
            const titleMatch = html.match(titleRegex);
            if (titleMatch) {
                const rawText = titleMatch[1].trim();
                if (rawText) {
                    videoId = this.extractVideoId(rawText);
                    logAsync('INFO', `从标题提取ID: "${rawText}" -> "${videoId}"`);
                }
            }

            // 方法2: 从panel-block中获取 (旧的页面结构)
            if (!videoId) {
                const panelBlockRegex = /<div[^>]*class="[^"]*panel-block[^"]*first-block[^"]*"[^>]*>[\s\S]*?<div[^>]*class="[^"]*title[^"]*is-4[^"]*"[^>]*>([^<]+)<\/div>/;
                const panelMatch = html.match(panelBlockRegex);
                if (panelMatch) {
                    const rawText = panelMatch[1].trim();
                    if (rawText) {
                        videoId = this.extractVideoId(rawText);
                        logAsync('INFO', `从panel-block提取ID: "${rawText}" -> "${videoId}"`);
                    }
                }
            }

            // 方法3: 从URL中提取（作为最后的备选）
            if (!videoId) {
                const urlRegex = /\/v\/([^\/\?"]+)/;
                const urlMatch = html.match(urlRegex);
                if (urlMatch) {
                    const rawUrlId = urlMatch[1];
                    videoId = this.extractVideoId(rawUrlId);
                    logAsync('INFO', `从URL提取ID: "${rawUrlId}" -> "${videoId}"`);
                }
            }

            return videoId;

        } catch (error: any) {
            logAsync('ERROR', '从详情页HTML提取视频ID失败', { error: error.message });
            return null;
        }
    }

    /**
     * 保存视频记录到本地存储
     */
    private async saveVideoRecord(
        videoId: string,
        videoData: Partial<VideoRecord>,
        status: VideoRecord['status'],
        urlVideoId?: string
    ): Promise<void> {
        try {
            // 获取现有记录（在 IDB 模式下这里会从 IDB 组装，注意可能较慢）
            const existingRecords = await getValue<Record<string, VideoRecord>>(STORAGE_KEYS.VIEWED_RECORDS, {});

            // 创建新记录
            const now = Date.now();

            // 构建javdbUrl，始终使用 javdb.com 作为持久化存储的域名
            // 显示时会通过 RouteManager 动态替换为当前选择的线路
            let javdbUrl = `https://javdb.com/v/${videoId}`;
            if (urlVideoId) {
                // 如果提供了URL ID，使用URL ID构建URL
                javdbUrl = `https://javdb.com/v/${urlVideoId}`;
            }
            // 注意：不使用 videoData.javdbUrl，因为它可能包含动态线路域名

            const newRecord: VideoRecord = {
                id: videoId,
                title: videoData.title || '',
                status: status,
                tags: videoData.tags || [],
                createdAt: now,
                updatedAt: now,
                releaseDate: videoData.releaseDate,
                javdbUrl: javdbUrl,
                javdbImage: videoData.javdbImage
            };

            // 主写入：IndexedDB（Dashboard 默认使用 IDB 查询/分页）
            try {
                await dbViewedPut(newRecord);
            } catch (e: any) {
                logAsync('WARN', '写入 IndexedDB 失败（将继续写入 storage 作为兜底）', { videoId, error: e?.message });
            }

            // 保存记录
            existingRecords[videoId] = newRecord;
            await setValue(STORAGE_KEYS.VIEWED_RECORDS, existingRecords);

            logAsync('INFO', `视频记录已保存`, {
                videoId,
                status,
                title: videoData.title?.substring(0, 30),
                javdbUrl
            });

        } catch (error: any) {
            logAsync('ERROR', `保存视频记录失败`, { videoId, error: error.message });
            throw error;
        }
    }

    private async isIDBMigrated(): Promise<boolean> {
        try {
            return await new Promise<boolean>((resolve) => {
                chrome.storage.local.get([STORAGE_KEYS.IDB_MIGRATED], (r) => resolve(!!(r && r[STORAGE_KEYS.IDB_MIGRATED])));
            });
        } catch {
            return false;
        }
    }

    private async sendDbMessage<T = any>(type: string, payload?: any): Promise<T> {
        return new Promise<T>((resolve, reject) => {
            try {
                chrome.runtime.sendMessage({ type, payload }, (resp) => {
                    const lastErr = chrome.runtime.lastError;
                    if (lastErr) {
                        reject(new Error(lastErr.message || 'runtime error'));
                        return;
                    }
                    if (!resp || resp.success !== true) {
                        reject(new Error(resp?.error || 'db error'));
                        return;
                    }
                    resolve(resp as T);
                });
            } catch (e: any) {
                reject(e);
            }
        });
    }

    private parseListsFromHTML(html: string): ListPageItem[] {
        const items: ListPageItem[] = [];
        try {
            const doc = new DOMParser().parseFromString(html, 'text/html');
            const nodes = Array.from(doc.querySelectorAll('#lists li.list-item, li.list-item'));
            for (const li of nodes) {
                let id = '';
                const rawId = String((li as HTMLElement).id || '').trim();
                if (rawId.startsWith('list-')) {
                    id = rawId.slice('list-'.length).trim();
                }
                if (!id) {
                    const a = li.querySelector('a[href*="/lists/"]') as HTMLAnchorElement | null;
                    const href = a?.getAttribute('href') || '';
                    const m = href.match(/\/lists\/([^/?#]+)/);
                    if (m) id = String(m[1] || '').trim();
                }

                const name = String(
                    li.querySelector('.list-name')?.textContent ||
                    li.querySelector('.name')?.textContent ||
                    li.querySelector('a[title]')?.getAttribute('title') ||
                    li.querySelector('a')?.textContent ||
                    ''
                ).trim();
                const metaRaw = String(li.querySelector('.meta')?.textContent || li.textContent || '')
                    .replace(/\s+/g, ' ')
                    .replace(/，/g, ',')
                    .trim();

                let moviesCount: number | undefined;
                let clickedCount: number | undefined;

                const mc = metaRaw.match(/(\d+)\s*部影片/) || metaRaw.match(/(\d+)\s*(?:videos?|影片|部)/i);
                if (mc) moviesCount = Number(mc[1]);
                const cc = metaRaw.match(/點擊了\s*(\d+)\s*次/) || metaRaw.match(/(?:点击|點擊|clicks?)\s*(?:了)?\s*(\d+)\s*次?/i);
                if (cc) clickedCount = Number(cc[1]);
                if (!cc) {
                    const cc2 = metaRaw.match(/(\d+)\s*次/);
                    if (cc2) clickedCount = Number(cc2[1]);
                }

                if (id && name) {
                    items.push({ id, name, moviesCount, clickedCount });
                }
            }

            if (items.length > 0) {
                return items;
            }

            if (this.hasListsPageEmptyEvidenceIn(doc)) {
                return [];
            }
        } catch {
            return items;
        }
        return items;
    }

    /**
     * 清单页有没有正面写着"这一份里就是没有清单"。
     *
     * 这就是 `parseListsFromHTML` 原来内联着用的那组空态标记，一处定义两处用：
     * 解析时靠它把空页读成 0 条，`syncUserLists` 删存量前靠它判"这 0 条是不是账号真没有"。
     * 认不出来就算没有证据——与 `isEmptyCollectionConfirmedByPage` 同一口径：
     * 读不懂页面只能说明我们不懂这一页，不能当成用户没有收藏。
     */
    private hasListsPageEmptyEvidenceIn(doc: Document): boolean {
        const emptyHints = [
            '.lists-empty-tip',
            '.lists-empty',
            '.empty',
            '.empty-state',
            '.section-container .message',
            '.section-container .notification'
        ];
        return emptyHints.some((selector) => !!doc.querySelector(selector));
    }

    /** 清单页（`/users/lists`、`/users/favorite_lists`）正面写着没有清单吗。 */
    private listsPageDeclaresEmpty(html: string): boolean {
        try {
            if (!html || isCloudflareChallenge(html)) return false;
            return this.hasListsPageEmptyEvidenceIn(new DOMParser().parseFromString(html, 'text/html'));
        } catch (e) {
            logAsync('WARN', 'listsPageDeclaresEmpty 判空态出错，按没有证据处理', { error: String(e) });
            return false;
        }
    }

    private parseUrlVideoIdsFromListHTML(html: string): string[] {
        const ids: string[] = [];
        const seen = new Set<string>();
        const hrefRegex = /href="\/v\/([a-zA-Z0-9\-_]+)"(?![^>]*reviews)/g;
        let m: RegExpExecArray | null;
        while ((m = hrefRegex.exec(html)) !== null) {
            const urlId = m[1];
            if (urlId && !seen.has(urlId)) {
                seen.add(urlId);
                ids.push(urlId);
            }
        }
        return ids;
    }

    private async syncUserLists(
        userProfile: UserProfile,
        _config: SyncConfig,
        onProgress?: (progress: any) => void,
        abortSignal?: AbortSignal
    ): Promise<SyncResponseData> {
        const settings = await getSettings();
        const requestInterval = settings.dataSync.requestInterval * 1000;

        const origin = this.getOriginFromUrl(String(settings?.dataSync?.urls?.wantWatch || settings?.dataSync?.urls?.watchedVideos || 'https://javdb.com'));

        const now = Date.now();
        let syncedCount = 0;
        let skippedCount = 0;
        let errorCount = 0;
        let newRecords = 0;
        let updatedRecords = 0;

        await this.isIDBMigrated();
        const seenListIds = new Set<string>();

        const listRecords: ListRecord[] = [];
        const listIndex: Array<{ id: string; moviesCount?: number }> = [];

        // 这一型首页有没有正面写着"就是没有清单"。默认没有证据——与收藏那四型的 emptyConfirmed 同一口径。
        // 它是下面"接着上次跑"那一支敢不敢删存量的唯一依据（见 listsDeleteBlockers）。
        const firstPageEmptyEvidence: Record<'mine' | 'favorite', boolean> = { mine: false, favorite: false };
        // 这一型首页有没有真读到东西：读到了，"没出现的存量"才算被站点删掉了。
        const firstPageReadItems: Record<'mine' | 'favorite', boolean> = { mine: false, favorite: false };

        const fetchListIndex = async (type: 'mine' | 'favorite', baseUrl: string): Promise<void> => {
            for (let page = 1; page <= 50; page++) {
                if (abortSignal?.aborted) throw new SyncCancelledError('同步已取消');
                const url = `${baseUrl}?page=${page}`;
                const res = await this.fetchWithRetry(url, {
                    method: 'GET',
                    credentials: 'include'
                });
                if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
                const html = await res.text();
                const items = this.parseListsFromHTML(html);
                if (items.length === 0) {
                    if (page === 1) {
                        firstPageEmptyEvidence[type] = this.listsPageDeclaresEmpty(html);
                        logAsync('INFO', '清单首页为空', { type, url, emptyConfirmed: firstPageEmptyEvidence[type] });
                    }
                    break;
                }
                if (page === 1) {
                    firstPageReadItems[type] = true;
                }
                for (const it of items) {
                    if (seenListIds.has(it.id)) continue;
                    seenListIds.add(it.id);
                    listIndex.push({ id: it.id, moviesCount: it.moviesCount });
                    listRecords.push({
                        id: it.id,
                        name: it.name,
                        type,
                        source: 'javdb',
                        url: `${origin}/lists/${it.id}`,
                        moviesCount: it.moviesCount,
                        clickedCount: it.clickedCount,
                        createdAt: now,
                        updatedAt: now
                    });
                    
                    logAsync('INFO', `解析到清单: ${it.name}`, { 
                        id: it.id, 
                        type,
                        moviesCount: it.moviesCount,
                        clickedCount: it.clickedCount
                    });
                }

                onProgress?.({
                    percentage: 0,
                    message: `获取清单列表（${type === 'mine' ? '我的' : '收藏'}）第 ${page} 页...`,
                    stage: 'pages'
                });

                await this.delay(500);
            }
        };

        logAsync('INFO', '开始同步清单列表', { user: userProfile.username });
        await fetchListIndex('mine', `${origin}/users/lists`);
        await fetchListIndex('favorite', `${origin}/users/favorite_lists`);

        // === 预检查：比对本地和远程清单（只比对 JavDB 清单，本地清单不参与） ===
        let oldLists: ListRecord[] = [];
        try {
            const resp = await this.sendDbMessage<{ success: true; records: ListRecord[] }>('DB:LISTS_GET_ALL_NORMALIZED', {});
            oldLists = ((resp as any).records || []);
        } catch (e: any) {
            logAsync('WARN', '获取旧清单列表失败', { error: e?.message });
        }

        // 只对 JavDB 清单（mine/favorite）做增删比对，本地清单和 series/label 不受影响
        const oldJavdbLists = oldLists.filter(l => (!l.source || l.source === 'javdb') && l.type !== 'series' && l.type !== 'label');
        const oldListMap = new Map(oldJavdbLists.map(l => [l.id, l]));
        const newListMap = new Map(listRecords.map(l => [l.id, l]));

        // 分类清单
        const listsToAdd: ListRecord[] = [];      // 新增的清单
        const listsToUpdate: ListRecord[] = [];   // 已存在的清单
        const listsToDelete: ListRecord[] = [];   // 要删除的清单

        for (const newList of listRecords) {
            if (!oldListMap.has(newList.id)) {
                listsToAdd.push(newList);
            } else {
                listsToUpdate.push(newList);
            }
        }

        for (const oldList of oldJavdbLists) {
            if (!newListMap.has(oldList.id)) {
                listsToDelete.push(oldList);
            }
        }

        // 要删的每一型先过一遍证据：这一型的首页要么真读到过清单（没出现的那才算被站点删掉了），
        // 要么页面正面写着"就是没有清单"。两者都拿不出来 → 这一型的本机存量一条都不许动。
        // 12-08 取证的洞就在下面那句 `!_config.resumeFromProgress`：接着上次跑的这一趟不弹确认框，
        // 于是首页读到 0 条时，全部本机 JavDB 清单会不经任何人点头就被删掉、还级联清掉影片上的引用。
        // 非"接着上次跑"的那一趟不用拦：用户会在确认框里逐条看过要删什么，点了确认就是证据。
        const listsDeleteUnprovenTypes = (['mine', 'favorite'] as const)
            .filter(listType => !firstPageReadItems[listType] && !firstPageEmptyEvidence[listType]);
        const listsToDeleteGuarded = _config.resumeFromProgress
            ? listsToDelete.filter(oldList => !listsDeleteUnprovenTypes.includes(oldList.type as 'mine' | 'favorite'))
            : listsToDelete;
        const listsDeleteSkippedCount = listsToDelete.length - listsToDeleteGuarded.length;
        if (listsDeleteSkippedCount > 0) {
            logAsync('WARN', '接着上次跑的这一趟拿不出删除依据，本机这些清单原样留着', {
                blockedTypes: listsDeleteUnprovenTypes,
                wouldDelete: listsToDelete.length,
                kept: listsDeleteSkippedCount,
            });
        }

        // === 用户确认：显示变更详情 ===
        if (!_config.resumeFromProgress && (listsToAdd.length > 0 || listsToDelete.length > 0)) {
            const changeDetails = this.buildListChangeDetails(listsToAdd, listsToUpdate, listsToDelete);
            
            // 动态导入 confirmModal
            const { showConfirm } = await import('../components/confirmModal');
            
            const confirmed = await showConfirm({
                title: '清单同步确认',
                message: changeDetails,
                confirmText: '确认同步',
                cancelText: '取消',
                type: listsToDelete.length > 0 ? 'warning' : 'info',
                isHtml: true,
                className: 'list-sync-confirm-modal'
            });

            if (!confirmed) {
                logAsync('INFO', '用户取消了清单同步');
                return {
                    success: false,
                    syncedCount: 0,
                    skippedCount: 0,
                    errorCount: 0,
                    newRecords: 0,
                    updatedRecords: 0,
                    message: '用户取消了同步操作'
                };
            }
        }

        // === 执行清单更新（增量 upsert，保留本地清单） ===
        try {
            // 只删除已从 JavDB 移除的清单（source === 'javdb'），本地清单不受影响
            // 走的是 listsToDeleteGuarded：没证据那一型已经在这里被摘掉，不是在这里少删几条
            if (listsToDeleteGuarded.length > 0) {
                const javdbListsToDelete = listsToDeleteGuarded.filter(l => !l.source || l.source === 'javdb');
                logAsync('INFO', `准备删除 ${javdbListsToDelete.length} 个 JavDB 清单`, {
                    listIds: javdbListsToDelete.map(l => l.id)
                });
                for (const listToDelete of javdbListsToDelete) {
                    // 先级联清理所有视频中对该清单 ID 的引用
                    try {
                        await this.sendDbMessage('DB:VIEWED_BULK_PATCH_LIST', {
                            videoIds: 'all',
                            listId: listToDelete.id,
                            action: 'remove'
                        });
                    } catch (e: any) {
                        logAsync('WARN', '级联清理清单 listIds 失败', { listId: listToDelete.id, error: e?.message });
                    }
                    // 再删除清单记录
                    await this.sendDbMessage('DB:LISTS_DELETE', { id: listToDelete.id });
                }
            }

            // 写入所有 JavDB 清单（新增+更新）
            await this.sendDbMessage('DB:LISTS_BULK_PUT', { records: listRecords });

            logAsync('INFO', `清单列表已更新（增量）`, {
                added: listsToAdd.length,
                updated: listsToUpdate.length,
                deleted: listsToDelete.length,
                total: listRecords.length
            });
        } catch (e: any) {
            logAsync('WARN', '写入 lists 表失败（不阻断清单影片同步）', { error: e?.message });
        }

        if (listIndex.length === 0) {
            // 一条清单都没读到，又被拦下了删除：这一趟对本机什么都没做成，如实报没跑成。
            // 12-08 之前这里恒报 success:true +「没有找到任何清单」，同步记录于是把这一趟写成跑完了。
            if (listsDeleteSkippedCount > 0) {
                logAsync('WARN', '清单同步没跑成：读到 0 条又拿不出空态证据，本机已有的清单原样留着', {
                    kept: listsDeleteSkippedCount,
                });
                return {
                    success: false,
                    syncedCount: 0,
                    skippedCount: 0,
                    errorCount: 0,
                    newRecords: 0,
                    updatedRecords: 0,
                    message: '清单一个都没读到，又不能确定账号里真的没有，本机已有的清单没有动'
                };
            }
            return {
                success: true,
                syncedCount: 0,
                skippedCount: 0,
                errorCount: 0,
                newRecords: 0,
                updatedRecords: 0,
                message: '没有找到任何清单'
            };
        }

        // 轻量同步：只收集各清单的影片 URL ID，不拉取影片详情
        const syncedJavdbListIds = new Set(listIndex.map(l => l.id));
        const listToUrlIds = new Map<string, string[]>();

        let processedLists = 0;
        for (const li of listIndex) {
            if (abortSignal?.aborted) throw new SyncCancelledError('同步已取消');
            processedLists++;
            if ((li.moviesCount ?? 0) === 0) { listToUrlIds.set(li.id, []); continue; }

            const approxPages = Math.max(1, Math.ceil((li.moviesCount ?? 20) / 20));
            const urlIds: string[] = [];

            for (let page = 1; page <= approxPages; page++) {
                if (abortSignal?.aborted) throw new SyncCancelledError('同步已取消');
                onProgress?.({
                    percentage: 50 + Math.round((processedLists / listIndex.length) * 40),
                    message: `收集清单影片 ID：${processedLists}/${listIndex.length}（${li.id} 第${page}页）`,
                    stage: 'pages'
                });
                try {
                    const res = await this.fetchWithRetry(`${origin}/lists/${li.id}?page=${page}`, { method: 'GET', credentials: 'include' });
                    if (!res.ok) break;
                    const html = await res.text();
                    const pageIds = this.parseUrlVideoIdsFromListHTML(html);
                    if (pageIds.length === 0) break;
                    urlIds.push(...pageIds);
                } catch (e: any) { errorCount++; break; }
                if (page > 1) await this.delay(requestInterval);
            }
            listToUrlIds.set(li.id, urlIds);
            syncedCount += urlIds.length;
        }

        // 将 URL ID 与已入库影片匹配，更新 listIds（不创建新影片）
        try {
            onProgress?.({ percentage: 92, message: '更新已入库影片的清单关联...', stage: 'cleanup' });

            const allResp = await this.sendDbMessage<{ success: true; records: VideoRecord[] }>('DB:VIEWED_GET_ALL', {});
            const allRecords: VideoRecord[] = (allResp as any).records || [];

            // 构建 urlId → videoCode 反向索引
            const urlIdPattern = /\/v\/([a-zA-Z0-9_-]+)/;
            const urlIdToCode = new Map<string, string>();
            for (const r of allRecords) {
                const m = String(r.javdbUrl || '').match(urlIdPattern);
                if (m) urlIdToCode.set(m[1], r.id);
            }

            // 计算每个已入库影片应持有的 JavDB 清单 ID
            const videoToNewLists = new Map<string, Set<string>>();
            for (const [listId, urlIds] of listToUrlIds.entries()) {
                for (const urlId of urlIds) {
                    const code = urlIdToCode.get(urlId);
                    if (!code) continue;
                    if (!videoToNewLists.has(code)) videoToNewLists.set(code, new Set());
                    videoToNewLists.get(code)!.add(listId);
                }
            }

            // 只更新有变化的记录
            const toUpdate: VideoRecord[] = [];
            for (const record of allRecords) {
                const oldJavdb = new Set((record.listIds || []).filter(id => syncedJavdbListIds.has(id)));
                const newJavdb = videoToNewLists.get(record.id) || new Set<string>();
                const changed = oldJavdb.size !== newJavdb.size
                    || [...newJavdb].some(id => !oldJavdb.has(id))
                    || [...oldJavdb].some(id => !newJavdb.has(id));
                if (changed) {
                    const local = (record.listIds || []).filter(id => !syncedJavdbListIds.has(id));
                    record.listIds = [...local, ...Array.from(newJavdb)];
                    record.updatedAt = Date.now();
                    toUpdate.push(record);
                }
            }
            if (toUpdate.length > 0) {
                await this.sendDbMessage('DB:VIEWED_BULK_PUT', { records: toUpdate });
                updatedRecords = toUpdate.length;
                logAsync('INFO', `已更新 ${updatedRecords} 个影片的清单关联`);
            }
        } catch (e: any) {
            logAsync('WARN', '更新影片清单关联失败（不阻断同步）', { error: e?.message });
        }

        // 清单同步完成：只清清单自己的断点，不动已观看/想看
        await clearSyncProgress('lists', userProfile.email);
        logAsync('INFO', '清单同步完成，已清除清单断点');

        return {
            success: true,
            syncedCount,
            skippedCount,
            errorCount,
            newRecords,
            updatedRecords,
            message: `清单同步完成：${listIndex.length} 个清单，更新 ${updatedRecords} 个已入库影片的关联`
        };
    }
    /**
     * 构建清单变更详情HTML
     */
    private buildListChangeDetails(
        listsToAdd: ListRecord[],
        listsToUpdate: ListRecord[],
        listsToDelete: ListRecord[]
    ): string {
        const parts: string[] = [];
        const totalChanges = listsToAdd.length + listsToUpdate.length + listsToDelete.length;
        
        parts.push('<div class="list-sync-changes">');
        parts.push(`
            <div class="list-sync-summary">
                <span class="list-sync-summary-icon"><i class="fas fa-tasks"></i></span>
                <div>
                    <strong>即将同步 JavDB 清单变更</strong>
                    <span>共 ${totalChanges} 项清单变化，本地清单会保留。</span>
                </div>
            </div>
        `);
        
        if (listsToAdd.length > 0) {
            parts.push(`<div class="change-section add-section">`);
            parts.push(`
                <div class="change-section-header">
                    <span class="change-section-icon"><i class="fas fa-plus"></i></span>
                    <h4>新增清单</h4>
                    <span class="change-count">${listsToAdd.length}</span>
                </div>
            `);
            parts.push(`<ul class="list-items">`);
            for (const list of listsToAdd.slice(0, 5)) {
                parts.push(this.buildListChangeItem(list));
            }
            if (listsToAdd.length > 5) {
                parts.push(`<li class="list-item-more">还有 ${listsToAdd.length - 5} 个清单</li>`);
            }
            parts.push(`</ul></div>`);
        }
        
        if (listsToUpdate.length > 0) {
            parts.push(`<div class="change-section update-section">`);
            parts.push(`
                <div class="change-section-header">
                    <span class="change-section-icon"><i class="fas fa-sync-alt"></i></span>
                    <h4>更新清单</h4>
                    <span class="change-count">${listsToUpdate.length}</span>
                </div>
            `);
            parts.push(`<p class="change-section-note">刷新清单影片信息，并同步新增影片。</p>`);
            parts.push(`</div>`);
        }
        
        if (listsToDelete.length > 0) {
            parts.push(`<div class="change-section delete-section">`);
            parts.push(`
                <div class="change-section-header">
                    <span class="change-section-icon"><i class="fas fa-trash-alt"></i></span>
                    <h4>删除清单</h4>
                    <span class="change-count">${listsToDelete.length}</span>
                </div>
            `);
            parts.push(`<ul class="list-items">`);
            for (const list of listsToDelete.slice(0, 5)) {
                parts.push(this.buildListChangeItem(list));
            }
            if (listsToDelete.length > 5) {
                parts.push(`<li class="list-item-more">还有 ${listsToDelete.length - 5} 个清单</li>`);
            }
            parts.push(`</ul>`);
            parts.push(`<p class="warning-text"><i class="fas fa-exclamation-triangle"></i> 删除清单下的影片会移除清单关联。</p>`);
            parts.push(`</div>`);
        }
        
        parts.push('</div>');
        
        return parts.join('');
    }

    private buildListChangeItem(list: ListRecord): string {
        const count = list.moviesCount ?? 0;
        return `
            <li>
                <span class="list-item-name">${this.escapeHtml(list.name)}</span>
                <span class="list-item-count">${count} 部</span>
            </li>
        `;
    }

    /**
     * HTML转义
     */
    private escapeHtml(text: string): string {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    /**
     * 通知UI已获取影片
     */
    private notifyVideoFetched(videoNumber: number, videoTitle: string, isSuccess: boolean): void {
        try {
            // 发送自定义事件到UI
            const event = new CustomEvent('video-fetched', {
                detail: { videoNumber, videoTitle, isSuccess }
            });
            document.dispatchEvent(event);
        } catch (error: any) {
            // 忽略错误，不影响同步流程
        }
    }

    // ----------------------------------------------------------------
    //  系列收藏同步
    // ----------------------------------------------------------------
    private async syncUserSeries(
        userProfile: UserProfile,
        onProgress?: (progress: any) => void,
        abortSignal?: AbortSignal
    ): Promise<SyncResponseData> {
        const settings = await getSettings();
        const origin = this.getOriginFromUrl(
            String(settings?.dataSync?.urls?.wantWatch || settings?.dataSync?.urls?.watchedVideos || 'https://javdb.com')
        );
        const requestInterval = (settings.dataSync.requestInterval ?? 1) * 1000;
        const now = Date.now();
        const records: ListRecord[] = [];
        const seen = new Set<string>();

        onProgress?.({ percentage: 0, message: '准备同步收藏系列...', stage: 'preparing' });

        // 整替遇到空结果时唯一能用的挡箭牌：首页正面写着"这一型没有收藏"。默认没有证据。
        let emptyConfirmed = false;
        // 第二个挡箭牌（12-08 取证）：这一趟的条目只要有一条来自整页锚点回退，整趟就不算整替的证据
        let fallbackUsed = false;

        for (let page = 1; page <= 50; page++) {
            if (abortSignal?.aborted) throw new SyncCancelledError('同步已取消');
            const url = `${origin}/users/collection_series?page=${page}`;
            onProgress?.({ percentage: Math.min(90, page * 10), message: `正在获取系列第 ${page} 页...`, stage: 'pages' });
            const res = await this.fetchWithRetry(url, { method: 'GET', credentials: 'include' });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const html = await res.text();
            const read = this.parseCollectionItemsWithProvenance(html, 'series');
            const items = read.items;
            if (read.viaFallback) fallbackUsed = true;
            if (items.length === 0) {
                // 只有首页解析为空才需要判证据：第 2 页起为空只是"翻页翻到底了"，本机结果并不为空
                if (page === 1) emptyConfirmed = this.isEmptyCollectionConfirmedByPage(html, 'series');
                break;
            }
            for (const it of items) {
                if (seen.has(it.id)) continue;
                seen.add(it.id);
                records.push(normalizeCollectionRecord({
                    id: it.id,
                    externalId: it.id,
                    name: it.name,
                    type: 'series',
                    source: 'javdb',
                    url: `${origin}/series/${it.id}`,
                    moviesCount: it.moviesCount,
                    createdAt: now,
                    updatedAt: now
                }));
            }
            if (page > 1) await this.delay(requestInterval);
        }

        const replaced = await this.replaceCollectionListRecords('series', records, emptyConfirmed, fallbackUsed);
        if (!replaced.applied) {
            // 空结果保护挡下了这一趟：本机这一型收藏一条没动，如实报没跑成，不许记成跑完 0 个
            logAsync('WARN', `系列收藏同步没跑成：读到 0 条又拿不出空态证据，本机已有的收藏原样留着`, { user: userProfile.username });
            return { success: false, syncedCount: 0, skippedCount: 0, errorCount: 0, newRecords: 0, updatedRecords: 0, message: replaced.guardText };
        }

        onProgress?.({ percentage: 100, message: '系列同步完成', stage: 'complete' });
        logAsync('INFO', `系列收藏同步完成：${records.length} 个`, { user: userProfile.username });
        return { success: true, syncedCount: records.length, skippedCount: 0, errorCount: 0, newRecords: records.length, updatedRecords: 0, message: `系列同步完成：共 ${records.length} 个` };
    }

    // ----------------------------------------------------------------
    //  番号收藏同步
    // ----------------------------------------------------------------
    private async syncUserLabels(
        userProfile: UserProfile,
        onProgress?: (progress: any) => void,
        abortSignal?: AbortSignal
    ): Promise<SyncResponseData> {
        const settings = await getSettings();
        const origin = this.getOriginFromUrl(
            String(settings?.dataSync?.urls?.wantWatch || settings?.dataSync?.urls?.watchedVideos || 'https://javdb.com')
        );
        const requestInterval = (settings.dataSync.requestInterval ?? 1) * 1000;
        const now = Date.now();
        const records: ListRecord[] = [];
        const seen = new Set<string>();

        onProgress?.({ percentage: 0, message: '准备同步收藏番号...', stage: 'preparing' });

        // 整替遇到空结果时唯一能用的挡箭牌：首页正面写着"这一型没有收藏"。默认没有证据。
        let emptyConfirmed = false;
        // 第二个挡箭牌（12-08 取证）：这一趟的条目只要有一条来自整页锚点回退，整趟就不算整替的证据
        let fallbackUsed = false;

        for (let page = 1; page <= 50; page++) {
            if (abortSignal?.aborted) throw new SyncCancelledError('同步已取消');
            const url = `${origin}/users/collection_codes?page=${page}`;
            onProgress?.({ percentage: Math.min(90, page * 10), message: `正在获取番号第 ${page} 页...`, stage: 'pages' });
            const res = await this.fetchWithRetry(url, { method: 'GET', credentials: 'include' });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const html = await res.text();
            const read = this.parseCollectionItemsWithProvenance(html, 'labels');
            const items = read.items;
            if (read.viaFallback) fallbackUsed = true;
            if (items.length === 0) {
                // 只有首页解析为空才需要判证据：第 2 页起为空只是"翻页翻到底了"，本机结果并不为空
                if (page === 1) emptyConfirmed = this.isEmptyCollectionConfirmedByPage(html, 'labels');
                break;
            }
            for (const it of items) {
                if (seen.has(it.id)) continue;
                seen.add(it.id);
                records.push(normalizeCollectionRecord({
                    id: it.id,
                    externalId: it.id,
                    name: it.name,
                    type: 'label',
                    source: 'javdb',
                    url: `${origin}/video_codes/${it.id}`,
                    moviesCount: it.moviesCount,
                    createdAt: now,
                    updatedAt: now
                }));
            }
            if (page > 1) await this.delay(requestInterval);
        }

        const replaced = await this.replaceCollectionListRecords('label', records, emptyConfirmed, fallbackUsed);
        if (!replaced.applied) {
            // 空结果保护挡下了这一趟：本机这一型收藏一条没动，如实报没跑成，不许记成跑完 0 个
            logAsync('WARN', `番号收藏同步没跑成：读到 0 条又拿不出空态证据，本机已有的收藏原样留着`, { user: userProfile.username });
            return { success: false, syncedCount: 0, skippedCount: 0, errorCount: 0, newRecords: 0, updatedRecords: 0, message: replaced.guardText };
        }

        onProgress?.({ percentage: 100, message: '番号同步完成', stage: 'complete' });
        logAsync('INFO', `番号收藏同步完成：${records.length} 个`, { user: userProfile.username });
        return { success: true, syncedCount: records.length, skippedCount: 0, errorCount: 0, newRecords: records.length, updatedRecords: 0, message: `番号同步完成：共 ${records.length} 个` };
    }

    // ----------------------------------------------------------------
    //  片商收藏同步
    // ----------------------------------------------------------------
    private async syncUserMakers(
        userProfile: UserProfile,
        onProgress?: (progress: any) => void,
        abortSignal?: AbortSignal
    ): Promise<SyncResponseData> {
        const settings = await getSettings();
        const origin = this.getOriginFromUrl(
            String(settings?.dataSync?.urls?.wantWatch || settings?.dataSync?.urls?.watchedVideos || 'https://javdb.com')
        );
        const requestInterval = (settings.dataSync.requestInterval ?? 1) * 1000;
        const now = Date.now();
        const records: ListRecord[] = [];
        const seen = new Set<string>();

        onProgress?.({ percentage: 0, message: '准备同步收藏片商...', stage: 'preparing' });

        // 整替遇到空结果时唯一能用的挡箭牌：首页正面写着"这一型没有收藏"。默认没有证据。
        let emptyConfirmed = false;
        // 第二个挡箭牌（12-08 取证）：这一趟的条目只要有一条来自整页锚点回退，整趟就不算整替的证据
        let fallbackUsed = false;

        let lastPage: number | null = null;
        for (let page = 1; page <= 50; page++) {
            if (abortSignal?.aborted) throw new SyncCancelledError('同步已取消');
            if (lastPage !== null && page > lastPage) break; // 末页已取完，不多取越界页
            const url = `${origin}/users/collection_makers?page=${page}`;
            onProgress?.({ percentage: Math.min(90, page * 10), message: `正在获取片商第 ${page} 页...`, stage: 'pages' });
            const res = await this.fetchWithRetry(url, { method: 'GET', credentials: 'include' });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const html = await res.text();
            const read = this.parseCollectionItemsWithProvenance(html, 'makers');
            const items = read.items;
            if (read.viaFallback) fallbackUsed = true;
            if (items.length === 0) {
                // 只有首页解析为空才需要判证据：第 2 页起为空只是"翻页翻到底了"，本机结果并不为空
                if (page === 1) emptyConfirmed = this.isEmptyCollectionConfirmedByPage(html, 'makers');
                break;
            }
            const pageLast = this.parseCollectionContainerLastPage(html, 'makers');
            if (pageLast !== null) lastPage = pageLast;
            let added = 0;
            for (const it of items) {
                if (seen.has(it.id)) continue;
                seen.add(it.id);
                added++;
                records.push(normalizeCollectionRecord({
                    id: it.id,
                    externalId: it.id,
                    name: it.name,
                    type: 'maker',
                    source: 'javdb',
                    url: `${origin}/makers/${it.id}`,
                    moviesCount: it.moviesCount,
                    createdAt: now,
                    updatedAt: now
                }));
            }
            if (added === 0) break; // 本页条目全部已见（重复页）→ 终止
            if (lastPage !== null && page >= lastPage) break; // 本页即末页
            if (page > 1) await this.delay(requestInterval);
        }

        const replaced = await this.replaceCollectionListRecords('maker', records, emptyConfirmed, fallbackUsed);
        if (!replaced.applied) {
            // 空结果保护挡下了这一趟：本机这一型收藏一条没动，如实报没跑成，不许记成跑完 0 个
            logAsync('WARN', `片商收藏同步没跑成：读到 0 条又拿不出空态证据，本机已有的收藏原样留着`, { user: userProfile.username });
            return { success: false, syncedCount: 0, skippedCount: 0, errorCount: 0, newRecords: 0, updatedRecords: 0, message: replaced.guardText };
        }

        onProgress?.({ percentage: 100, message: '片商同步完成', stage: 'complete' });
        logAsync('INFO', `片商收藏同步完成：${records.length} 个`, { user: userProfile.username });
        return { success: true, syncedCount: records.length, skippedCount: 0, errorCount: 0, newRecords: records.length, updatedRecords: 0, message: `片商同步完成：共 ${records.length} 个` };
    }

    // ----------------------------------------------------------------
    //  導演收藏同步
    // ----------------------------------------------------------------
    private async syncUserDirectors(
        userProfile: UserProfile,
        onProgress?: (progress: any) => void,
        abortSignal?: AbortSignal
    ): Promise<SyncResponseData> {
        const settings = await getSettings();
        const origin = this.getOriginFromUrl(
            String(settings?.dataSync?.urls?.wantWatch || settings?.dataSync?.urls?.watchedVideos || 'https://javdb.com')
        );
        const requestInterval = (settings.dataSync.requestInterval ?? 1) * 1000;
        const now = Date.now();
        const records: ListRecord[] = [];
        const seen = new Set<string>();

        onProgress?.({ percentage: 0, message: '准备同步收藏導演...', stage: 'preparing' });

        // 整替遇到空结果时唯一能用的挡箭牌：首页正面写着"这一型没有收藏"。默认没有证据。
        let emptyConfirmed = false;
        // 第二个挡箭牌（12-08 取证）：这一趟的条目只要有一条来自整页锚点回退，整趟就不算整替的证据
        let fallbackUsed = false;

        let lastPage: number | null = null;
        for (let page = 1; page <= 50; page++) {
            if (abortSignal?.aborted) throw new SyncCancelledError('同步已取消');
            if (lastPage !== null && page > lastPage) break; // 末页已取完，不多取越界页
            const url = `${origin}/users/collection_directors?page=${page}`;
            onProgress?.({ percentage: Math.min(90, page * 10), message: `正在获取導演第 ${page} 页...`, stage: 'pages' });
            const res = await this.fetchWithRetry(url, { method: 'GET', credentials: 'include' });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const html = await res.text();
            const read = this.parseCollectionItemsWithProvenance(html, 'directors');
            const items = read.items;
            if (read.viaFallback) fallbackUsed = true;
            if (items.length === 0) {
                // 只有首页解析为空才需要判证据：第 2 页起为空只是"翻页翻到底了"，本机结果并不为空
                if (page === 1) emptyConfirmed = this.isEmptyCollectionConfirmedByPage(html, 'directors');
                break;
            }
            const pageLast = this.parseCollectionContainerLastPage(html, 'directors');
            if (pageLast !== null) lastPage = pageLast;
            let added = 0;
            for (const it of items) {
                if (seen.has(it.id)) continue;
                seen.add(it.id);
                added++;
                records.push(normalizeCollectionRecord({
                    id: it.id,
                    externalId: it.id,
                    name: it.name,
                    type: 'director',
                    source: 'javdb',
                    url: `${origin}/directors/${it.id}`,
                    moviesCount: it.moviesCount,
                    createdAt: now,
                    updatedAt: now
                }));
            }
            if (added === 0) break; // 本页条目全部已见（重复页）→ 终止
            if (lastPage !== null && page >= lastPage) break; // 本页即末页
            if (page > 1) await this.delay(requestInterval);
        }

        const replaced = await this.replaceCollectionListRecords('director', records, emptyConfirmed, fallbackUsed);
        if (!replaced.applied) {
            // 空结果保护挡下了这一趟：本机这一型收藏一条没动，如实报没跑成，不许记成跑完 0 个
            logAsync('WARN', `導演收藏同步没跑成：读到 0 条又拿不出空态证据，本机已有的收藏原样留着`, { user: userProfile.username });
            return { success: false, syncedCount: 0, skippedCount: 0, errorCount: 0, newRecords: 0, updatedRecords: 0, message: replaced.guardText };
        }

        onProgress?.({ percentage: 100, message: '導演同步完成', stage: 'complete' });
        logAsync('INFO', `導演收藏同步完成：${records.length} 个`, { user: userProfile.username });
        return { success: true, syncedCount: records.length, skippedCount: 0, errorCount: 0, newRecords: records.length, updatedRecords: 0, message: `導演同步完成：共 ${records.length} 个` };
    }

    /**
     * 用这一趟读到的结果整替本机某一型收藏。
     *
     * 整替 = 新结果里没有的存量一律删掉，所以"读到 0 条"是最危险的一种结果：
     * 它既可能是账号里真的空了，也可能是页面改版、被挡、登录掉了导致一条都没解析出来 ——
     * 后者一旦当成前者，本机这一型收藏就被整型抹掉（10-06 真机事故：makers reqs=1 / 共 0 个 → 清零）。
     * 因此 0 条必须有 `emptyConfirmed`（首页正面写着"这一型没有收藏"）才允许删；
     * 拿不出证据就一条都不动，把"没跑成"与原因交回调用方说给用户听。
     */
    private async replaceCollectionListRecords(
        type: CollectionListType,
        records: ListRecord[],
        emptyConfirmed: boolean,
        /**
         * 这一趟的条目里有没有出自整页锚点回退的（12-08 取证加的第二个条件）。
         *
         * 空结果保护原本只拦"读到 0 条"：非 0 一律放行整替。可容器缺失时那一整页锚点扫描
         * 读回来的是导航骨架（`/series/uncensored` 这类），条数非 0、内容全是垃圾——
         * 拿它整替，本机真收藏照样被抹光。所以**回退读来的不算证据**，非 0 也不许整替。
         * 注意这里没有关掉回退本身：解析照旧、`parseCollectionItemsFromHTML` 的返回形状一字未动，
         * 改的只是"这算不算能删存量的一次读"。
         */
        fallbackUsed = false
    ): Promise<CollectionReplaceOutcome> {
        const normalizedRecords = records.map(record => normalizeCollectionRecord(record));
        const rawExisting = await this.sendDbMessage<{ success: true; records: ListRecord[] }>('DB:LISTS_GET_ALL', {});
        const existingRecords: ListRecord[] = ((rawExisting as any).records || []).filter((record: ListRecord) => record.type === type);

        if (normalizedRecords.length === 0 && !emptyConfirmed) {
            const guardText = collectionEmptyGuardText(type);
            logAsync('WARN', '收藏整替遇空结果且没有空态证据，本机这一型收藏原样保留', {
                type,
                existingCount: existingRecords.length
            });
            return { applied: false, guardText };
        }

        if (fallbackUsed) {
            const guardText = collectionFallbackGuardText(type);
            logAsync('WARN', '收藏整替的条目来自整页锚点回退（这一型的容器没给出来），不算证据，本机这一型收藏原样保留', {
                type,
                fallbackCount: normalizedRecords.length,
                existingCount: existingRecords.length
            });
            return { applied: false, guardText };
        }

        // 对账迁移：旧裸 ID 镜像按 externalId/url 匹配新前缀实体，字段并集合并后删旧；未命中保留并留痕
        const { finalRecords, deleteIds, keptBareMirrors } = reconcileCollectionListRecords(type, normalizedRecords, existingRecords);

        for (const id of deleteIds) {
            await this.sendDbMessage('DB:LISTS_DELETE', { id });
        }
        for (const kept of keptBareMirrors) {
            logAsync('WARN', '收藏全量同步：旧裸 ID 镜像未匹配到新前缀实体，保留待人工处理', { type, rawId: kept.rawId, externalId: kept.externalId });
        }

        if (finalRecords.length > 0) {
            await this.sendDbMessage('DB:LISTS_BULK_PUT', { records: finalRecords });
        }
        return { applied: true, guardText: '' };
    }

    /**
     * 首页有没有正面写着"这一型收藏确实一份都没有"。
     *
     * 认的是真机锁定的空态形状（2026-10-06，10-06-mk-dir-sync-pagination 的 recon2-results.json：
     * 空收藏账号四型页面的容器里都只有 1 枚 `.box`，盒里写着「暫無內容」），四条都要成立：
     *  1. 不是人机验证页；
     *  2. 这一型的容器在（`#series` / `#codes` / `#makers` / `#directors`）；
     *  3. 容器里有 `.box`（容器在但空壳 = 结构漂移，不算）；
     *  4. 容器里的字正面说了"没有内容"。
     * 任一条不成立就回 false：容器整个不见了、被踢回登录页、链接换了写法、空态换了说法，
     * 这些都只能说明"这一页我们读不懂"，不能当成"用户没有收藏"——判不准就不清空。
     */
    private isEmptyCollectionConfirmedByPage(html: string, mode: CollectionPageMode): boolean {
        try {
            if (!html || isCloudflareChallenge(html)) return false;
            const doc = new DOMParser().parseFromString(html, 'text/html');
            const section = doc.querySelector(COLLECTION_SECTION_IDS[mode]);
            if (!section) return false;
            if (section.querySelectorAll('.box').length === 0) return false;
            if (!COLLECTION_EMPTY_MARKERS.test(String(section.textContent || ''))) return false;
            // 走到这里页面自己写了"没有内容"；再确认一遍确实一条实体都读不出来
            return this.parseCollectionItemsFromHTML(html, mode).length === 0;
        } catch (e) {
            logAsync('WARN', `isEmptyCollectionConfirmedByPage(${mode}) 判空态出错，按没有证据处理`, { error: String(e) });
            return false;
        }
    }

    // ----------------------------------------------------------------
    //  系列 / 番号 / 片商 / 導演页面 HTML 解析器
    // ----------------------------------------------------------------
    private parseCollectionItemsFromHTML(
        html: string,
        mode: 'series' | 'labels' | 'makers' | 'directors'
    ): Array<{ id: string; name: string; moviesCount?: number }> {
        return this.parseCollectionItemsWithProvenance(html, mode).items;
    }

    /**
     * 与 `parseCollectionItemsFromHTML` 同一个解析器，只多带一个出处标记。
     *
     * `viaFallback=true` 的意思是：这一型锁定的容器（`COLLECTION_SECTION_IDS[mode]`）一条都没给出来，
     * 读来的东西全部出自整页 `/series/`、`/video_codes/` 锚点扫描——那里面混着页面骨架
     * （`/series/uncensored` 这类恒在的导航链接），条数非 0 却根本不是用户的收藏。
     * 12-08 取证（合成漂移页）走的正是这条支路：删掉 2 条真收藏、写进 2 条骨架垃圾，
     * 还报「系列同步完成：共 2 个」。调用方把它当作"这一趟不算证据"的第二个条件，
     * 见 `replaceCollectionListRecords` 的 `fallbackUsed`。
     */
    private parseCollectionItemsWithProvenance(
        html: string,
        mode: 'series' | 'labels' | 'makers' | 'directors'
    ): { items: Array<{ id: string; name: string; moviesCount?: number }>; viaFallback: boolean } {
        const items: Array<{ id: string; name: string; moviesCount?: number }> = [];
        try {
            const doc = new DOMParser().parseFromString(html, 'text/html');
            const hrefPattern =
                mode === 'series'
                    ? /\/series\/([^/?#]+)/
                    : mode === 'makers'
                        ? /\/makers\/([^/?#]+)/
                        : mode === 'directors'
                            ? /\/directors\/([^/?#]+)/
                            : /\/video_codes\/([^/?#]+)/;
            // series IDs are JavDB internal (e.g. "eb7x"), labels are code prefixes (e.g. "MISM"),
            // makers/directors are JavDB internal IDs (e.g. "AEO") kept as-is (no case folding)
            const normalizeId = (raw: string) => (mode === 'labels' ? raw.trim().toUpperCase() : raw.trim());

            // Primary: #series .box (series-eb7x) or #codes .box (code-MISM);
            // makers/directors 真机锁定结构（2026-10-06，10-06-mk-dir-sync-pagination）：
            // 容器 = div#makers / div#directors（.section-container），条目 = 容器内 .box（id=makers-*/directors-* 或盒内锚点 href）；
            // 空态 = 容器内仅一个无实体链接的 .box；容器外（顶部导航）恒有 /makers/uncensored 等带 ID 段骨架链接 →
            // makers/directors 永不整页回退（fail-closed），防骨架垃圾经 replaceCollectionListRecords 整替入 DB
            // 容器表与"确实为空"的判据同源（COLLECTION_SECTION_IDS），免得两边各认一套容器
            const sectionSel = COLLECTION_SECTION_IDS[mode];
            const idPrefix =
                mode === 'series' ? 'series-'
                : mode === 'labels' ? 'code-'
                : mode === 'makers' ? 'makers-'
                : mode === 'directors' ? 'directors-'
                : '';
            const containerScoped = mode === 'makers' || mode === 'directors';
            if (sectionSel) {
                const section = doc.querySelector(sectionSel);
                const boxes = section ? section.querySelectorAll('.box') : [];
                if (boxes.length > 0) {
                    for (const box of Array.from(boxes)) {
                        let id = box.id?.startsWith(idPrefix) ? normalizeId(box.id.slice(idPrefix.length)) : '';
                        if (!id) {
                            const a = box.querySelector('a') as HTMLAnchorElement | null;
                            const m = (a?.getAttribute('href') || '').match(hrefPattern);
                            if (!m) continue;
                            id = normalizeId(m[1]);
                        }
                        if (!id) continue;
                        const name = String(box.querySelector('strong')?.textContent || id).trim();
                        const spanText = box.querySelector('a > span')?.textContent || '';
                        const mc = spanText.match(/(\d+)/);
                        items.push({ id, name, moviesCount: mc ? Number(mc[1]) : undefined });
                    }
                    // series/labels：primary 命中即返回（既有行为零改动）
                    // makers/directors：空态页容器内仅空态 box（无实体链接）→ items 空集，直接返回，不整页回退
                    // 容器给出来的东西才算证据，viaFallback=false
                    return { items, viaFallback: false };
                }
                if (containerScoped) {
                    logAsync('WARN', `parseCollectionItemsFromHTML(${mode}) 容器 ${sectionSel} 无可解析 .box（结构漂移），fail-closed 返回空集，不整页回退`, {});
                    return { items, viaFallback: false };
                }
            }

            // Fallback: traverse anchor hrefs
            // 走到这里说明这一型的容器一条都没给出来：读到的条数非 0 也只是页面骨架里的链接，
            // 标成 viaFallback 交调用方判，不许拿它整替本机收藏（12-08 取证的那条支路）
            const fallbackHref =
                mode === 'series' ? '/series/' : mode === 'labels' ? '/video_codes/' : mode === 'makers' ? '/makers/' : '/directors/';
            const anchors = doc.querySelectorAll(`a[href*="${fallbackHref}"]`);
            for (const a of Array.from(anchors)) {
                const href = (a as HTMLAnchorElement).getAttribute('href') || '';
                const m = href.match(hrefPattern);
                if (!m) continue;
                const id = normalizeId(m[1]);
                const name = String(a.getAttribute('title') || a.textContent || id).trim();
                if (id) items.push({ id, name });
            }
            return { items, viaFallback: items.length > 0 };
        } catch (e) {
            logAsync('WARN', `parseCollectionItemsFromHTML(${mode}) 解析出错`, { error: String(e) });
        }
        return { items, viaFallback: false };
    }

    /**
     * 解析收藏页（makers/directors）的末页页码（容器内分页）
     * 范围限定集合容器区（.user-container，兜底 #makers/#directors）：越界页 navbar 分页会回显请求页码，
     * 整页扫描会被骗 → 永不整页扫。范围内无 page= 链接（单页收藏）→ null（由空态页自然终止）。
     */
    private parseCollectionContainerLastPage(html: string, mode: 'makers' | 'directors'): number | null {
        try {
            const doc = new DOMParser().parseFromString(html, 'text/html');
            const scope = doc.querySelector('.user-container') || doc.getElementById(mode);
            if (!scope) return null;
            let maxPage: number | null = null;
            for (const a of Array.from(scope.querySelectorAll('a'))) {
                const m = ((a as HTMLAnchorElement).getAttribute('href') || '').match(/[?&]page=(\d+)/);
                if (m) {
                    const n = Number(m[1]);
                    if (maxPage === null || n > maxPage) maxPage = n;
                }
            }
            return maxPage;
        } catch (e) {
            logAsync('WARN', `parseCollectionContainerLastPage(${mode}) 解析出错`, { error: String(e) });
            return null;
        }
    }
}

// 单例实例
let apiClientInstance: ApiClient | null = null;

/**
 * 获取API客户端实例
 */
export function getApiClient(): ApiClient {
    if (!apiClientInstance) {
        apiClientInstance = new ApiClient();
    }
    return apiClientInstance;
}

/**
 * 重置API客户端实例
 */
export function resetApiClient(): void {
    apiClientInstance = null;
}
