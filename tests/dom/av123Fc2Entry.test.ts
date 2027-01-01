/**
 * @file av123Fc2Entry.test.ts
 * @description P1-d 123AV 番号页「FC2 弹窗」入口装配闸：番号页 URL 形态与番号提取三例
 *              （标准番号 / FC2 前缀变体 / 非番号页不出入口）、门控关闭撤除、
 *              点击以提取番号调用 fc2Breaker 打开入口（mock showFC2Dialog）逐站点锁定。
 *              123av 为轻量内容站点（不进名册/线路表），路由与番号语义见
 *              features/siteSupport/adapters/av123.ts；面板容器复用 detailEntryPanel 宿主。
 * @module tests/dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startSiteContent } from '../../apps/extension/src/apps/content/siteContent';
import { createContentSiteRegistry } from '../../apps/extension/src/apps/shared/siteRegistry';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
import { getSettings } from '../../apps/extension/src/utils/storage';
import { defaultHttpClient } from '../../apps/extension/src/platform/network/httpClient';
import { fc2BreakerService } from '../../apps/extension/src/features/fc2Breaker';

vi.mock('../../apps/extension/src/utils/storage', () => ({ getSettings: vi.fn() }));
vi.mock('../../apps/extension/src/platform/network/httpClient', () => ({ defaultHttpClient: { getDocument: vi.fn() } }));
// FC2 弹窗打开入口按调用形态 mock：点击只断言 showFC2Dialog 的番号/来源页参数，不触真实取数。
vi.mock('../../apps/extension/src/features/fc2Breaker', () => ({
    fc2BreakerService: {
        showFC2Dialog: vi.fn(async (_movieId: string, _carNum: string, _url: string) => undefined),
        isFC2Video: vi.fn((videoId: string) => videoId.toUpperCase().includes('FC2')),
    },
}));
vi.mock('../../apps/extension/src/platform/storage/sessionResultCache', () => ({
    SESSION_RESULT_TTL: { onlineAvailability: 720000, relatedLists: 600000, fc2: 1200000, magnetsExternal: 480000, default: 600000 },
    clearSessionResultMemory: vi.fn(),
    getSessionResult: vi.fn(async () => null),
    setSessionResult: vi.fn(async () => undefined),
    getOrFetchSessionResult: vi.fn(async (_ns: string, _id: string, fetcher: () => Promise<unknown>) => ({ data: await fetcher(), fromCache: false })),
}));

const HOST = '#jdb-detail-entry-panel';
const FC2_ENTRY = '#jdb-fc2-entry-panel';
const FC2_BUTTON = '.jdb-fc2-entry-open';

/** 123AV 番号页合成 DOM：信息区 .video-info 为面板锚点（真站受 Cloudflare 保护无法实采，回退链见适配器）。 */
const av123DetailMarkup = (code = 'SSIS-795') =>
    `<div class="section"><div class="container"><h1>${code} Sample Title</h1><div class="video-info"><span class="label">番号:</span> ${code}</div></div></div>`;

let current: any;
let dispose: (() => void) | undefined;
let listener: ((message: { type?: string }) => void) | undefined;

function buildSettings(mutate?: (s: any) => void) {
    const value = structuredClone(DEFAULT_SETTINGS);
    // 123av 不在默认线路：测试环境把官方域换成 jsdom origin，注册表按用户线路口径解析。
    value.routes['123av'] = { primary: window.location.origin, alternatives: [] };
    value.emby.recognitionEnabled = false;
    value.searchEngines = [
        { id: 'google', name: 'Google', urlTemplate: 'https://www.google.com/search?q={{ID}}' },
        { id: 'scat', name: 'SubtitleCat', urlTemplate: 'https://subtitlecat.com/search?q={{ID}}', category: 'subtitle' },
    ];
    mutate?.(value);
    return value;
}

async function start(path: string, markup: string) {
    dispose?.(); dispose = undefined;
    history.replaceState(null, '', path);
    document.body.innerHTML = markup;
    current = buildSettings();
    vi.mocked(getSettings).mockResolvedValue(current);
    const page = createContentSiteRegistry(current).parse({ url: location.href, document, pageInstanceId: `av123-${path}` });
    expect(page.snapshot.kind).toBe('detail');
    dispose = startSiteContent(current, { kind: 'site', page });
    await vi.advanceTimersByTimeAsync(0);
}

async function sendSettingsUpdated(next: any) {
    current = next;
    vi.mocked(getSettings).mockResolvedValue(next);
    listener?.({ type: 'settings-updated' });
    await vi.advanceTimersByTimeAsync(0);
}

const mismatchDoc = () => new DOMParser().parseFromString('<html><body>not found</body></html>', 'text/html');

