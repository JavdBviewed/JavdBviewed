/**
 * @file dataSyncCloudflareVerificationResume.test.ts
 * @description 人机验证完成后直接使用验证标签页返回的 HTML：不依赖验证前创建的超时信号、不再发第二次请求
 * @module tests/extension
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const cf = vi.hoisted(() => ({
    handleCloudflareVerification: vi.fn(),
    isCloudflareChallenge: vi.fn((html: string) => html.includes('cf-challenge')),
}));

vi.mock('../../apps/extension/src/dashboard/dataSync/cloudflareVerification', () => ({
    handleCloudflareVerification: cf.handleCloudflareVerification,
    isCloudflareChallenge: cf.isCloudflareChallenge,
}));
vi.mock('../../apps/extension/src/dashboard/logger', () => ({
    logAsync: vi.fn(async () => undefined),
}));

import { ApiClient } from '../../apps/extension/src/dashboard/dataSync/api';

const CHALLENGE = '<!doctype html><html><head><title>Security Verification</title></head><body>'
    + '<div class="cf-challenge">Please complete the security check</div></body></html>';
const DETAIL = '<!doctype html><html><head><title>W-003 E2E Title</title></head><body>'
    + '<div class="video-meta panel-block">W-003</div><h2 class="title is-4"><strong>W-003</strong></h2></body></html>';

type RetryCapable = {
    fetchWithRetry(url: string, init?: RequestInit): Promise<Response>;
};

function makeClient(retryCount: number): RetryCapable {
    return new ApiClient({ timeout: 1000, retryCount, retryDelay: 0 }) as unknown as RetryCapable;
}

function challengeResponse(): Response {
    return new Response(CHALLENGE, { status: 403, headers: { 'content-type': 'text/html; charset=utf-8' } });
}

describe('Cloudflare 验证完成后的继续逻辑', () => {
    beforeEach(() => {
        cf.handleCloudflareVerification.mockReset();
        cf.isCloudflareChallenge.mockClear();
        vi.unstubAllGlobals();
    });

    it('验证返回的 HTML 直接使用：验证前创建的超时信号已过期、二次 fetch 会失败也不受影响', async () => {
        const fetchMock = vi.fn(async () => challengeResponse());
        vi.stubGlobal('fetch', fetchMock);
        let releaseVerification: (() => void) | null = null;
        cf.handleCloudflareVerification.mockImplementation(() => new Promise((resolve) => {
            releaseVerification = () => resolve({ success: true, html: DETAIL });
        }));

        // 模拟人工验证耗时超过请求超时信号：验证期间旧信号被中止
        const controller = new AbortController();
        const pending = makeClient(3).fetchWithRetry('https://javdb.test.invalid/v/w3', {
            method: 'GET',
            signal: controller.signal,
        });
        await vi.waitFor(() => expect(releaseVerification).not.toBeNull());
        controller.abort();
        expect(controller.signal.aborted).toBe(true);
        releaseVerification?.();

        const response = await pending;
        expect(await response.text()).toBe(DETAIL);
        expect(fetchMock, '验证完成后不应再发第二次网络请求').toHaveBeenCalledTimes(1);
        expect(cf.handleCloudflareVerification).toHaveBeenCalledTimes(1);
    });

    it('验证失败：按原报错抛出，不拿空内容当成功', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => challengeResponse()));
        cf.handleCloudflareVerification.mockResolvedValue({ success: false, error: '用户取消验证' });

        await expect(makeClient(1).fetchWithRetry('https://javdb.test.invalid/v/w3', { method: 'GET' }))
            .rejects.toThrow(/Cloudflare 人机验证未完成：用户取消验证/);
    });

    it('验证完成但返回的仍是挑战页：报「验证后仍然遇到 Cloudflare 挑战」', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => challengeResponse()));
        cf.handleCloudflareVerification.mockResolvedValue({ success: true, html: CHALLENGE });

        await expect(makeClient(1).fetchWithRetry('https://javdb.test.invalid/v/w3', { method: 'GET' }))
            .rejects.toThrow(/验证后仍然遇到 Cloudflare 挑战/);
    });

    it('验证完成却没有返回页面内容：明确报错重试', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => challengeResponse()));
        cf.handleCloudflareVerification.mockResolvedValue({ success: true });

        await expect(makeClient(1).fetchWithRetry('https://javdb.test.invalid/v/w3', { method: 'GET' }))
            .rejects.toThrow(/Cloudflare 验证没有拿到页面内容/);
    });
});
