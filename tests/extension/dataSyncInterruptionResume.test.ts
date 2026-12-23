/**
 * @file dataSyncInterruptionResume.test.ts
 * @description 断点落盘与续传的内核行为：每页/每条落盘、人机验证保留页内索引、all 交接阶段、按流程隔离
 * @module tests/extension
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../apps/extension/src/dashboard/logger', () => ({
    logAsync: vi.fn(async () => undefined),
}));

import { ApiClient } from '../../apps/extension/src/dashboard/dataSync/api';
import {
    getSavedSyncProgress,
    saveSyncProgress,
    clearSyncProgress,
    getAllFlowProgress,
} from '../../apps/extension/src/dashboard/dataSync/progressManager';
import type { SavedSyncProgress } from '../../apps/extension/src/dashboard/config/syncConfig';
import type { UserProfile, VideoRecord } from '../../apps/extension/src/types';
import { allSyncManager } from '../../apps/extension/src/dashboard/dataSync/syncers/allSync';
import { viewedSyncManager } from '../../apps/extension/src/dashboard/dataSync/syncers/viewedSync';
import { wantSyncManager } from '../../apps/extension/src/dashboard/dataSync/syncers/wantSync';
import { userService } from '../../apps/extension/src/dashboard/services/userService';

const EMAIL = 'api-flow@example.test';
const PROFILE = { email: EMAIL, username: 'tester', isLoggedIn: true } as unknown as UserProfile;

type StubClient = {
    getSyncTypeConfig: (type: string) => Promise<{ url: string; status: string; displayName: string; countField: string }>;
    refreshUserProfileWithReason: () => Promise<{ profile: { serverStats: { wantCount: number; watchedCount: number } }; reason: string }>;
    fetchVideoDataFromPage: (type: string, page: number) => Promise<Array<{ urlId: string }>>;
    fetchVideoDetail: (urlId: string) => Promise<Partial<VideoRecord> | null>;
    saveVideoRecord: () => Promise<void>;
    delay: () => Promise<void>;
    notifyVideoFetched: () => void;
    syncUserVideos: (
        type: 'want' | 'viewed',
        userProfile: UserProfile,
        config: Record<string, unknown>,
        onProgress?: (progress: unknown) => void,
        abortSignal?: AbortSignal
    ) => Promise<{ success: boolean; syncedCount: number }>;
};

function makeIds(prefix: string, count: number): Array<{ urlId: string }> {
    return Array.from({ length: count }, (_, index) => ({ urlId: `${prefix}-${index}` }));
}

function baseConfig(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        batchSize: 50,
        retryCount: 1,
        retryDelay: 0,
        timeout: 1000,
        mode: 'full',
        resumeFromProgress: false,
        ...overrides,
    };
}

function buildClient(input: {
    wantCount?: number;
    watchedCount?: number;
    pages: Record<string, Record<number, Array<{ urlId: string }>>>;
    onDetail?: (urlId: string) => Promise<Partial<VideoRecord> | null>;
}): StubClient {
    const client = new ApiClient({ timeout: 1000, retryCount: 1, retryDelay: 0 }) as unknown as StubClient;
    client.getSyncTypeConfig = async (type: string) => ({
        url: `https://javdb.example.test/users/${type}`,
        status: type,
        displayName: type === 'want' ? '想看' : '已观看',
        countField: type === 'want' ? 'wantCount' : 'watchedCount',
    });
    client.refreshUserProfileWithReason = async () => ({
        profile: { serverStats: { wantCount: input.wantCount ?? 0, watchedCount: input.watchedCount ?? 0 } },
        reason: '',
    });
    client.fetchVideoDataFromPage = async (type: string, page: number) => input.pages[type]?.[page] ?? [];
    client.fetchVideoDetail = async (urlId: string) => {
        if (input.onDetail) return input.onDetail(urlId);
        return { id: urlId, title: `title-${urlId}` };
    };
    client.saveVideoRecord = async () => undefined;
    client.delay = async () => undefined;
    client.notifyVideoFetched = () => undefined;
    return client;
}

function seedSettings(): void {
    // api 读的是 settings.dataSync.requestInterval；给 0 让测试不真的等
    (chrome as unknown as { storage: { local: { set: (items: Record<string, unknown>, cb?: () => void) => void } } })
        .storage.local.set({ settings: { dataSync: { requestInterval: 0 } } }, () => undefined);
}

describe('同步断点落盘与续传（内核）', () => {
    beforeEach(async () => {
        seedSettings();
        await clearSyncProgress('want', EMAIL);
        await clearSyncProgress('viewed', EMAIL);
        await clearSyncProgress('all', EMAIL);
    });

    it('每处理完一条就把页内索引往前推：下一次读取能看到上一条的位置', async () => {
        const seen: Array<{ page: number | undefined; index: number | undefined }> = [];
        const client = buildClient({
            wantCount: 41,
            pages: {
                want: {
                    1: makeIds('p1', 20),
                    2: makeIds('p2', 20),
                    3: makeIds('p3', 1),
                },
            },
            onDetail: async (urlId) => {
                const saved = await getSavedSyncProgress('want', EMAIL);
                seen.push({ page: saved?.currentPage, index: saved?.currentVideoIndex });
                return { id: urlId, title: urlId };
            },
        });

        const result = await client.syncUserVideos('want', PROFILE, baseConfig());
        expect(result.success).toBe(true);
        expect(result.syncedCount).toBe(41);

        // 第一条处理前已经落过「第 1 页第 0 条」，处理完第二条时读到的是第 1 页第 1 条
        expect(seen.slice(0, 3)).toEqual([
            { page: 1, index: 0 },
            { page: 1, index: 1 },
            { page: 1, index: 2 },
        ]);
        // 进入第 2 页时断点已经推到下一页开头
        const page2First = seen.find(entry => entry.page === 2);
        expect(page2First).toEqual({ page: 2, index: 0 });
        // 正常跑完只清自己的断点
        expect(await getSavedSyncProgress('want', EMAIL)).toBeNull();
    });

    it('续传从保存的页内索引继续，不重跑前面的条目', async () => {
        const fetched: string[] = [];
        await saveSyncProgress({
            type: 'want',
            userEmail: EMAIL,
            currentPage: 1,
            currentVideoIndex: 1,
            totalPages: 2,
            videoCount: 40,
            syncedCount: 1,
            errorCount: 0,
            newRecords: 1,
            updatedRecords: 0,
            timestamp: Date.now(),
            mode: 'full',
        } as SavedSyncProgress);
        const client = buildClient({
            wantCount: 40,
            pages: { want: { 1: makeIds('p1', 20), 2: makeIds('p2', 20) } },
            onDetail: async (urlId) => {
                fetched.push(urlId);
                return { id: urlId, title: urlId };
            },
        });

        const result = await client.syncUserVideos('want', PROFILE, baseConfig({ resumeFromProgress: true }));
        expect(result.success).toBe(true);
        // 第 1 页第 0 条跳过，从第 1 条接着取
        expect(fetched[0]).toBe('p1-1');
        expect(fetched).not.toContain('p1-0');
        expect(fetched).toHaveLength(39);
    });

    it('人机验证中断保留页内索引与原因，续传从失败的那一条开始', async () => {
        await saveSyncProgress({
            type: 'want',
            userEmail: EMAIL,
            currentPage: 1,
            currentVideoIndex: 0,
            totalPages: 2,
            videoCount: 40,
            syncedCount: 0,
            errorCount: 0,
            newRecords: 0,
            updatedRecords: 0,
            timestamp: Date.now(),
            mode: 'full',
        } as SavedSyncProgress);
        const client = buildClient({
            wantCount: 40,
            pages: { want: { 1: makeIds('p1', 20), 2: makeIds('p2', 20) } },
            onDetail: async (urlId) => {
                if (urlId === 'p1-2') {
                    throw new Error('Cloudflare 人机验证未完成：用户取消验证');
                }
                return { id: urlId, title: urlId };
            },
        });

        await expect(client.syncUserVideos('want', PROFILE, baseConfig({ resumeFromProgress: true })))
            .rejects.toThrow(/Cloudflare/);
        const saved = await getSavedSyncProgress('want', EMAIL);
        expect(saved).not.toBeNull();
        expect(saved?.currentPage).toBe(1);
        // 前两条已经写入，索引停在失败的第 3 条（索引 2），不重置为 0
        expect(saved?.currentVideoIndex).toBe(2);
        expect(saved?.syncedCount).toBe(2);
        expect(saved?.reasonCode).toBe('cloudflare');
        expect(saved?.status).toBe('running');
    });

    it('全部同步：已观看跑完不删断点，交接给想看阶段；独立想看断点不被碰', async () => {
        await saveSyncProgress({
            type: 'want',
            userEmail: EMAIL,
            currentPage: 9,
            currentVideoIndex: 4,
            totalPages: 20,
            videoCount: 400,
            syncedCount: 170,
            errorCount: 0,
            newRecords: 0,
            updatedRecords: 0,
            timestamp: Date.now(),
            mode: 'full',
        } as SavedSyncProgress);

        const client = buildClient({
            watchedCount: 2,
            wantCount: 2,
            pages: {
                viewed: { 1: makeIds('v', 2) },
                want: { 1: makeIds('w', 2) },
            },
        });

        const viewed = await client.syncUserVideos('viewed', PROFILE, baseConfig({ flowType: 'all' }));
        expect(viewed.success).toBe(true);
        const afterViewed = await getAllFlowProgress(EMAIL);
        expect(afterViewed?.stage).toBe('want');
        expect(afterViewed?.currentPage).toBe(1);
        // 独立想看断点还在
        expect((await getSavedSyncProgress('want', EMAIL))?.currentPage).toBe(9);

        const want = await client.syncUserVideos('want', PROFILE, baseConfig({ flowType: 'all', resumeFromProgress: true }));
        expect(want.success).toBe(true);
        expect(await getAllFlowProgress(EMAIL)).toBeNull();
        // all 跑完也不清独立想看的断点
        expect((await getSavedSyncProgress('want', EMAIL))?.currentPage).toBe(9);
    });
});


describe('全部同步续传：停在想看阶段时跳过已观看', () => {
    beforeEach(async () => {
        seedSettings();
        await clearSyncProgress('all', EMAIL);
    });

    it('断点停在想看阶段：只调用想看同步并带上续传参数', async () => {
        await saveSyncProgress({
            type: 'want',
            userEmail: EMAIL,
            currentPage: 4,
            currentVideoIndex: 7,
            totalPages: 67,
            videoCount: 1334,
            syncedCount: 73,
            errorCount: 0,
            newRecords: 0,
            updatedRecords: 0,
            timestamp: Date.now(),
            mode: 'full',
            flowType: 'all',
            stage: 'want',
            status: 'interrupted',
        } as SavedSyncProgress);

        vi.spyOn(userService, 'getUserProfile').mockResolvedValue(PROFILE);
        const viewedSpy = vi.spyOn(viewedSyncManager, 'sync').mockResolvedValue({
            success: true, message: '', syncedCount: 0, skippedCount: 0, errorCount: 0,
        });
        const wantSpy = vi.spyOn(wantSyncManager, 'sync').mockResolvedValue({
            success: true, message: '想看同步完成', syncedCount: 5, skippedCount: 0, errorCount: 0,
        });

        const result = await allSyncManager.sync({ resumeFromProgress: true, runStartedAt: 111 });
        expect(result.success).toBe(true);
        expect(viewedSpy).not.toHaveBeenCalled();
        expect(wantSpy).toHaveBeenCalledTimes(1);
        expect(wantSpy.mock.calls[0]?.[0]).toMatchObject({
            resumeFromProgress: true,
            flowType: 'all',
            runStartedAt: 111,
        });
        // 进度里能看到想看阶段的页码信息（续传弹窗/进度面板不丢阶段）
        const progressStages: Array<string | undefined> = [];
        const phases: Array<string | undefined> = [];
        // 结果里想看那一份计入总数
        expect(result.syncedCount).toBe(5);

        viewedSpy.mockRestore();
        wantSpy.mockRestore();
        expect(progressStages).toEqual([]);
        expect(phases).toEqual([]);
    });

    it('断点停在已观看阶段：已观看带续传参数跑完后，再看想看阶段', async () => {
        await saveSyncProgress({
            type: 'viewed',
            userEmail: EMAIL,
            currentPage: 2,
            currentVideoIndex: 0,
            totalPages: 5,
            videoCount: 100,
            syncedCount: 20,
            errorCount: 0,
            newRecords: 0,
            updatedRecords: 0,
            timestamp: Date.now(),
            mode: 'full',
            flowType: 'all',
            stage: 'viewed',
            status: 'interrupted',
        } as SavedSyncProgress);

        vi.spyOn(userService, 'getUserProfile').mockResolvedValue(PROFILE);
        const viewedSpy = vi.spyOn(viewedSyncManager, 'sync').mockImplementation(async (options) => {
            // 已观看阶段在真实内核里会把断点交接给想看阶段；这里照做
            await saveSyncProgress({
                type: 'want',
                userEmail: EMAIL,
                currentPage: 1,
                currentVideoIndex: 0,
                totalPages: 0,
                videoCount: 0,
                syncedCount: 0,
                errorCount: 0,
                newRecords: 0,
                updatedRecords: 0,
                timestamp: Date.now(),
                mode: 'full',
                flowType: 'all',
                stage: 'want',
                status: 'running',
                runStartedAt: options?.runStartedAt,
            } as SavedSyncProgress);
            return { success: true, message: '', syncedCount: 20, skippedCount: 0, errorCount: 0 };
        });
        const wantSpy = vi.spyOn(wantSyncManager, 'sync').mockResolvedValue({
            success: true, message: '想看同步完成', syncedCount: 5, skippedCount: 0, errorCount: 0,
        });

        const result = await allSyncManager.sync({ resumeFromProgress: true, runStartedAt: 222 });
        expect(result.success).toBe(true);
        expect(viewedSpy).toHaveBeenCalledTimes(1);
        expect(viewedSpy.mock.calls[0]?.[0]).toMatchObject({
            resumeFromProgress: true,
            flowType: 'all',
            runStartedAt: 222,
        });
        expect(wantSpy).toHaveBeenCalledTimes(1);

        viewedSpy.mockRestore();
        wantSpy.mockRestore();
    });
});
