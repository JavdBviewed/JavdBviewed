/**
 * @file reviewBreakerSignature.test.ts
 * @description JHS 评论 API V2 设备签名测试：凭证注册/复用/失效重注册/损坏重注册、
 *   canonical 与 HMAC 签名值核对、JavBus 番号 → JavDB UUID 搜索解析（精确匹配/单候选回退/未命中/缓存）。
 * @module tests/dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    ReviewBreakerService,
    resolveJavdbMovieId,
    clearJavdbMovieIdCache,
} from '../../apps/extension/src/features/reviewUnlock';
import { hmacSha256Hex, sha256Hex } from '../../apps/extension/src/shared/utils/sha256';

const DEVICE_KEY = 'jhs_jd_device';

type SendPayload = { type: string; payload: { url: string; method?: string; headers?: Record<string, string>; body?: string } };

/** 替换全局 chrome.runtime（jsdom 的 chrome 为只读属性，用 defineProperty）。 */
function installChromeMock(sendMessage: ReturnType<typeof vi.fn>): void {
    Object.defineProperty(globalThis, 'chrome', {
        value: { runtime: { sendMessage } },
        configurable: true,
        writable: true,
    });
}

/** 按 URL 与调用次序路由的 chrome.runtime.sendMessage mock。 */
function installSendMessageMock(routes: Record<string, Array<unknown>>): ReturnType<typeof vi.fn> {
    const counters: Record<string, number> = {};
    return vi.fn((msg: SendPayload, cb: (resp: unknown) => void) => {
        const url = msg.payload?.url || '';
        const key = Object.keys(routes).find(k => url.includes(k)) || '';
        const queue = routes[key];
        const index = counters[key] ?? 0;
        counters[key] = index + 1;
        const resp = queue ? queue[Math.min(index, queue.length - 1)] : { success: false, status: 0, error: 'no route' };
        cb(resp);
    });
}

const reviewsOk = {
    success: true,
    status: 200,
    data: {
        success: 1,
        data: {
            reviews: [
                { id: 1, content: '画质稳。', username: 'tester', score: 4, created_at: '2026-01-02T00:00:00.000Z', likes_count: 3 },
            ],
            total: 1,
        },
    },
};

const registerOk = (deviceId = 'dev-1', deviceSecret = 'sec-1') => ({
    success: true,
    status: 200,
    data: { success: 1, data: { device_id: deviceId, device_secret: deviceSecret, server_time: 1798832390 } },
});

describe('ReviewBreakerService V2 device credentials', () => {
    beforeEach(() => {
        localStorage.clear();
        vi.restoreAllMocks();
    });

    afterEach(() => {
        localStorage.clear();
    });

    it('registers a device, stores credentials and maps likes_count', async () => {
        const sendMessage = installSendMessageMock({ '/v2/devices': [registerOk()], '/v1/movies/': [reviewsOk] });
        installChromeMock(sendMessage);

        const resp = await ReviewBreakerService.getReviews('V4kpPq');

        expect(resp.success).toBe(true);
        expect(resp.data?.[0]).toMatchObject({ id: 1, content: '画质稳。', author: 'tester', rating: 4, likes: 3 });
        expect(JSON.parse(localStorage.getItem(DEVICE_KEY) || '{}')).toEqual({ device_id: 'dev-1', device_secret: 'sec-1' });

        const reviewsCall = sendMessage.mock.calls.find(call => String(call[0]?.payload?.url).includes('/v1/movies/'));
        const headers = reviewsCall?.[0]?.payload?.headers || {};
        expect(headers['x-jd-device']).toBe('dev-1');
        // canonical 与签名值核对：JD2\nGET\npath\nquery\nsha256('')\nts\nnonce\ndevice_id
        const expectedSign = hmacSha256Hex('sec-1', [
            'JD2', 'GET', '/api/v1/movies/V4kpPq/reviews',
            'page=1&sort_by=hotly&limit=20',
            sha256Hex(''),
            headers['x-jd-ts'], headers['x-jd-nonce'], 'dev-1',
        ].join('\n'));
        expect(headers['x-jd-sign']).toBe(expectedSign);
    });

    it('reuses stored credentials without re-registering', async () => {
        localStorage.setItem(DEVICE_KEY, JSON.stringify({ device_id: 'dev-9', device_secret: 'sec-9' }));
        const sendMessage = installSendMessageMock({ '/v2/devices': [registerOk('dev-x', 'sec-x')], '/v1/movies/': [reviewsOk] });
        installChromeMock(sendMessage);

        const resp = await ReviewBreakerService.getReviews('V4kpPq');

        expect(resp.success).toBe(true);
        expect(sendMessage.mock.calls.some(call => String(call[0]?.payload?.url).includes('/v2/devices'))).toBe(false);
        expect(sendMessage.mock.calls.find(call => String(call[0]?.payload?.url).includes('/v1/movies/'))?.[0]?.payload?.headers?.['x-jd-device']).toBe('dev-9');
    });

    it('re-registers once when the server reports InvalidSignature', async () => {
        const sendMessage = installSendMessageMock({
            '/v2/devices': [registerOk('dev-1', 'sec-1'), registerOk('dev-2', 'sec-2')],
            '/v1/movies/': [
                { success: true, status: 200, data: { success: 0, action: 'InvalidSignature', message: '无效的签名' } },
                reviewsOk,
            ],
        });
        installChromeMock(sendMessage);

        const resp = await ReviewBreakerService.getReviews('V4kpPq');

        expect(resp.success).toBe(true);
        expect(JSON.parse(localStorage.getItem(DEVICE_KEY) || '{}')).toEqual({ device_id: 'dev-2', device_secret: 'sec-2' });
        const reviewsCalls = sendMessage.mock.calls.filter(call => String(call[0]?.payload?.url).includes('/v1/movies/'));
        expect(reviewsCalls).toHaveLength(2);
    });

    it('re-registers when stored credentials are malformed', async () => {
        localStorage.setItem(DEVICE_KEY, 'not-json');
        const sendMessage = installSendMessageMock({ '/v2/devices': [registerOk()], '/v1/movies/': [reviewsOk] });
        installChromeMock(sendMessage);

        const resp = await ReviewBreakerService.getReviews('V4kpPq');

        expect(resp.success).toBe(true);
        expect(sendMessage.mock.calls.some(call => String(call[0]?.payload?.url).includes('/v2/devices'))).toBe(true);
    });
});

