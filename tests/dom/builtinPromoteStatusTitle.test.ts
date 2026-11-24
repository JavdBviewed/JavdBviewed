/**
 * 内置升格 #1 标签页标题状态后缀：门控消费用例（2026-11-19 Batch B）。
 * 关=不贴后缀且已贴后缀剥离（零残留）；开（默认/存量无键）=按记录状态贴后缀。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { updatePageTitleWithStatus, resyncStatusTitleForCurrentPage } from '../../apps/extension/src/features/videoStatus/statusManager';
import { STATE, setCurrentTitleStatus } from '../../apps/extension/src/features/contentState';
import { VIDEO_STATUS } from '../../apps/extension/src/utils/config';

function detailPage(): void {
    document.body.innerHTML = '<h2 class="title is-4"><strong>ABC-123</strong><span class="current-title">T</span></h2>';
}

describe('内置升格：标签页标题状态后缀门控', () => {
    beforeEach(() => {
        history.replaceState(null, '', '/v/ABC-123');
        document.title = '影片原始标题';
        setCurrentTitleStatus(null);
        STATE.records = {};
        detailPage();
    });

    it('存量无键=开：直接调用也贴后缀', () => {
        STATE.settings = {} as any;
        updatePageTitleWithStatus('ABC-123', VIDEO_STATUS.VIEWED);
        expect(document.title).toBe('影片原始标题 [已观看]');
    });

    it('显式 false=关：不贴后缀', () => {
        STATE.settings = { userExperience: { enableStatusTitleSuffix: false } } as any;
        updatePageTitleWithStatus('ABC-123', VIDEO_STATUS.VIEWED);
        expect(document.title).toBe('影片原始标题');
    });

    it('中途关闭：已贴后缀剥离且状态位清空', () => {
        STATE.settings = {} as any;
        updatePageTitleWithStatus('ABC-123', VIDEO_STATUS.WANT);
        expect(document.title).toBe('影片原始标题 [我想看]');
        STATE.settings = { userExperience: { enableStatusTitleSuffix: false } } as any;
        updatePageTitleWithStatus('ABC-123', VIDEO_STATUS.WANT);
        expect(document.title).toBe('影片原始标题');
    });

    it('设置变更后 resync：开按记录贴、关剥离、无记录还原原名', () => {
        STATE.settings = {} as any;
        resyncStatusTitleForCurrentPage();
        expect(document.title).toBe('影片原始标题');

        STATE.records = { 'ABC-123': { status: VIDEO_STATUS.VIEWED } as any };
        resyncStatusTitleForCurrentPage();
        expect(document.title).toBe('影片原始标题 [已观看]');

        STATE.settings = { userExperience: { enableStatusTitleSuffix: false } } as any;
        resyncStatusTitleForCurrentPage();
        expect(document.title).toBe('影片原始标题');

        STATE.settings = {} as any;
        STATE.records = {};
        resyncStatusTitleForCurrentPage();
        expect(document.title).toBe('影片原始标题');
    });

    // —— 定时器生命周期回归（timer-lifecycle-debt）：兜底重写句柄已收编，销毁路径即撤销 ——
    it('关闸剥离后推进时钟：待触发的兜底重写已撤销，不再回写旧后缀且不抛', () => {
        vi.useFakeTimers();
        try {
            STATE.settings = {} as any;
            updatePageTitleWithStatus('ABC-123', VIDEO_STATUS.VIEWED);
            expect(document.title).toBe('影片原始标题 [已观看]');

            // 100ms 兜底重写正挂起时，外部改掉标题，再走关闸剥离（既有销毁路径）
            document.title = '外部改掉';
            STATE.settings = { userExperience: { enableStatusTitleSuffix: false } } as any;
            updatePageTitleWithStatus('ABC-123', VIDEO_STATUS.VIEWED);
            expect(document.title).toBe('外部改掉');

            expect(() => vi.advanceTimersByTime(500)).not.toThrow();
            // 修复前此处兜底表会把 '影片原始标题 [已观看]' 强行写回（标题语义被销毁路径劫持）
            expect(document.title).toBe('外部改掉');
        } finally {
            vi.useRealTimers();
        }
    });

    it('兜底表迟到撞已拆环境：document 不可用时回调早退，不抛裸访问异常', () => {
        vi.useFakeTimers();
        const desc = Object.getOwnPropertyDescriptor(globalThis, 'document');
        try {
            STATE.settings = {} as any;
            updatePageTitleWithStatus('ABC-123', VIDEO_STATUS.WANT);
            expect(document.title).toBe('影片原始标题 [我想看]');

            // 模拟 vitest teardown：推进时钟前摘掉 document 全局。
            // 修复前回调裸读 document.title → TypeError/ReferenceError（即基线套件外的偶发爆点）
            Object.defineProperty(globalThis, 'document', {
                value: undefined, configurable: true, writable: true,
            });
            expect(() => vi.advanceTimersByTime(500)).not.toThrow();
        } finally {
            if (desc) Object.defineProperty(globalThis, 'document', desc);
            vi.useRealTimers();
        }
        // 早退即弃写：环境恢复后标题仍是销毁前那一次正常写入
        expect(document.title).toBe('影片原始标题 [我想看]');
    });
});
