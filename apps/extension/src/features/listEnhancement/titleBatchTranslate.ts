/**
 * @file titleBatchTranslate.ts
 * @description 列表页标题批量翻译（P1-c）：排序行末尾的「译」入口对当前列表卡标题批量出中文。
 *              译文写回标题宿主：宿主带 title/alt 属性（JavBus/AVMOO 封面 img）时译文写入该属性；
 *              文本宿主（如 JavBus .photo-info > span）只替换承载原文的首个文本节点，
 *              保留番号与标签等兄弟子节点；原英文保留在 data-x-title-orig，
 *              译文戳 data-x-title-zh 供重复点击跳过。
 *              译文按番号缓存（chrome.storage.local，键 x-javbus-title-zh:<番号>）：
 *              命中即写回不发请求；失败最多重试一次且不写缓存；缓存写入失败不阻断回写。
 *              并发上限 3：AI 翻译链路现有控制只有速率限制（features/ai/rateLimiter.ts
 *              的分钟/小时请求数），没有并发闸，故按任务口径自限。
 * @module features/listEnhancement
 */
import { defaultDataAggregator } from '../dataAggregator';

/** 翻译提供方：与单标题翻译（installers/titleTranslation.ts）同一口径。 */
export type TitleTranslateProvider = 'traditional' | 'ai';

/** 译文缓存键前缀（chrome.storage.local）。 */
export const TITLE_ZH_CACHE_PREFIX = 'x-javbus-title-zh';

/** 批量翻译并发上限：AI 翻译链路无并发控制，限 3。 */
export const TITLE_BATCH_CONCURRENCY = 3;

/** 单标题翻译失败后的重试次数上限（不重试超过一次）。 */
export const TITLE_BATCH_MAX_RETRY = 1;

/** 已译标记：译文写回后留在标题宿主上，重复点击据此跳过。 */
export const TITLE_ZH_MARK_ATTR = 'data-x-title-zh';

/** 原英文保留位：首次翻译时写入，标题宿主原文不丢。 */
export const TITLE_ZH_ORIG_ATTR = 'data-x-title-orig';

/** 缓存键：x-javbus-title-zh:<番号>。 */
export function titleZhCacheKey(code: string): string {
    return `${TITLE_ZH_CACHE_PREFIX}:${code}`;
}

/** storage.local.get 的回调形态封装：真实 chrome 与测试桩都按回调交付，同步抛错视为未命中。 */
function storageGet(keys: string[]): Promise<Record<string, unknown>> {
    return new Promise(resolve => {
        try {
            chrome.storage.local.get(keys, items => resolve((items ?? {}) as Record<string, unknown>));
        } catch {
            resolve({});
        }
    });
}

/** storage.local.set 的回调形态封装：配额/序列化失败吞掉，缓存写入不阻断调用方。 */
function storageSet(payload: Record<string, unknown>): Promise<void> {
    return new Promise(resolve => {
        try {
            chrome.storage.local.set(payload, () => resolve());
        } catch {
            resolve();
        }
    });
}

/** 读译文缓存：空番号、缺键、非字符串或非空串以外一律按未命中处理。 */
export async function readTitleZhCache(code: string): Promise<string | undefined> {
    if (!code) return undefined;
    const items = await storageGet([titleZhCacheKey(code)]);
    const value = items[titleZhCacheKey(code)];
    return typeof value === 'string' && value !== '' ? value : undefined;
}

/** 写译文缓存：失败不阻断——译文已回写 DOM，落盘只为下次点击加速。 */
export async function writeTitleZhCache(code: string, translated: string): Promise<void> {
    if (!code) return;
    await storageSet({ [titleZhCacheKey(code)]: translated });
}

/** 调一次翻译服务：提供方沿用单标题口径（traditional → translateText，ai → translateTextWithAI）。 */
async function callTranslate(text: string, provider: TitleTranslateProvider): Promise<string | undefined> {
    const response = provider === 'ai'
        ? await defaultDataAggregator.translateTextWithAI(text)
        : await defaultDataAggregator.translateText(text);
    return response?.success ? response.data?.translatedText : undefined;
}

