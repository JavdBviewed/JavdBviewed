/**
 * 内置升格 #1 标签页标题状态后缀：门控消费用例（2026-11-19 Batch B）。
 * 关=不贴后缀且已贴后缀剥离（零残留）；开（默认/存量无键）=按记录状态贴后缀。
 */
import { beforeEach, describe, expect, it } from 'vitest';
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
});
