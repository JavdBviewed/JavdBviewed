/**
 * @file javbusListFeatures.ts
 * @description JavBus 列表功能接线（第一批）：入库胶囊、热度特效、演员水印、排序增强。
 *              逐卡装饰（胶囊/热度/水印）与页级排序行各自读自己的配置开关，禁用即撤；
 *              播放入口由 inlinePlayer/entries.ts 承担（站点门控已扩到 javbus），不在本文件。
 *              设计稿：Pencil 页 WymyA「优化稿 · JavBus 功能适配」。
 * @module features/listEnhancement
 */
import type { ExtensionSettings } from '../../../types';
import type { SitePage } from '../../../features/siteSupport';
import type { EnhancementHandle, InstallerContext } from '../../../apps/content/installers/types';
import { actorManager } from '../../actors';
import { newWorksManager } from '../../newWorks';
import { createActorDataCache, renderActorWatermark } from '../application/actorWatermark';
import { matchActorsFromTitle } from '../application/actorMatching';
import { ensureWatermarkStyles } from '../ui/styleInjection';
import { clearLibraryStatusBadges, ensureListTagContainer, renderLibraryStatusBadges } from '../../embyLibrary/content/statusBadges';
import { normalizeVideoCode } from '../../embyLibrary/domain/libraryIndex';
import { log } from '../../contentState';

/** 排序选择会话记忆键（滚动追加后保持、刷新后恢复）。 */
const SORT_MODE_KEY = 'javbus-list-sort-mode';
/** 原生顺序索引属性：排序恢复与同档稳定排序的基准。 */
const ORIG_INDEX_ATTR = 'data-x-javbus-orig-index';
/** 本功能注入样式的单点 id（热度描边/热门徽章、水印错位、排序行）。 */
const FEATURE_STYLE_ID = 'x-javbus-feature-style';
/** 卡片美化层样式单点 id（封面放大）；与功能层分离，关闭即撤。 */
const BEAUTIFY_STYLE_ID = 'x-javbus-beautify-style';

type JavbusSortMode = 'date' | 'rating' | 'hot';
const SORT_MODES: ReadonlyArray<{ mode: JavbusSortMode; label: string }> = [
    { mode: 'date', label: '日期' },
    { mode: 'rating', label: '评分' },
    { mode: 'hot', label: '热度' },
];

function isSortMode(value: unknown): value is JavbusSortMode {
    return value === 'date' || value === 'rating' || value === 'hot';
}

function readSortMode(): JavbusSortMode {
    try {
        const stored = window.sessionStorage.getItem(SORT_MODE_KEY);
        return isSortMode(stored) ? stored : 'date';
    } catch {
        return 'date';
    }
}

function writeSortMode(mode: JavbusSortMode): void {
    try {
        window.sessionStorage.setItem(SORT_MODE_KEY, mode);
    } catch {
        /* 会话记忆失败不阻断排序本身 */
    }
}

/** 封面左下是播放入口（bottom:8px、高25px），水印须在其上方；顶部被原生状态宿主占用，故 top-* 一律落到左下。 */
function resolveWatermarkPosition(configured: string | undefined): string {
    return configured === 'bottom-left' || configured === 'bottom-right' ? configured : 'bottom-left';
}

/** JavBus 列表卡番号：`.photo-info` 内第一枚 `<date>`（第二枚是发行日期）。 */
function readJavbusCode(item: HTMLElement): string {
    const raw = item.querySelector<HTMLElement>('.photo-info date')?.textContent || '';
    return normalizeVideoCode(raw) || raw.trim();
}

/** JavBus 列表卡标题：封面 `img[title]` 优先，回落信息区首行。 */
function readJavbusTitle(item: HTMLElement): string {
    const fromImg = item.querySelector<HTMLImageElement>('.photo-frame img')?.getAttribute('title');
    if (fromImg && fromImg.trim()) return fromImg.trim();
    const span = item.querySelector<HTMLElement>('.photo-info > span');
    return span ? (span.textContent || '').trim().split('\n')[0].trim() : '';
}

/** 热度触发：站点新种标记（今日新種/昨日新種）即「热门」；JavBus 列表卡无评分，阈值不适用。 */
function hasFreshReleaseMark(item: HTMLElement): boolean {
    const tagText = item.querySelector('.item-tag')?.textContent || '';
    return /今日新[種种]/.test(tagText) || /昨日新[種种]/.test(tagText);
}

