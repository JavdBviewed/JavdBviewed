/**
 * @file dataSyncCollectionGuardResult.test.ts
 * @description 收藏同步的保护结果必须原样传到界面这一头：没跑成就是没跑成，原因不许被改写成"同步完成"
 * @module tests/extension
 *
 * 立约原因（12-08）：`replaceCollectionListRecords` 加了空结果保护之后，内核会带着
 * `success: false` + 那句人话返回（`api.ts`）。但四个管理器原先写死
 * `result = { success: true, ... }` 再补一条「XX同步完成」的进度 ——
 * 只要照抄这条链，界面就会把"没敢动你的数据"播成"同步完成 0 个"，
 * 同步记录也跟着记成跑完了。这两个方向都是对用户说谎，所以在这里各钉一条。
 *
 * 判定面：管理器的返回值 + 它发出的最后一次进度 + 交给 onComplete 的那一笔
 * （`dashboard/dataSync/index.ts` 就按 `result.success` 决定记「跑完了」还是「没跑成」）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** 内核（api.ts）这次交回来的那一笔；每条用例自己改它。 */
const kernel = vi.hoisted(() => ({
    response: {
        success: false,
        message: '一个片商收藏都没读到，又不能确定账号里真的没有，本机已有的收藏没有动',
        syncedCount: 0,
        skippedCount: 0,
        errorCount: 0,
        newRecords: 0,
        updatedRecords: 0,
    } as Record<string, unknown>,
}));

vi.mock('../../apps/extension/src/dashboard/dataSync/api', () => ({
    getApiClient: () => ({
        syncData: async () => kernel.response,
    }),
}));

vi.mock('../../apps/extension/src/dashboard/services/userService', () => ({
    userService: { getUserProfile: async () => ({ username: 'tester', isLoggedIn: true }) },
}));

import { makersSyncManager } from '../../apps/extension/src/dashboard/dataSync/syncers/makersSync';
import { seriesSyncManager } from '../../apps/extension/src/dashboard/dataSync/syncers/seriesSync';
import { labelsSyncManager } from '../../apps/extension/src/dashboard/dataSync/syncers/labelsSync';
import { directorsSyncManager } from '../../apps/extension/src/dashboard/dataSync/syncers/directorsSync';

const DONE = {
    success: true,
    message: '片商同步完成：共 0 个',
    syncedCount: 0,
    skippedCount: 0,
    errorCount: 0,
    newRecords: 0,
    updatedRecords: 0,
};

beforeEach(() => {
    kernel.response = { ...DONE };
});

describe('收藏同步管理器对保护结果的处理（12-08）', () => {
    it('内核说没跑成：返回值是失败，那句人话原样端出去，不叠"失败："前缀', async () => {
        kernel.response = {
            ...DONE,
            success: false,
            message: '一个片商收藏都没读到，又不能确定账号里真的没有，本机已有的收藏没有动',
        };
        const result = await makersSyncManager.sync();
        expect(result.success).toBe(false);
        expect(result.message).toBe('一个片商收藏都没读到，又不能确定账号里真的没有，本机已有的收藏没有动');
        expect(result.message).not.toMatch(/失败\s*[:：]/);
    });

    it('内核说没跑成：最后那条进度不许再喊"同步完成"，交给界面的那一笔也是失败', async () => {
        kernel.response = { ...DONE, success: false, message: '番号同步这一趟没敢动本机收藏' };
        const progress: Array<{ message?: string; stage?: string }> = [];
        const completions: Array<{ success?: boolean; message?: string }> = [];
        const result = await labelsSyncManager.sync({
            onProgress: p => progress.push(p as never),
            onComplete: r => completions.push(r as never),
        });
        const last = progress[progress.length - 1];
        expect(last?.message).toBe('番号同步没有完成');
        expect(last?.stage).toBe('error');
        expect(completions).toHaveLength(1);
        expect(completions[0].success).toBe(false);
        expect(result.success).toBe(false);
    });

    it('内核说跑完：照旧报成功、照旧喊"同步完成"（既有路径不动）', async () => {
        kernel.response = { ...DONE };
        const progress: Array<{ message?: string; stage?: string }> = [];
        const result = await makersSyncManager.sync({ onProgress: p => progress.push(p as never) });
        expect(result.success).toBe(true);
        expect(result.message).toBe('片商同步完成：共 0 个');
        expect(progress[progress.length - 1]).toMatchObject({ percentage: 100, stage: 'complete' });
    });

    it('内核漏给 message：跑完与没跑成各说各的话，不许用"完成"顶替没跑成那一路', async () => {
        kernel.response = { success: false, syncedCount: 0, skippedCount: 0, errorCount: 0 };
        const failed = await seriesSyncManager.sync();
        expect(failed.success).toBe(false);
        expect(failed.message).toContain('系列同步没有完成');
        expect(failed.message).not.toContain('完成：');

        kernel.response = { success: true, syncedCount: 7, skippedCount: 0, errorCount: 0 };
        const ok = await directorsSyncManager.sync();
        expect(ok.success).toBe(true);
        expect(ok.message).toBe('導演同步完成：7 个');
    });
});