/**
 * 单标题翻译（带重试上限）：首次失败后最多再试 TITLE_BATCH_MAX_RETRY 次，
 * 仍失败返回 undefined——不写缓存也不回写，下次点击可重新开始。
 */
export async function translateTitleWithRetry(text: string, provider: TitleTranslateProvider): Promise<string | undefined> {
    const first = await callTranslate(text, provider);
    if (first) return first;
    for (let attempt = 0; attempt < TITLE_BATCH_MAX_RETRY; attempt += 1) {
        const retry = await callTranslate(text, provider);
        if (retry) return retry;
    }
    return undefined;
}

/** 标题宿主与其原文（口径同 javbusListFeatures.readTitle：title 属性 → alt → 文本，取首个非空）。 */
export interface TitleHost {
    element: HTMLElement;
    original: string;
}

/** 在列表卡内找标题宿主：按选择器顺序取首个标题文本非空的元素。 */
export function findTitleHost(card: HTMLElement, titleSelectors: readonly string[]): TitleHost | null {
    for (const selector of titleSelectors) {
        const element = card.querySelector<HTMLElement>(selector);
        if (!element) continue;
        const original = (element.getAttribute('title') || element.getAttribute('alt') || element.textContent || '').trim();
        if (original) return { element, original };
    }
    return null;
}

/**
 * 译文写回标题宿主：
 * - 原英文首次保留到 data-x-title-orig；
 * - 译文戳 data-x-title-zh，重复点击据此跳过；
 * - 宿主带 title/alt 属性（封面 img）时译文写入该属性；
 * - 文本宿主只替换承载原文的首个文本节点，保留番号与标签等兄弟子节点；
 *   无匹配文本节点时退化为整体替换，仍无文本节点则不动。
 */
export function applyTitleTranslation(host: HTMLElement, original: string, translated: string): void {
    if (host.getAttribute(TITLE_ZH_MARK_ATTR) === translated) return;
    if (!host.hasAttribute(TITLE_ZH_ORIG_ATTR)) host.setAttribute(TITLE_ZH_ORIG_ATTR, original);
    host.setAttribute(TITLE_ZH_MARK_ATTR, translated);
    if (host.hasAttribute('title')) {
        host.setAttribute('title', translated);
        return;
    }
    if (host.hasAttribute('alt')) {
        host.setAttribute('alt', translated);
        return;
    }
    const textNodes = Array.from(host.childNodes).filter(
        node => node.nodeType === Node.TEXT_NODE && (node.textContent ?? '').trim() !== ''
    );
    const exact = textNodes.find(node => (node.textContent ?? '').trim() === original);
    if (exact) {
        exact.textContent = translated;
        return;
    }
    if ((host.textContent ?? '').trim() === original) {
        host.textContent = translated;
        return;
    }
    const first = textNodes[0];
    if (first) first.textContent = translated;
}

/** 批量翻译输入：卡片快照、宿主选择器、番号读取、提供方与并发上限。 */
export interface TitleBatchTranslateOptions {
    /** 当前列表卡（点击时取快照）。 */
    cards: HTMLElement[];
    /** 标题宿主候选选择器（站点档案提供）。 */
    titleSelectors: readonly string[];
    /** 卡片番号（站点档案选择器 + normalizeVideoCode）。 */
    readCode: (card: HTMLElement) => string;
    /** 翻译提供方。 */
    provider: TitleTranslateProvider;
    /** 并发上限，缺省 TITLE_BATCH_CONCURRENCY。 */
    concurrency?: number;
}

/** 批量翻译结果统计。 */
export interface TitleBatchTranslateSummary {
    total: number;
    /** 本轮新译（缓存未命中且成功）。 */
    translated: number;
    /** 缓存命中。 */
    cached: number;
    /** 失败（已重试至上限）。 */
    failed: number;
    /** 已译跳过（译文戳命中）。 */
    skipped: number;
}

