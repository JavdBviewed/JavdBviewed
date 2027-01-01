/**
 * @file titleBatchTranslate.test.ts
 * @description 列表页标题批量翻译（P1-c）契约：
 *   - 缓存键 x-javbus-title-zh:<番号>，命中即写回不发请求，未命中翻译后按键落盘；
 *   - 翻译失败最多重试一次（不重试超过一次），不写缓存；
 *   - 已译番号（译文戳）重复点击跳过；
 *   - 批量并发上限 3；
 *   - 「译」入口出现在排序行排序按钮之后（与排序按钮同类名），受列表增强主开关压制。
 * @module tests/dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startSiteContent } from '../../apps/extension/src/apps/content/siteContent';
import { selectContentRuntime } from '../../apps/extension/src/apps/content/contentSiteRouting';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
import { getSettings } from '../../apps/extension/src/utils/storage';
import { defaultDataAggregator } from '../../apps/extension/src/features/dataAggregator';
import {
    TITLE_ZH_CACHE_PREFIX,
    titleZhCacheKey,
    translateListTitles,
} from '../../apps/extension/src/features/listEnhancement/titleBatchTranslate';

vi.mock('../../apps/extension/src/features/dataAggregator', () => ({
    defaultDataAggregator: {
        translateText: vi.fn(),
        translateTextWithAI: vi.fn(),
        getEnhancedVideoInfo: vi.fn(),
        updateConfig: vi.fn(),
        updateAITranslatorConfig: vi.fn(),
    },
}));

vi.mock('../../apps/extension/src/utils/storage', () => ({ getSettings: vi.fn() }));

const TITLE_ORIGINAL = 'ABC-001 测试标题';

const cardHtml = (code: string, title: string) =>
    `<div class="item" data-test-id="${code}"><a class="movie-box" href="/${code}">`
    + `<div class="photo-frame"><img src="https://example.invalid/${code}.jpg" title="${title}"></div>`
    + `<div class="photo-info"><span>${title}<br><date>${code}</date></span></div></a></div>`;

let settings: typeof DEFAULT_SETTINGS;
let dispose: (() => void) | undefined;
let storageState: Record<string, string>;

/** 桩 chrome.storage.local：get 按番号查内存表，set 写回内存表（命中/落盘断言共用同一份状态）。 */
function stubStorage(initial: Record<string, string> = {}): void {
    storageState = { ...initial };
    vi.spyOn(chrome.storage.local, 'get').mockImplementation(((keys: string[], callback: (items: Record<string, unknown>) => void) => {
        const items: Record<string, unknown> = {};
        for (const key of keys) {
            if (Object.prototype.hasOwnProperty.call(storageState, key)) items[key] = storageState[key];
        }
        callback(items);
    }) as typeof chrome.storage.local.get);
    vi.spyOn(chrome.storage.local, 'set').mockImplementation(((payload: Record<string, unknown>, callback?: () => void) => {
        Object.assign(storageState, payload);
        callback?.();
    }) as typeof chrome.storage.local.set);
}

function translateOk(text: string): void {
    vi.mocked(defaultDataAggregator.translateText).mockResolvedValue({
        success: true,
        data: { originalText: text, translatedText: `${text} 中文`, sourceLanguage: 'ja', targetLanguage: 'zh-CN', service: 'mock', timestamp: Date.now() },
        source: 'DataAggregator',
        timestamp: Date.now(),
    });
}

function translateFail(): void {
    vi.mocked(defaultDataAggregator.translateText).mockResolvedValue({
        success: false,
        error: '服务不可用',
        source: 'DataAggregator',
        timestamp: Date.now(),
    });
}

function start(): void {
    const target = selectContentRuntime(settings, { url: location.href, document, pageInstanceId: 'title-batch-translate' });
    if (target.kind !== 'site') throw new Error('Expected JavBus content');
    dispose = startSiteContent(settings, target);
}

const flush = async (ms = 0): Promise<void> => { await vi.advanceTimersByTimeAsync(ms); };

const translateButton = (): HTMLButtonElement | null =>
    document.querySelector<HTMLElement>('.x-javbus-sort-row [data-translate-title]') as HTMLButtonElement | null;