describe('resolveJavdbMovieId', () => {
    beforeEach(() => {
        localStorage.clear();
        clearJavdbMovieIdCache();
        vi.restoreAllMocks();
    });

    afterEach(() => {
        localStorage.clear();
    });

    it('matches the result link whose text carries the requested code', async () => {
        const sendMessage = installSendMessageMock({
            '/search': [{ success: true, status: 200, text: '<a class="movie-box" href="/v/V4kpPq">播放 FJIN-179 标题甲</a><a href="/v/82gmK3">播放 FJIN-174 标题乙</a>' }],
        });
        installChromeMock(sendMessage);

        expect(await resolveJavdbMovieId('FJIN-179')).toBe('V4kpPq');
    });

    it('strips the JavBus date suffix before searching', async () => {
        const sendMessage = installSendMessageMock({
            '/search': [{ success: true, status: 200, text: '<a href="/v/V4kpPq">播放 FJIN-179 标题</a>' }],
        });
        installChromeMock(sendMessage);

        expect(await resolveJavdbMovieId('FJIN-179_2026-12-31')).toBe('V4kpPq');
        const url = sendMessage.mock.calls[0]?.[0]?.payload?.url || '';
        expect(url).toContain('q=FJIN-179');
        expect(url).not.toContain('2026-12-31');
    });

    it('falls back to the sole candidate when no result text matches', async () => {
        const sendMessage = installSendMessageMock({
            '/search': [{ success: true, status: 200, text: '<a href="/v/J0yJbq">播放 其他番号 标题</a>' }],
        });
        installChromeMock(sendMessage);

        expect(await resolveJavdbMovieId('FJIN-179')).toBe('J0yJbq');
    });

    it('returns null when the search page has no movie link', async () => {
        const sendMessage = installSendMessageMock({ '/search': [{ success: true, status: 200, text: '<div>查無結果</div>' }] });
        installChromeMock(sendMessage);

        expect(await resolveJavdbMovieId('FJIN-179')).toBeNull();
    });

    it('caches the resolution so the second call does not refetch', async () => {
        const sendMessage = installSendMessageMock({
            '/search': [{ success: true, status: 200, text: '<a href="/v/V4kpPq">播放 FJIN-179 标题</a>' }],
        });
        installChromeMock(sendMessage);

        expect(await resolveJavdbMovieId('FJIN-179')).toBe('V4kpPq');
        expect(await resolveJavdbMovieId('FJIN-179')).toBe('V4kpPq');
        expect(sendMessage).toHaveBeenCalledTimes(1);
    });
});