/**
 * 批量翻译列表卡标题：并发池按序取卡，同番号共享在途请求只发一次。
 * 已译标记与缓存命中不发请求；成功即回写 DOM 并异步落盘缓存。
 */
export async function translateListTitles(options: TitleBatchTranslateOptions): Promise<TitleBatchTranslateSummary> {
    const limit = Math.max(1, options.concurrency ?? TITLE_BATCH_CONCURRENCY);
    const summary: TitleBatchTranslateSummary = { total: options.cards.length, translated: 0, cached: 0, failed: 0, skipped: 0 };
    // 同番号在途共享：并发泵撞上同一番号时复用同一请求，落定即移除。
    const inflight = new Map<string, Promise<string | undefined>>();
    const queue = options.cards;
    let cursor = 0;
    const pump = async (): Promise<void> => {
        while (cursor < queue.length) {
            const card = queue[cursor];
            cursor += 1;
            if (!card?.isConnected) continue;
            const host = findTitleHost(card, options.titleSelectors);
            if (!host) continue;
            if (host.element.getAttribute(TITLE_ZH_MARK_ATTR) !== null) {
                summary.skipped += 1;
                continue;
            }
            const code = options.readCode(card);
            let translated: string | undefined;
            let fromCache = false;
            if (code) {
                const cached = await readTitleZhCache(code);
                if (cached) {
                    translated = cached;
                    fromCache = true;
                }
            }
            if (!translated && code) {
                const pending = inflight.get(code);
                if (pending) {
                    translated = await pending;
                } else {
                    const task = translateTitleWithRetry(host.original, options.provider);
                    inflight.set(code, task);
                    translated = await task;
                    inflight.delete(code);
                }
            } else if (!translated) {
                translated = await translateTitleWithRetry(host.original, options.provider);
            }
            if (!translated) {
                summary.failed += 1;
                continue;
            }
            if (!host.element.isConnected) continue;
            applyTitleTranslation(host.element, host.original, translated);
            if (code && !fromCache) void writeTitleZhCache(code, translated);
            if (fromCache) summary.cached += 1;
            else summary.translated += 1;
        }
    };
    await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, () => pump()));
    return summary;
}

/** 「译」入口输入：类名与排序按钮同构；门控、卡源、番号与提供方由接线方注入。 */
export interface TitleTranslateButtonOptions {
    /** 与排序按钮同类名（样式同构，不新增面板）。 */
    sortBtnClass: string;
    /** 列表增强主开关（isListEnhancementEnabled 单一入口）；关闭时点击不发起。 */
    isMasterEnabled: () => boolean;
    /** 点击时取当前列表卡。 */
    getCards: () => HTMLElement[];
    /** 卡片番号（normalizeVideoCode 后）。 */
    readCode: (card: HTMLElement) => string;
    /** 标题宿主候选选择器。 */
    titleSelectors: readonly string[];
    /** 翻译提供方（沿用单标题口径）。 */
    provider: () => TitleTranslateProvider;
}

/**
 * 创建「译」入口：空闲文案「译」、在途文案「…」，在途期间重复点击忽略。
 * dataset.translateTitle 是排序行 updateSortButtons 跳过文案覆写的识别标记。
 */
export function createTitleTranslateButton(options: TitleTranslateButtonOptions): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = options.sortBtnClass;
    button.dataset.translateTitle = '1';
    button.textContent = '译';
    button.title = '批量翻译当前列表标题为中文';
    button.addEventListener('click', () => {
        if (!options.isMasterEnabled()) return;
        if (button.dataset.busy === '1') return;
        button.dataset.busy = '1';
        button.textContent = '…';
        void (async () => {
            try {
                await translateListTitles({
                    cards: options.getCards(),
                    titleSelectors: options.titleSelectors,
                    readCode: options.readCode,
                    provider: options.provider(),
                });
            } finally {
                delete button.dataset.busy;
                button.textContent = '译';
            }
        })();
    });
    return button;
}