const firstImg = (): HTMLImageElement | null =>
    document.querySelector<HTMLImageElement>('.item .photo-frame img');

beforeEach(() => {
    vi.useFakeTimers();
    settings = structuredClone(DEFAULT_SETTINGS);
    settings.routes.javbus = { primary: location.origin, alternatives: [] };
    settings.routes.javdb = { primary: 'https://javdb.com', alternatives: [] };
    settings.emby.recognitionEnabled = false;
    settings.userExperience.enableContentFilter = false;
    settings.listEnhancement.enabled = true;
    settings.listEnhancement.sorting.enabled = true;
    history.replaceState(null, '', '/');
    document.body.innerHTML = `<div id="waterfall">${cardHtml('ABC-001', TITLE_ORIGINAL)}${cardHtml('DEF-002', 'DEF-002 测试标题')}</div>`;
    (window as unknown as { jQuery?: unknown }).jQuery = () => ({ data: () => ({ options: { itemSelector: '.item' }, reload: vi.fn(), reloadItems: vi.fn(), layout: vi.fn() }) });
    vi.mocked(getSettings).mockResolvedValue(settings);
    vi.mocked(chrome.runtime.onMessage.addListener).mockImplementation(() => undefined);
    vi.mocked(chrome.runtime.sendMessage).mockImplementation(((message: unknown, callback?: (response: unknown) => void) => {
        callback?.({ success: true });
    }) as typeof chrome.runtime.sendMessage);
    stubStorage();
    translateOk(TITLE_ORIGINAL);
});

afterEach(() => {
    dispose?.(); dispose = undefined;
    delete (window as unknown as { jQuery?: unknown }).jQuery;
    vi.useRealTimers();
    history.replaceState(null, '', '/');
    document.body.replaceChildren();
    document.getElementById('x-javbus-feature-style')?.remove();
    document.getElementById('x-javbus-beautify-style')?.remove();
});