describe('av123Fc2Entry runtime (P1-d 123AV 番号页 FC2 弹窗入口)', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        listener = undefined;
        vi.mocked(chrome.runtime.onMessage.addListener).mockImplementation((fn) => { listener = fn as never; return true; });
        vi.mocked(defaultHttpClient.getDocument).mockImplementation(async () => mismatchDoc());
        vi.mocked(fc2BreakerService.showFC2Dialog).mockClear();
    });
    afterEach(() => {
        dispose?.(); dispose = undefined;
        vi.useRealTimers();
        document.body.replaceChildren();
        history.replaceState(null, '', '/');
    });

    it('标准番号页：入口挂信息区内本容器，按钮文案「FC2 弹窗」，挂载零外网请求', async () => {
        await start('/zh/v/ssis-795', av123DetailMarkup('SSIS-795'));
        const host = document.querySelector<HTMLElement>('.video-info ' + HOST);
        expect(host).toBeTruthy();
        const entry = host!.querySelector(FC2_ENTRY);
        expect(entry).toBeTruthy();
        expect(entry!.querySelector(FC2_BUTTON)?.textContent).toBe('FC2 弹窗');
        // G1 同语义：挂载不触发探测/取数，点击才工作。
        expect(defaultHttpClient.getDocument).not.toHaveBeenCalled();
        expect(fc2BreakerService.showFC2Dialog).not.toHaveBeenCalled();
    });

    it('番号提取：FC2 前缀变体与无语言前缀形态同出入口，番号归一后传打开入口', async () => {
        await start('/zh/v/fc2-ppv-1234567', av123DetailMarkup('FC2-PPV-1234567'));
        const entry = document.querySelector<HTMLElement>(FC2_ENTRY);
        expect(entry).toBeTruthy();
        entry!.querySelector<HTMLButtonElement>(FC2_BUTTON)!.click();
        await vi.advanceTimersByTimeAsync(0);
        const opened = vi.mocked(fc2BreakerService.showFC2Dialog).mock.calls[0];
        expect(opened?.[0]).toBe('FC2-PPV-1234567');
        expect(opened?.[1]).toBe('FC2-PPV-1234567');
        expect(String(opened?.[2])).toContain('/v/fc2-ppv-1234567');
    });

    it('番号提取：无语言前缀 URL（/v/<番号>）同形态识别', async () => {
        await start('/v/ssis-795', av123DetailMarkup('SSIS-795'));
        expect(document.querySelector(FC2_ENTRY)).toBeTruthy();
        document.querySelector<HTMLButtonElement>(FC2_BUTTON)!.click();
        await vi.advanceTimersByTimeAsync(0);
        const opened = vi.mocked(fc2BreakerService.showFC2Dialog).mock.calls[0];
        expect(opened?.[0]).toBe('SSIS-795');
        expect(String(opened?.[2])).toContain('/v/ssis-795');
    });

    it('非番号页（搜索页）不出入口', async () => {
        history.replaceState(null, '', '/zh/search?keyword=ssis-795');
        document.body.innerHTML = '<div class="section"><div class="detail"><a href="/zh/v/ssis-795">SSIS-795</a></div></div>';
        current = buildSettings();
        vi.mocked(getSettings).mockResolvedValue(current);
        const page = createContentSiteRegistry(current).parse({ url: location.href, document, pageInstanceId: 'av123-search' });
        expect(page.snapshot.kind).toBe('list');
        dispose = startSiteContent(current, { kind: 'site', page });
        await vi.advanceTimersByTimeAsync(0);
        expect(document.querySelector(HOST)).toBeFalsy();
        expect(document.querySelector(FC2_ENTRY)).toBeFalsy();
    });

    it('门控关闭撤除：FC2 子闸关闭只撤本入口；面板主闸关闭撤全部入口', async () => {
        await start('/zh/v/ssis-795', av123DetailMarkup('SSIS-795'));
        expect(document.querySelector(FC2_ENTRY)).toBeTruthy();
        expect(document.querySelector(HOST)).toBeTruthy();

        await sendSettingsUpdated(buildSettings(s => { s.videoEnhancement.enableFC2Breaker = false; }));
        expect(document.querySelector(FC2_ENTRY)).toBeFalsy();
        // 面板主体仍在（搜索/字幕入口不受 FC2 子闸影响）。
        expect(document.querySelector(HOST)).toBeTruthy();

        await sendSettingsUpdated(buildSettings(s => { s.videoEnhancement.enableExternalEntryPanel = false; }));
        expect(document.querySelector(HOST)).toBeFalsy();
        expect(document.querySelector(FC2_ENTRY)).toBeFalsy();
    });

    it('点击打开弹窗：以提取番号调用 fc2Breaker.showFC2Dialog（movieId/carNum/来源页）', async () => {
        await start('/zh/v/fc2-ppv-7654321', av123DetailMarkup('FC2-PPV-7654321'));
        document.querySelector<HTMLButtonElement>(FC2_BUTTON)!.click();
        await vi.advanceTimersByTimeAsync(0);
        expect(fc2BreakerService.showFC2Dialog).toHaveBeenCalledTimes(1);
        const [movieId, carNum, url] = vi.mocked(fc2BreakerService.showFC2Dialog).mock.calls[0];
        expect(movieId).toBe('FC2-PPV-7654321');
        expect(carNum).toBe('FC2-PPV-7654321');
        expect(String(url)).toContain('/v/fc2-ppv-7654321');
    });
});