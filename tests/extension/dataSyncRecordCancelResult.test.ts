/**
 * @file dataSyncRecordCancelResult.test.ts
 * @description 清单/已观看/想看 三个管理器不许把内核交回来的「没跑成」改写成「跑完了」
 * @module tests/extension
 *
 * 立约原因（12-08 第二件）：`dashboard/dataSync/index.ts` 的 `run.finish(result.success ? 'ok' : 'failed', …)`
 * 完全照 `result.success` 落同步记录。而这三个管理器原先一律写死 `result = { success: true, … }`
 * 再补一条 `stage:'complete'` +「XX同步完成」——内核说了不算，界面替它说。
 *
 * 三条链里今天在跑的那条谎是**清单**：`syncUserLists` 在变更确认框被点取消时
 * `return { success: false, message: '用户取消了同步操作' }`（api.ts 1620 行那一支），
 * 不抛异常，于是被 listsSync 记成 `success:true` +「清单同步完成：同步 0 个影片」，
 * 同步记录于是写「跑完了」——用户明明一步都没让它做。
 *
 * `viewedSync` / `wantSync` 是同形状的隐患而不是今天在流的谎：`syncUserVideos` 把取消走的是
 * `throw new SyncCancelledError`（api.ts 384 / 430），异常那一支本来就记失败。
 * 这里一并按 12-08 那四个收藏管理器的口径对齐，是为了内核哪天改成交返回值报没跑成时，
 * 界面不会又开始替它说话。
 *
 * 判定面与 `dataSyncCollectionGuardResult.test.ts` 一致：返回值 + 最后一条进度 + 交给 onComplete 的那一笔。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** 内核（api.ts）交回来的那一笔；每条用例自己改它。 */
const kernel = vi.hoisted(() => ({
    response: {} as Record<string, unknown>,
}));

vi.mock('../../apps/extension/src/dashboard/dataSync/api', () => ({
    getApiClient: () => ({
        syncData: async () => kernel.response,
    }),
}));

vi.mock('../../apps/extension/src/dashboard/services/userService', () => ({
    userService: { getUserProfile: async () => ({ username: 'tester', isLoggedIn: true, email: 't@test.invalid' }) },
}));

import { listsSyncManager } from '../../apps/extension/src/dashboard/dataSync/syncers/listsSync';
import { viewedSyncManager } from '../../apps/extension/src/dashboard/dataSync/syncers/viewedSync';
import { wantSyncManager } from '../../apps/extension/src/dashboard/dataSync/syncers/wantSync';

/** 跑完时内核的正常形状。 */
const DONE = {
    success: true,
    message: '',
    syncedCount: 3,
    skippedCount: 1,
    errorCount: 0,
    newRecords: 2,
    updatedRecords: 1,
};

beforeEach(() => {
    kernel.response = { ...DONE };
});

describe('清单同步对「用户取消」的处理（12-08 第二件，今天在流的那条谎）', () => {
    it('内核报 success:false：返回值必须是失败，那句原因原样端出去', async () => {
        kernel.response = { ...DONE, success: false, message: '用户取消了同步操作', syncedCount: 0 };
        const result = await listsSyncManager.sync();
        expect(result.success, '用户点了取消，管理器却报跑完了').toBe(false);
        expect(result.message).toBe('用户取消了同步操作');
        expect(result.message).not.toMatch(/完成\s*[:：]/);
    });

    it('内核报 success:false：最后那条进度不许再喊"完成"，交给界面的一笔也是失败', async () => {
        kernel.response = { ...DONE, success: false, message: '用户取消了同步操作', syncedCount: 0 };
        const progress: Array<{ message?: string; stage?: string }> = [];
        const completions: Array<{ success?: boolean; message?: string }> = [];
        await listsSyncManager.sync({
            onProgress: p => progress.push(p as never),
            onComplete: r => completions.push(r as never),
        });
        const last = progress[progress.length - 1];
        expect(last?.stage, '没跑成却把进度收到 complete 那一档').toBe('error');
        expect(last?.message).toBe('清单同步没有完成');
        expect(completions).toHaveLength(1);
        expect(completions[0].success).toBe(false);
    });

    it('内核漏给 message：没跑成那一路不许借用"清单同步完成"那句话', async () => {
        kernel.response = { success: false, syncedCount: 0, skippedCount: 0, errorCount: 0 };
        const failed = await listsSyncManager.sync();
        expect(failed.success).toBe(false);
        expect(failed.message).toContain('清单同步没有完成');
        expect(failed.message).not.toContain('清单同步完成：');
    });

    it('内核报跑完：照旧成功、照旧喊完成、details 照旧带新增/更新（既有路径不动）', async () => {
        kernel.response = { ...DONE, message: '' };
        const progress: Array<{ stage?: string }> = [];
        const result = await listsSyncManager.sync({ onProgress: p => progress.push(p as never) });
        expect(result.success).toBe(true);
        expect(result.message).toContain('清单同步完成：同步 3 个影片');
        expect(result.details).toBe('新增: 2, 更新: 1');
        expect(progress[progress.length - 1]?.stage).toBe('complete');
    });
});

describe('已观看 / 想看 按同一口径对齐（同形状隐患）', () => {
    it('内核哪天报 success:false：这两个也不许替它喊完成', async () => {
        kernel.response = { ...DONE, success: false, message: '一个已观看都没读到，本机已有的记录没有动', syncedCount: 0 };
        const progress: Array<{ stage?: string; message?: string }> = [];
        const viewed = await viewedSyncManager.sync({ onProgress: p => progress.push(p as never) });
        expect(viewed.success).toBe(false);
        expect(viewed.message).toBe('一个已观看都没读到，本机已有的记录没有动');
        expect(progress[progress.length - 1]?.stage).toBe('error');

        kernel.response = { success: false, syncedCount: 0, skippedCount: 0, errorCount: 0 };
        const want = await wantSyncManager.sync();
        expect(want.success).toBe(false);
        expect(want.message).toContain('想看同步没有完成');
        expect(want.message).not.toContain('想看同步完成：');
    });

    it('内核报跑完：两个都照旧成功（既有语义零改动）', async () => {
        kernel.response = { ...DONE };
        const viewed = await viewedSyncManager.sync();
        expect(viewed.success).toBe(true);
        expect(viewed.message).toBe('已观看同步完成：同步 3 个视频');
        expect(viewed.details).toBe('新增: 2, 更新: 1');

        const want = await wantSyncManager.sync();
        expect(want.success).toBe(true);
        expect(want.message).toBe('想看同步完成：同步 3 个视频');
    });
});