describe('批量翻译缓存', () => {
    it('缓存键为 x-javbus-title-zh:<番号>，命中即写回不发请求、不重复落盘', async () => {
        expect(TITLE_ZH_CACHE_PREFIX).toBe('x-javbus-title-zh');
        expect(titleZhCacheKey('ABC-001')).toBe('x-javbus-title-zh:ABC-001');
        stubStorage({
            'x-javbus-title-zh:ABC-001': 'ABC-001 中文标题',
            'x-javbus-title-zh:DEF-002': 'DEF-002 中文标题',
        });
        start();
        await flush();
        translateButton()?.click();
        await flush();
        // 两卡番号都命中缓存：一次请求都不发
        expect(vi.mocked(defaultDataAggregator.translateText)).not.toHaveBeenCalled();
        const img = firstImg();
        expect(img?.getAttribute('title')).toBe('ABC-001 中文标题');
        expect(img?.getAttribute('data-x-title-orig')).toBe(TITLE_ORIGINAL);
        expect(img?.getAttribute('data-x-title-zh')).toBe('ABC-001 中文标题');
        // 缓存命中不再落盘
        expect(vi.mocked(chrome.storage.local.set)).not.toHaveBeenCalled();
    });

    it('缓存未命中时请求翻译并按番号键落盘', async () => {
        start();
        await flush();
        translateButton()?.click();
        await flush();
        expect(vi.mocked(defaultDataAggregator.translateText)).toHaveBeenCalledWith(TITLE_ORIGINAL);
        expect(vi.mocked(chrome.storage.local.set)).toHaveBeenCalledWith(
            { 'x-javbus-title-zh:ABC-001': `${TITLE_ORIGINAL} 中文` },
            expect.any(Function),
        );
        expect(firstImg()?.getAttribute('title')).toBe(`${TITLE_ORIGINAL} 中文`);
    });

    it('翻译失败最多重试一次，不写缓存、不回写译文', async () => {
        translateFail();
        start();
        await flush();
        translateButton()?.click();
        await flush();
        // 每张卡：首次 + 1 次重试 = 2 次；共 2 张卡 = 4 次，不重试超过一次
        expect(vi.mocked(defaultDataAggregator.translateText)).toHaveBeenCalledTimes(4);
        const img = firstImg();
        expect(img?.getAttribute('title')).toBe(TITLE_ORIGINAL);
        expect(img?.getAttribute('data-x-title-zh')).toBeNull();
        expect(vi.mocked(chrome.storage.local.set)).not.toHaveBeenCalled();
    });

    it('已译番号重复点击跳过，不再请求也不再落盘', async () => {
        start();
        await flush();
        const button = translateButton();
        button?.click();
        await flush();
        expect(vi.mocked(defaultDataAggregator.translateText)).toHaveBeenCalledTimes(2);
        button?.click();
        await flush();
        // 译文戳命中跳过：请求与落盘都停在第一轮
        expect(vi.mocked(defaultDataAggregator.translateText)).toHaveBeenCalledTimes(2);
        expect(vi.mocked(chrome.storage.local.set)).toHaveBeenCalledTimes(2);
        expect(button?.textContent).toBe('译');
    });

    it('批量并发上限为 3', async () => {
        document.body.innerHTML = `<div id="waterfall">${['A-001', 'B-002', 'C-003', 'D-004', 'E-005']
            .map(code => cardHtml(code, `${code} 标题`)).join('')}</div>`;
        let active = 0;
        let maxActive = 0;
        vi.mocked(defaultDataAggregator.translateText).mockImplementation(((text: string) => {
            active += 1;
            maxActive = Math.max(maxActive, active);
            return new Promise(resolve => {
                setTimeout(() => {
                    active -= 1;
                    resolve({ success: true, data: { originalText: text, translatedText: `${text} 中文`, sourceLanguage: 'ja', targetLanguage: 'zh-CN', service: 'mock', timestamp: Date.now() }, source: 'DataAggregator', timestamp: Date.now() });
                }, 0);
            });
        }) as typeof defaultDataAggregator.translateText);
        const cards = Array.from(document.querySelectorAll<HTMLElement>('.item'));
        // 翻译在 setTimeout 中落定：先发起批次再推进假定时器，否则假时钟下永不落定。
        const pending = translateListTitles({
            cards,
            titleSelectors: ['.photo-frame img[title]', '.photo-info > span'],
            readCode: card => card.querySelector('.photo-info date')?.textContent?.trim() ?? '',
            provider: 'traditional',
        });
        await flush(50);
        const summary = await pending;
        expect(maxActive).toBe(3);
        expect(summary.translated).toBe(5);
        expect(summary.failed).toBe(0);
    });
});

describe('批量入口与门控', () => {
    it('「译」入口出现在排序行排序按钮之后，与排序按钮同类名', async () => {
        start();
        await flush();
        const row = document.querySelector<HTMLElement>('.x-javbus-sort-row');
        expect(row).not.toBeNull();
        const button = row?.querySelector<HTMLButtonElement>('[data-translate-title]');
        expect(button?.tagName).toBe('BUTTON');
        // 与排序按钮同构：同类名、同位置（排序按钮之后）
        expect(button?.className).toBe('x-javbus-sort-btn');
        expect(button?.previousElementSibling?.className).toBe('x-javbus-sort-btn');
        expect(button?.previousElementSibling?.dataset.sortMode).toBe('hot');
        expect(button?.textContent).toBe('译');
        // 点击后忙态复位
        button?.click();
        await flush();
        expect(button?.textContent).toBe('译');
    });

    it('主开关关闭时「译」入口被压制，排序行仍在', async () => {
        settings.userExperience.enableListEnhancement = false;
        start();
        await flush();
        const row = document.querySelector<HTMLElement>('.x-javbus-sort-row');
        expect(row).not.toBeNull();
        expect(row?.querySelector('[data-translate-title]')).toBeNull();
    });

    it('列表增强域开关关闭时排序行整体不出现，入口随无', async () => {
        settings.listEnhancement.enabled = false;
        start();
        await flush();
        expect(document.querySelector('.x-javbus-sort-row')).toBeNull();
        expect(document.querySelector('[data-translate-title]')).toBeNull();
    });
});