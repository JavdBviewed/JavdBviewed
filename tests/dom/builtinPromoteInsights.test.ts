// @vitest-environment-options {"url": "https://javdb.com/v/ABC-777"}
/**
 * 内置升格 #9 观影数据采集：initInsightsCollector 门控消费用例（2026-11-19 Batch B）。
 * 关=零上报零消息（即便页面具备 videoId+标签）；开（默认）=按既有流程上报。
 * 注：sessionCounted 会话去重为模块级状态，两用例必须用不同 videoId。
 */
import { describe, expect, it, vi } from 'vitest';
import { initInsightsCollector } from '../../apps/extension/src/features/insights/contentCollector';

function stubPage(videoId: string) {
    history.replaceState(null, '', `/v/${videoId}`);
    document.body.innerHTML = `<h2 class="title is-4"><strong>${videoId}</strong><span class="current-title">T</span></h2>`
        + '<a href="/tags/TC">剧情</a><a href="/tags/HD">高清</a>';
}

describe('内置升格：观影数据采集门控', () => {
    it('存量无键=开：具备标签时按既有流程上报', async () => {
        const sendMessage = vi.fn((message: any, cb?: (resp: any) => void) => {
            cb?.({ success: true, records: [] });
        });
        Object.defineProperty(globalThis, 'chrome', {
            configurable: true,
            value: { runtime: { sendMessage, lastError: null } },
        });
        stubPage('ABC-777');
        await initInsightsCollector({} as any).catch(() => {});
        const types = sendMessage.mock.calls.map(call => call[0]?.type);
        expect(types).toContain('DB:INSIGHTS_VIEWS_RANGE');
    });

    it('显式 false=关：零消息零定时器副作用', async () => {
        const sendMessage = vi.fn((message: any, cb?: (resp: any) => void) => {
            cb?.({ success: true, records: [] });
        });
        Object.defineProperty(globalThis, 'chrome', {
            configurable: true,
            value: { runtime: { sendMessage, lastError: null } },
        });
        stubPage('ABC-888');
        await initInsightsCollector({ userExperience: { enableInsightsCollection: false } } as any);
        expect(sendMessage).not.toHaveBeenCalled();
    });
});