function hotWeight(item: HTMLElement): number {
    const tagText = item.querySelector('.item-tag')?.textContent || '';
    if (/今日新[種种]/.test(tagText)) return 2;
    if (/昨日新[種种]/.test(tagText)) return 1;
    return 0;
}

function origIndexOf(item: HTMLElement): number {
    const parsed = Number.parseInt(item.getAttribute(ORIG_INDEX_ATTR) || '', 10);
    return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * JavBus 列表功能控制器。入库胶囊/热度/水印逐卡装配，排序行为页级；
 * 各件独立门控，禁用即撤，互不牵连。
 */
export function createJavbusListFeatures(ctx: InstallerContext, initialSettings: ExtensionSettings): EnhancementHandle {
    let settings = initialSettings;
    let disposed = false;
    let listRoot: HTMLElement | null = null;
    let sortRow: HTMLElement | null = null;
    let sortMode: JavbusSortMode = readSortMode();
    let origCounter = 0;
    let appendObserver: MutationObserver | null = null;

    const actorDataCache = createActorDataCache({
        getAllActors: () => actorManager.getAllActorsIndex(),
        getSubscriptions: () => newWorksManager.getSubscriptions(),
        logger: log,
    });

    // 「列表增强」主开关压制水印/排序/热度（与 JavDB 遗留管线同口径）；入库胶囊走自己的资料库开关，不受主开关压制。
    function masterEnabled(): boolean {
        return settings.listEnhancement?.enabled !== false;
    }

    // —— 样式（单点注入，选择器只在对应 data/类存在时命中）——
    function ensureFeatureStyle(): void {
        if (document.getElementById(FEATURE_STYLE_ID)) return;
        const style = document.createElement('style');
        style.id = FEATURE_STYLE_ID;
        style.textContent = `
            #waterfall .item[data-popularity-level] .movie-box { border: 1.5px solid #F5A623; }
            #waterfall .item[data-popularity-level] .photo-frame { position: relative; }
            #waterfall .item[data-popularity-level] .photo-frame::after {
                content: '热门'; position: absolute; right: 6px; bottom: 6px; z-index: 3;
                padding: 0 7px; border-radius: 999px; background: #F5A623; color: #fff;
                font-size: 11px; font-weight: 600; line-height: 16px; pointer-events: none;
                box-shadow: 0 1px 2px rgba(0,0,0,0.25);
            }
            #waterfall .x-actor-wm.pos-bottom-left { bottom: 38px; }
            .x-javbus-sort-row { display: flex; justify-content: center; align-items: center; gap: 8px; padding: 12px 0 4px; }
            .x-javbus-sort-btn {
                padding: 3px 14px; border: 1px solid #d5d5d5; border-radius: 999px;
                background: #fff; color: #444; font-size: 13px; line-height: 20px; cursor: pointer;
            }
            .x-javbus-sort-btn:hover { border-color: #15803d; color: #15803d; }
            .x-javbus-sort-btn.is-selected { background: #15803d; border-color: #15803d; color: #fff; }
        `;
        document.head.appendChild(style);
    }

    // —— 卡片美化层（参考油猴「JAVBUS 封面大图 / larger thumbnails」）——
    // 基础美化先于功能层：封面换源图（/pics/thumb/<h>.jpg → /pics/cover/<h>_b.jpg，800px 源）并放大卡片，
    // 我们的排序行/热度/水印/播放/胶囊再叠在美化后的卡片上。源图加载失败回落缩略图。
    function beautifyEnabled(): boolean {
        return settings.listEnhancement?.enableCardBeautify !== false;
    }

    function ensureBeautifyStyle(): void {
        const existing = document.getElementById(BEAUTIFY_STYLE_ID);
        if (!beautifyEnabled()) {
            existing?.remove();
            return;
        }
        if (existing) return;
        const style = document.createElement('style');
        style.id = BEAUTIFY_STYLE_ID;
        // 放大系数 1.3：卡宽 167→217、封面高 200→260（保持原生 0.835 宽高比）；窄屏（≤479px）保持原生 125px 不放大。
        style.textContent = `
            @media (min-width: 480px) {
                #waterfall .item .movie-box { width: 217px; }
                #waterfall .item .photo-frame { height: 260px; }
            }
        `;
        document.head.appendChild(style);
    }

    /** 封面换源图：缩略图 147px 换 800px 源图，放大后仍清晰；失败回落缩略图且不重复替换。 */
    function applyCoverBigImage(item: HTMLElement): void {
        const img = item.querySelector<HTMLImageElement>('.photo-frame img');
        if (!img) return;
        const current = img.getAttribute('src') || '';
        if (!/\/pics\/thumb\//.test(current)) return;
        if (img.dataset.coverBigImage === '1') return;
        img.dataset.coverBigImage = '1';
        const source = current.replace('/pics/thumb/', '/pics/cover/').replace(/\.jpg$/, '_b.jpg');
        img.addEventListener('error', () => {
            img.dataset.coverBigImage = '';
            img.setAttribute('src', current);
        }, { once: true });
        img.setAttribute('src', source);
    }

    // —— 入库胶囊 ——
    function applyLibraryPills(item: HTMLElement): void {
        const code = readJavbusCode(item);
        if (!code) {
            clearLibraryStatusBadges(item);
            return;
        }
        const container = ensureListTagContainer(item);
        if (container) renderLibraryStatusBadges(container, code, 'list');
    }

    // —— 热度特效 ——
    function applyPopularity(item: HTMLElement): void {
        item.removeAttribute('data-popularity-level');
        if (!masterEnabled() || !settings.listEnhancement?.popularityEffects?.enabled) return;
        if (hasFreshReleaseMark(item)) item.setAttribute('data-popularity-level', '1');
    }

    // —— 演员水印 ——
    function applyWatermark(item: HTMLElement): void {
        const cover = item.querySelector<HTMLElement>('.photo-frame');
        if (!cover) return;
        if (!masterEnabled() || !settings.listEnhancement?.enableActorWatermark) {
            cover.querySelector('.x-actor-wm')?.remove();
            return;
        }
        ensureWatermarkStyles();
        const title = readJavbusTitle(item);
        void (async () => {
            try {
                const [actorIndex, subscribed] = await Promise.all([
                    actorDataCache.ensureActorIndex(),
                    actorDataCache.ensureSubscriptions(),
                ]);
                if (disposed || !item.isConnected) return;
                const actors = matchActorsFromTitle(title, actorIndex).slice(0, 6);
                if (actors.length === 0) {
                    cover.querySelector('.x-actor-wm')?.remove();
                    return;
                }
                renderActorWatermark(cover, actors.map(actor => ({
                    actor,
                    isBlack: !!actor.blacklisted,
                    isSub: subscribed.has(actor.id),
                })), {
                    opacity: settings.listEnhancement?.actorWatermarkOpacity ?? 0.8,
                    position: resolveWatermarkPosition(settings.listEnhancement?.actorWatermarkPosition),
                });
            } catch {
                /* 演员索引未就绪时静默，下次 refresh 重试 */
            }
        })();
    }

    // —— 排序 ——
    function ensureOrigIndex(item: HTMLElement): void {
        if (!item.hasAttribute(ORIG_INDEX_ATTR)) item.setAttribute(ORIG_INDEX_ATTR, String(origCounter++));
    }

    function updateSortButtons(): void {
        if (!sortRow) return;
        sortRow.querySelectorAll<HTMLElement>('.x-javbus-sort-btn').forEach(button => {
            const mode = button.dataset.sortMode as JavbusSortMode | undefined;
            const active = mode === sortMode;
            button.classList.toggle('is-selected', active);
            button.textContent = `${button.dataset.sortLabel || ''}${active ? ' ▾' : ''}`;
        });
    }

    async function readRatings(items: HTMLElement[]): Promise<Map<HTMLElement, number | null>> {
        const map = new Map<HTMLElement, number | null>();
        await Promise.all(items.map(async item => {
            const code = readJavbusCode(item);
            if (!code) { map.set(item, null); return; }
            try {
                const response = await chrome.runtime.sendMessage({ type: 'DB:VIEWED_GET', payload: { id: code } });
                const rating = response?.success && response.record ? response.record.rating : null;
                map.set(item, typeof rating === 'number' && Number.isFinite(rating) ? rating : null);
            } catch {
                map.set(item, null);
            }
        }));
        return map;
    }

    async function computeSorted(items: HTMLElement[]): Promise<HTMLElement[]> {
        if (sortMode === 'rating') {
            const ratings = await readRatings(items);
            return [...items].sort((a, b) => {
                const ra = ratings.get(a) ?? null;
                const rb = ratings.get(b) ?? null;
                if (ra === null && rb === null) return origIndexOf(a) - origIndexOf(b);
                if (ra === null) return 1;
                if (rb === null) return -1;
                if (rb !== ra) return rb - ra;
                return origIndexOf(a) - origIndexOf(b);
            });
        }
        if (sortMode === 'hot') {
            return [...items].sort((a, b) => {
                const wa = hotWeight(a);
                const wb = hotWeight(b);
                if (wb !== wa) return wb - wa;
                return origIndexOf(a) - origIndexOf(b);
            });
        }
        return [...items].sort((a, b) => origIndexOf(a) - origIndexOf(b));
    }

    async function applySortMode(): Promise<void> {
        const root = listRoot;
        if (!root || disposed) return;
        const items = Array.from(root.querySelectorAll<HTMLElement>('.item'));
        if (items.length === 0) return;
        items.forEach(ensureOrigIndex);
        const sorted = await computeSorted(items);
        if (disposed) return;
        // 已在目标顺序则跳过重排：避免 appendChild 触发自身 MutationObserver 造成回环
        const current = Array.from(root.querySelectorAll<HTMLElement>('.item'));
        if (current.length === sorted.length && current.every((item, index) => item === sorted[index])) return;
        sorted.forEach(item => root.appendChild(item));
        ctx.cardLayout?.schedule();
    }

    function ensureSortRow(root: HTMLElement): void {
        sortRow?.remove();
        sortRow = null;
        if (!masterEnabled() || !settings.listEnhancement?.sorting?.enabled) return;
        const row = document.createElement('div');
        row.className = 'x-javbus-sort-row';
        for (const { mode, label } of SORT_MODES) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'x-javbus-sort-btn';
            button.dataset.sortMode = mode;
            button.dataset.sortLabel = label;
            button.addEventListener('click', () => {
                if (sortMode === mode) return;
                sortMode = mode;
                writeSortMode(mode);
                updateSortButtons();
                void applySortMode();
            });
            row.appendChild(button);
        }
        root.parentElement?.insertBefore(row, root);
        sortRow = row;
        updateSortButtons();
        void applySortMode();
    }

    // —— 逐卡处理 ——
    function processCards(): void {
        if (!listRoot) return;
        const items = Array.from(listRoot.querySelectorAll<HTMLElement>('.item'));
        for (const item of items) {
            if (!item.isConnected) continue;
            applyCoverBigImage(item);
            applyLibraryPills(item);
            applyPopularity(item);
            applyWatermark(item);
        }
    }

    function bindListRoot(page: SitePage): boolean {
        const root = (page.bindings.list?.root ?? null) as HTMLElement | null;
        if (page.snapshot.kind !== 'list' || !root) return false;
        if (root === listRoot) return true;
        listRoot = root;
        origCounter = 0;
        appendObserver?.disconnect();
        appendObserver = new MutationObserver(() => {
            if (disposed || sortMode === 'date') return;
            void applySortMode();
        });
        appendObserver.observe(root, { childList: true });
        return true;
    }

    function clearAll(): void {
        sortRow?.remove();
        sortRow = null;
        appendObserver?.disconnect();
        appendObserver = null;
        listRoot = null;
        document.getElementById(FEATURE_STYLE_ID)?.remove();
        document.getElementById(BEAUTIFY_STYLE_ID)?.remove();
    }

    return {
        update(page: SitePage): void {
            if (disposed) return;
            if (!bindListRoot(page)) {
                // 详情/未支持页：撤排序行与样式，逐卡装饰随 DOM 自然消失
                sortRow?.remove();
                sortRow = null;
                appendObserver?.disconnect();
                appendObserver = null;
                listRoot = null;
                return;
            }
            ensureFeatureStyle();
            ensureBeautifyStyle();
            if (listRoot) ensureSortRow(listRoot);
            processCards();
        },
        refresh(): void {
            if (disposed) return;
            processCards();
            void applySortMode();
        },
        reconfigure(next: ExtensionSettings): void {
            settings = next;
            if (disposed) return;
            if (listRoot) {
                ensureFeatureStyle();
                ensureBeautifyStyle();
                ensureSortRow(listRoot);
                processCards();
                void applySortMode();
            }
        },
        dispose(): void {
            disposed = true;
            clearAll();
            actorDataCache.clear();
        },
    };
}