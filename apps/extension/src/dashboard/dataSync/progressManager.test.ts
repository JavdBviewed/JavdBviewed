/**
 * @file progressManager.test.ts
 * @description 断点按用户+流程分开存：隔离清理、all 阶段、旧键兜底、心跳停了才补记中断且只记一次
 * @module dashboard/dataSync
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const store: Record<string, unknown> = {};

function stubChrome(): void {
    vi.stubGlobal('chrome', {
        runtime: {
            sendMessage: vi.fn((_message: unknown, cb?: () => void) => {
                cb?.();
            }),
            lastError: undefined,
        },
        storage: {
            local: {
                get: vi.fn((keys: unknown, cb: (items: Record<string, unknown>) => void) => {
                    const list = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(store);
                    const out: Record<string, unknown> = {};
                    for (const key of list) {
                        if (store[key] !== undefined) out[key] = structuredClone(store[key]);
                    }
                    queueMicrotask(() => cb(out));
                }),
                set: vi.fn((items: Record<string, unknown>, cb?: () => void) => {
                    Object.assign(store, structuredClone(items));
                    queueMicrotask(() => cb?.());
                }),
            },
        },
    });
}

const EMAIL = 'progress@example.test';
const OTHER = 'other@example.test';

function baseProgress(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        type: 'want',
        userEmail: EMAIL,
        currentPage: 3,
        currentVideoIndex: 5,
        totalPages: 20,
        videoCount: 400,
        syncedCount: 45,
        errorCount: 0,
        newRecords: 5,
        updatedRecords: 40,
        timestamp: Date.now(),
        mode: 'full',
        ...overrides,
    };
}

async function load() {
    vi.resetModules();
    return import('./progressManager');
}

describe('同步断点：按用户 + 流程隔离', () => {
    beforeEach(() => {
        for (const key of Object.keys(store)) delete store[key];
        stubChrome();
    });

    it('想看与已观看各存一份，清已观看不动想看', async () => {
        const { saveSyncProgress, getSavedSyncProgress, clearSyncProgress } = await load();
        await saveSyncProgress(baseProgress({ type: 'want', currentPage: 3 }) as never);
        await saveSyncProgress(baseProgress({ type: 'viewed', currentPage: 7, syncedCount: 100 }) as never);

        expect((await getSavedSyncProgress('want', EMAIL))?.currentPage).toBe(3);
        expect((await getSavedSyncProgress('viewed', EMAIL))?.currentPage).toBe(7);

        await clearSyncProgress('viewed', EMAIL);
        expect(await getSavedSyncProgress('viewed', EMAIL)).toBeNull();
        expect((await getSavedSyncProgress('want', EMAIL))?.currentPage).toBe(3);
    });

    it('不同用户各存各的', async () => {
        const { saveSyncProgress, getSavedSyncProgress, clearSyncProgress } = await load();
        await saveSyncProgress(baseProgress({ userEmail: EMAIL, currentPage: 2 }) as never);
        await saveSyncProgress(baseProgress({ userEmail: OTHER, currentPage: 9 }) as never);
        await clearSyncProgress('want', EMAIL);
        expect(await getSavedSyncProgress('want', EMAIL)).toBeNull();
        expect((await getSavedSyncProgress('want', OTHER))?.currentPage).toBe(9);
    });

    it('旧 sync_progress 键仍能读出来续传；清掉想看时旧键只有想看会被清', async () => {
        const { getSavedSyncProgress, clearSyncProgress } = await load();
        store.sync_progress = baseProgress({ type: 'want', currentPage: 12 });
        expect((await getSavedSyncProgress('want', EMAIL))?.currentPage).toBe(12);
        // all 流程不拿旧单键兜底：旧数据分不清是独立想看还是 all 的想看阶段
        expect(await getSavedSyncProgress('want', EMAIL, 'all')).toBeNull();

        await clearSyncProgress('viewed', EMAIL);
        expect(store.sync_progress).toBeTruthy();
        await clearSyncProgress('want', EMAIL);
        expect(store.sync_progress).toBeNull();
    });

    it('旧单键里的断点续传时，开始时立新会话不会把旧页码冲回第 1 页', async () => {
        const { beginSyncProgressSession, getSavedSyncProgress } = await load();
        store.sync_progress = baseProgress({ type: 'want', currentPage: 12, currentVideoIndex: 7 });
        const started = await beginSyncProgressSession({ flowType: 'want', userEmail: EMAIL, mode: 'full' });
        expect(started.currentPage).toBe(12);
        expect(started.currentVideoIndex).toBe(7);
        expect((await getSavedSyncProgress('want', EMAIL))?.currentPage).toBe(12);
    });

    it('全部同步的断点带阶段：停在想看阶段就只按想看续传', async () => {
        const { saveSyncProgress, getSavedSyncProgress, getAllFlowProgress } = await load();
        await saveSyncProgress(baseProgress({ type: 'viewed', flowType: 'all', stage: 'viewed', currentPage: 4 }) as never);
        expect((await getSavedSyncProgress('viewed', EMAIL, 'all'))?.currentPage).toBe(4);
        expect(await getSavedSyncProgress('want', EMAIL, 'all')).toBeNull();

        await saveSyncProgress(baseProgress({ type: 'want', flowType: 'all', stage: 'want', currentPage: 1 }) as never);
        expect((await getAllFlowProgress(EMAIL))?.stage).toBe('want');
        expect((await getSavedSyncProgress('want', EMAIL, 'all'))?.currentPage).toBe(1);
        expect(await getSavedSyncProgress('viewed', EMAIL, 'all')).toBeNull();
        // 独立想看与 all 的想看互不覆盖
        await saveSyncProgress(baseProgress({ type: 'want', currentPage: 8 }) as never);
        expect((await getSavedSyncProgress('want', EMAIL))?.currentPage).toBe(8);
        expect((await getSavedSyncProgress('want', EMAIL, 'all'))?.currentPage).toBe(1);
    });

    it('超过 24 小时的断点过期，只清它自己', async () => {
        const { saveSyncProgress, getSavedSyncProgress } = await load();
        const old = Date.now() - 25 * 60 * 60 * 1000;
        await saveSyncProgress(baseProgress({ type: 'want', timestamp: old, heartbeatAt: old }) as never);
        await saveSyncProgress(baseProgress({ type: 'viewed', currentPage: 5 }) as never);
        expect(await getSavedSyncProgress('want', EMAIL)).toBeNull();
        expect((await getSavedSyncProgress('viewed', EMAIL))?.currentPage).toBe(5);
    });

    it('beginSyncProgressSession 立下运行标记与心跳，续传保留原有页码；停下的那一趟不再用旧心跳', async () => {
        const { saveSyncProgress, beginSyncProgressSession, getSavedSyncProgress } = await load();
        await saveSyncProgress(baseProgress({ type: 'viewed', flowType: 'all', stage: 'viewed', currentPage: 6 }) as never);
        const started = await beginSyncProgressSession({ flowType: 'all', userEmail: EMAIL, stage: 'viewed', mode: 'full' });
        expect(started.status).toBe('running');
        expect(started.heartbeatAt).toBeTypeOf('number');
        expect(started.runStartedAt).toBeTypeOf('number');
        expect(started.currentPage).toBe(6);

        // 新一轮切到想看阶段：没跑过的想看阶段不继承已观看的页码
        const next = await beginSyncProgressSession({ flowType: 'all', userEmail: EMAIL, stage: 'want', mode: 'full' });
        expect(next.stage).toBe('want');
        expect(next.currentPage).toBe(1);
    });

    it('心跳停了才补记一条中断记录：带阶段、页码与原因，重复巡检不再记', async () => {
        const { beginSyncProgressSession, reconcileInterruptedSync } = await load();
        const { readSyncHistory } = await import('../../platform/storage/syncHistory');
        await beginSyncProgressSession({ flowType: 'viewed', userEmail: EMAIL, mode: 'full' });
        // 第一次巡检：心跳还新鲜，不记
        expect(await reconcileInterruptedSync()).toBe(0);
        expect(await readSyncHistory()).toHaveLength(0);

        const later = Date.now() + 60_000;
        expect(await reconcileInterruptedSync(later)).toBe(1);
        const history = await readSyncHistory();
        expect(history).toHaveLength(1);
        expect(history[0]).toMatchObject({
            kind: 'records',
            siteId: 'javdb',
            outcome: 'interrupted',
            lastPage: 1,
        });
        expect(history[0].message).toContain('控制台页面关闭或刷新');

        // 再跑一次巡检：同一趟不重复记
        expect(await reconcileInterruptedSync(later + 60_000)).toBe(0);
        expect(await readSyncHistory()).toHaveLength(1);
    });

    it('已经由收尾流程记过的断点（失败/取消/人机验证）不再补记中断', async () => {
        const { beginSyncProgressSession, markSyncSessionStopped, reconcileInterruptedSync } = await load();
        const { readSyncHistory } = await import('../../platform/storage/syncHistory');
        await beginSyncProgressSession({ flowType: 'want', userEmail: EMAIL, mode: 'full' });
        await markSyncSessionStopped('want', EMAIL);
        expect(await reconcileInterruptedSync(Date.now() + 60_000)).toBe(0);
        expect(await readSyncHistory()).toHaveLength(0);
    });
});
