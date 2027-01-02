/**
 * @file javbusListFeatures.ts
 * @description 站点列表功能接线：入库胶囊、热度特效、演员水印、排序增强 + 卡片美化层。
 *              JavBus / AVMOO / JAVLibrary 共用一套逻辑，站点差异收在 {@link ListSiteProfile}
 *              （卡片/封面/番号/标题选择器、封面源图变换、热度标记、样式 id、排序行类名）。
 *              逐卡装饰与页级排序行各自读自己的配置开关，禁用即撤；播放入口由 inlinePlayer/entries.ts 承担。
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
import { ensureCoverHost } from '../../../utils/coverHost';
import { clearLibraryStatusBadges, ensureListTagContainer, renderLibraryStatusBadges } from '../../embyLibrary/content/statusBadges';
import { normalizeVideoCode } from '../../embyLibrary/domain/libraryIndex';
import { log } from '../../contentState';
import { contentFilterManager } from '../../contentFilter';
import { isListEnhancementEnabled } from '../../../shared/utils/listEnhancementGates';
import { createTitleTranslateButton } from '../titleBatchTranslate';
import { createBulkMagnetExtractMount } from '../bulkMagnetExtract';
import { createBulkStatusModeMount } from '../bulkStatusMode';
import { createTagRowHighlightMount } from '../tagRowHighlight';
import { createShortCommentPopupMount } from '../shortCommentPopup';
import { createCoverGalleryMount } from '../coverGallery';
import { createCoverActionsMount } from '../coverActions';
import { createPageJumpControlMount } from '../pageJumpControl';
import type { BulkMagnetExtractMount } from '../bulkMagnetExtract';
import type { BulkStatusModeMount } from '../bulkStatusMode';
import type { TagRowHighlightMount } from '../tagRowHighlight';
import type { ShortCommentPopupMount } from '../shortCommentPopup';
import type { CoverGalleryMount } from '../coverGallery';
import type { CoverActionsMount } from '../coverActions';
import type { PageJumpMount } from '../pageJumpControl';

type SortMode = 'date' | 'rating' | 'hot';
const SORT_MODES: ReadonlyArray<{ mode: SortMode; label: string }> = [
    { mode: 'date', label: '日期' },
    { mode: 'rating', label: '评分' },
    { mode: 'hot', label: '热度' },
];

function isSortMode(value: unknown): value is SortMode {
    return value === 'date' || value === 'rating' || value === 'hot';
}

/**
 * 站点列表差异档案：同一套排序/水印/胶囊/美化逻辑在不同站点的选择器与素材变换。
 * 新站接入只需补一份档案，不必复制控制器。
 */
export interface ListSiteProfile {
    siteId: string;
    /** 列表卡选择器（observeMovieCards 与逐卡处理都用它） */
    cardSelector: string;
    /** 封面容器（水印/播放入口的挂载宿主，需可定位） */
    coverSelector: string;
    /** 封面 img 选择器（源图替换作用对象） */
    imgSelector: string;
    /** 番号元素选择器 */
    codeSelector: string;
    /** 标题候选选择器（按序取首个非空） */
    titleSelectors: string[];
    /** 热度触发：站点新种/热门标记命中即「热门」 */
    popularityMark: (item: HTMLElement) => boolean;
    /** 热度排序权重（越大越热） */
    hotWeight: (item: HTMLElement) => number;
    /** 封面源图变换：缩略 → 源图；返回 null 表示不换 */
    coverSource: (src: string) => string | null;
    /** 美化层样式（封面放大等） */
    beautifyCSS: string;
    /** 功能层样式（热度描边/热门徽章、水印错位、排序行） */
    featureCSS: string;
    sortRowClass: string;
    sortBtnClass: string;
    featureStyleId: string;
    beautifyStyleId: string;
    /** 排序选择会话记忆键 */
    sortModeKey: string;
}

const JAVBUS_PROFILE: ListSiteProfile = {
    siteId: 'javbus',
    cardSelector: '.item',
    coverSelector: '.photo-frame',
    imgSelector: '.photo-frame img',
    codeSelector: '.photo-info date',
    titleSelectors: ['.photo-frame img[title]', '.photo-info > span'],
    popularityMark: item => /今日新[種种]/.test(item.querySelector('.item-tag')?.textContent || '') || /昨日新[種种]/.test(item.querySelector('.item-tag')?.textContent || ''),
    hotWeight: item => {
        const tag = item.querySelector('.item-tag')?.textContent || '';
        if (/今日新[種种]/.test(tag)) return 2;
        if (/昨日新[種种]/.test(tag)) return 1;
        return 0;
    },
    coverSource: src => (/\/pics\/thumb\//.test(src) ? src.replace('/pics/thumb/', '/pics/cover/').replace(/\.jpg$/, '_b.jpg') : null),
    beautifyCSS: `
        @media (min-width: 480px) {
            #waterfall .item .movie-box { width: 217px; }
            #waterfall .item .photo-frame { height: 260px; }
        }
    `,
    featureCSS: `
        #waterfall .item[data-popularity-level] .movie-box { border: 1.5px solid #F5A623; }
        #waterfall .item[data-popularity-level] .photo-frame { position: relative; }
        #waterfall .item[data-popularity-level] .photo-frame::before {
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
    `,
    sortRowClass: 'x-javbus-sort-row',
    sortBtnClass: 'x-javbus-sort-btn',
    featureStyleId: 'x-javbus-feature-style',
    beautifyStyleId: 'x-javbus-beautify-style',
    sortModeKey: 'javbus-list-sort-mode',
};

const AVMOO_PROFILE: ListSiteProfile = {
    siteId: 'avmoo',
    cardSelector: '.movie-card',
    coverSelector: 'img.poster',
    imgSelector: 'img.poster',
    codeSelector: '.movie-meta span:first-child',
    titleSelectors: ['img.poster[alt]', '.movie-name span'],
    // AVMOO 列表卡无新种标记；火苗图标为全站常显（下载入口），不作热度判据。热度排序退化为原生序。
    popularityMark: () => false,
    hotWeight: () => 0,
    coverSource: src => (/\/poster\/ps\.jpg/.test(src) ? src.replace('/poster/ps.jpg', '/poster/pl.jpg') : null),
    beautifyCSS: `
        @media (min-width: 480px) {
            .masonry-wall .movie-card { width: 217px; }
            .masonry-wall .movie-card img.poster { height: 260px; width: 100%; object-fit: cover; }
        }
    `,
    featureCSS: `
        .masonry-wall .movie-card[data-popularity-level] { outline: 1.5px solid #F5A623; position: relative; }
        .masonry-wall .movie-card[data-popularity-level]::before {
            content: '热门'; position: absolute; right: 6px; bottom: 64px; z-index: 3;
            padding: 0 7px; border-radius: 999px; background: #F5A623; color: #fff;
            font-size: 11px; font-weight: 600; line-height: 16px; pointer-events: none;
            box-shadow: 0 1px 2px rgba(0,0,0,0.25);
        }
        .masonry-wall .x-actor-wm.pos-bottom-left { bottom: 38px; }
        .x-avmoo-sort-row { display: flex; justify-content: center; align-items: center; gap: 8px; padding: 12px 0 4px; }
        .x-avmoo-sort-btn {
            padding: 3px 14px; border: 1px solid #d5d5d5; border-radius: 999px;
            background: #fff; color: #444; font-size: 13px; line-height: 20px; cursor: pointer;
        }
        .x-avmoo-sort-btn:hover { border-color: #15803d; color: #15803d; }
        .x-avmoo-sort-btn.is-selected { background: #15803d; border-color: #15803d; color: #fff; }
    `,
    sortRowClass: 'x-avmoo-sort-row',
    sortBtnClass: 'x-avmoo-sort-btn',
    featureStyleId: 'x-avmoo-feature-style',
    beautifyStyleId: 'x-avmoo-beautify-style',
    sortModeKey: 'avmoo-list-sort-mode',
};

const JAVLIBRARY_PROFILE: ListSiteProfile = {
    siteId: 'javlibrary',
    cardSelector: '.video',
    coverSelector: '.video > a',
    imgSelector: 'img',
    codeSelector: '.id',
    titleSelectors: ['.title', 'img[title]'],
    popularityMark: () => false,
    hotWeight: () => 0,
    // JAVLibrary 封面缩略 ps.jpg、源图 pl.jpg（pixhost 例外不换，油猴脚本同款纪律）。
    coverSource: src => (/ps\.jpg/.test(src) && !/pixhost/.test(src) ? src.replace(/ps\.jpg/, 'pl.jpg') : null),
    beautifyCSS: `
        @media (min-width: 480px) {
            .videothumblist .video { width: 217px; }
            .videothumblist .video img { height: 260px; width: 100%; object-fit: cover; }
        }
    `,
    featureCSS: `
        .videothumblist .video[data-popularity-level] { outline: 1.5px solid #F5A623; position: relative; }
        .videothumblist .video[data-popularity-level]::before {
            content: '热门'; position: absolute; right: 6px; bottom: 6px; z-index: 3;
            padding: 0 7px; border-radius: 999px; background: #F5A623; color: #fff;
            font-size: 11px; font-weight: 600; line-height: 16px; pointer-events: none;
            box-shadow: 0 1px 2px rgba(0,0,0,0.25);
        }
        .videothumblist .x-actor-wm.pos-bottom-left { bottom: 38px; }
        .x-javlibrary-sort-row { display: flex; justify-content: center; align-items: center; gap: 8px; padding: 12px 0 4px; }
        .x-javlibrary-sort-btn {
            padding: 3px 14px; border: 1px solid #d5d5d5; border-radius: 999px;
            background: #fff; color: #444; font-size: 13px; line-height: 20px; cursor: pointer;
        }
        .x-javlibrary-sort-btn:hover { border-color: #15803d; color: #15803d; }
        .x-javlibrary-sort-btn.is-selected { background: #15803d; border-color: #15803d; color: #fff; }
    `,
    sortRowClass: 'x-javlibrary-sort-row',
    sortBtnClass: 'x-javlibrary-sort-btn',
    featureStyleId: 'x-javlibrary-feature-style',
    beautifyStyleId: 'x-javlibrary-beautify-style',
    sortModeKey: 'javlibrary-list-sort-mode',
};

const PROFILES: Readonly<Record<string, ListSiteProfile>> = {
    javbus: JAVBUS_PROFILE,
    avmoo: AVMOO_PROFILE,
    javlibrary: JAVLIBRARY_PROFILE,
};

function profileFor(siteId: string): ListSiteProfile {
    return PROFILES[siteId] ?? JAVBUS_PROFILE;
}

/** 封面左下是播放入口，水印须在其上方；顶部被原生状态宿主占用，故 top-* 一律落到左下。 */
function resolveWatermarkPosition(configured: string | undefined): string {
    return configured === 'bottom-left' || configured === 'bottom-right' ? configured : 'bottom-left';
}

function readTitle(item: HTMLElement, selectors: string[]): string {
    for (const selector of selectors) {
        const el = item.querySelector(selector);
        if (!el) continue;
        const text = (el.getAttribute('title') || el.getAttribute('alt') || el.textContent || '').trim();
        if (text) return text;
    }
    return '';
}

/**
 * 站点列表功能控制器。入库胶囊/热度/水印逐卡装配，排序行为页级；各件独立门控，禁用即撤。
 */
function createListFeatures(ctx: InstallerContext, initialSettings: ExtensionSettings, profile: ListSiteProfile): EnhancementHandle {
    let settings = initialSettings;
    let disposed = false;
    let listRoot: HTMLElement | null = null;
    let sortRow: HTMLElement | null = null;
    let sortMode: SortMode = readSortMode(profile.sortModeKey);
    let origCounter = 0;
    let appendObserver: MutationObserver | null = null;
    let bulkStatusMode: BulkStatusModeMount | null = null;
    let bulkMagnet: BulkMagnetExtractMount | null = null;
    let pageJump: PageJumpMount | null = null;
    let gallery: CoverGalleryMount | null = null;
    let coverActions: CoverActionsMount | null = null;
    let tagRowMount: TagRowHighlightMount | null = null;
    let popMount: ShortCommentPopupMount | null = null;

    const actorDataCache = createActorDataCache({
        getAllActors: () => actorManager.getAllActorsIndex(),
        getSubscriptions: () => newWorksManager.getSubscriptions(),
        logger: log,
    });

    function masterEnabled(): boolean {
        return settings.listEnhancement?.enabled !== false;
    }

    function ensureFeatureStyle(): void {
        if (document.getElementById(profile.featureStyleId)) return;
        const style = document.createElement('style');
        style.id = profile.featureStyleId;
        style.textContent = profile.featureCSS;
        document.head.appendChild(style);
    }

    function beautifyEnabled(): boolean {
        return settings.listEnhancement?.enableCardBeautify !== false;
    }

    function ensureBeautifyStyle(): void {
        const existing = document.getElementById(profile.beautifyStyleId);
        if (!beautifyEnabled()) {
            existing?.remove();
            return;
        }
        if (existing) return;
        const style = document.createElement('style');
        style.id = profile.beautifyStyleId;
        style.textContent = profile.beautifyCSS;
        document.head.appendChild(style);
    }

    /** 封面换源图：缩略换源图后放大仍清晰；失败回落缩略图且不重复替换。 */
    function applyCoverBigImage(item: HTMLElement): void {
        const img = item.querySelector<HTMLImageElement>(profile.imgSelector);
        if (!img) return;
        const current = img.getAttribute('src') || '';
        const source = profile.coverSource(current);
        if (!source) return;
        if (img.dataset.coverBigImage === '1') return;
        img.dataset.coverBigImage = '1';
        img.addEventListener('error', () => {
            img.dataset.coverBigImage = '';
            img.setAttribute('src', current);
        }, { once: true });
        img.setAttribute('src', source);
    }

    function readCode(item: HTMLElement): string {
        const raw = item.querySelector<HTMLElement>(profile.codeSelector)?.textContent || '';
        return normalizeVideoCode(raw) || raw.trim();
    }

    function applyLibraryPills(item: HTMLElement): void {
        const code = readCode(item);
        if (!code) {
            clearLibraryStatusBadges(item);
            return;
        }
        const container = ensureListTagContainer(item);
        if (container) renderLibraryStatusBadges(container, code, 'list');
    }

    function applyPopularity(item: HTMLElement): void {
        item.removeAttribute('data-popularity-level');
        if (!masterEnabled() || !settings.listEnhancement?.popularityEffects?.enabled) return;
        if (profile.popularityMark(item)) item.setAttribute('data-popularity-level', '1');
    }

    function applyWatermark(item: HTMLElement): void {
        const found = item.querySelector<HTMLElement>(profile.coverSelector);
        if (!found) return;
        // AVMOO 封面是替换元素 img.poster：绝对定位覆盖物需要定位容器，先归一（普通封面原样）。
        const cover = ensureCoverHost(found);
        if (!masterEnabled() || !settings.listEnhancement?.enableActorWatermark) {
            cover.querySelector('.x-actor-wm')?.remove();
            return;
        }
        ensureWatermarkStyles();
        const title = readTitle(item, profile.titleSelectors);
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

    function ensureOrigIndex(item: HTMLElement): void {
        if (!item.hasAttribute('data-x-orig-index')) item.setAttribute('data-x-orig-index', String(origCounter++));
    }

    function origIndexOf(item: HTMLElement): number {
        const parsed = Number.parseInt(item.getAttribute('data-x-orig-index') || '', 10);
        return Number.isFinite(parsed) ? parsed : 0;
    }

    function updateSortButtons(): void {
        if (!sortRow) return;
        sortRow.querySelectorAll<HTMLElement>(`.${profile.sortBtnClass}`).forEach(button => {
            // 「译」入口与排序按钮同类名，但文案由批量翻译入口自管（空闲「译」/在途「…」），跳过覆写。
            if (button.dataset.translateTitle !== undefined) return;
            const mode = button.dataset.sortMode as SortMode | undefined;
            const active = mode === sortMode;
            button.classList.toggle('is-selected', active);
            button.textContent = `${button.dataset.sortLabel || ''}${active ? ' ▾' : ''}`;
        });
    }

    async function readRatings(items: HTMLElement[]): Promise<Map<HTMLElement, number | null>> {
        const map = new Map<HTMLElement, number | null>();
        await Promise.all(items.map(async item => {
            const code = readCode(item);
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
                const wa = profile.hotWeight(a);
                const wb = profile.hotWeight(b);
                if (wb !== wa) return wb - wa;
                return origIndexOf(a) - origIndexOf(b);
            });
        }
        return [...items].sort((a, b) => origIndexOf(a) - origIndexOf(b));
    }

    async function applySortMode(): Promise<void> {
        const root = listRoot;
        if (!root || disposed) return;
        const items = Array.from(root.querySelectorAll<HTMLElement>(profile.cardSelector));
        if (items.length === 0) return;
        items.forEach(ensureOrigIndex);
        const sorted = await computeSorted(items);
        if (disposed) return;
        const current = Array.from(root.querySelectorAll<HTMLElement>(profile.cardSelector));
        if (current.length === sorted.length && current.every((item, index) => item === sorted[index])) return;
        sorted.forEach(item => root.appendChild(item));
        ctx.cardLayout?.schedule();
    }

    function ensureSortRow(root: HTMLElement): void {
        sortRow?.remove();
        sortRow = null;
        if (!masterEnabled() || !settings.listEnhancement?.sorting?.enabled) return;
        const row = document.createElement('div');
        row.className = profile.sortRowClass;
        for (const { mode, label } of SORT_MODES) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = profile.sortBtnClass;
            button.dataset.sortMode = mode;
            button.dataset.sortLabel = label;
            button.addEventListener('click', () => {
                if (sortMode === mode) return;
                sortMode = mode;
                writeSortMode(profile.sortModeKey, mode);
                updateSortButtons();
                void applySortMode();
            });
            row.appendChild(button);
        }
        // 批量标题翻译入口（P1-c）：追加在排序按钮之后，与排序按钮同构、不新增面板；
        // 门控走列表增强主开关单一入口（isListEnhancementEnabled），点击时再查一次以跟随设置代际。
        if (isListEnhancementEnabled(settings)) {
            row.appendChild(createTitleTranslateButton({
                sortBtnClass: profile.sortBtnClass,
                isMasterEnabled: () => isListEnhancementEnabled(settings),
                getCards: () => (listRoot ? Array.from(listRoot.querySelectorAll<HTMLElement>(profile.cardSelector)) : []),
                readCode,
                titleSelectors: profile.titleSelectors,
                provider: () => (settings.translation?.provider === 'ai' ? 'ai' : 'traditional'),
            }));
        }
        root.parentElement?.insertBefore(row, root);
        sortRow = row;
        updateSortButtons();
        void applySortMode();
    }

    function processCards(): void {
        if (!listRoot) return;
        const items = Array.from(listRoot.querySelectorAll<HTMLElement>(profile.cardSelector));
        for (const item of items) {
            if (!item.isConnected) continue;
            applyCoverBigImage(item);
            applyLibraryPills(item);
            applyPopularity(item);
            applyWatermark(item);
            // F9 操作组先于 F7 徽标装配：徽标挂入操作组同排（coverActions 也会迁移已挂徽标）。
            coverActions?.decorateCard(item);
            gallery?.decorateCard(item);
        }
    }

    /** 第二批列表挂载（F4 选择模式 / F5 跳页 / F6 批量磁力 / F7 画廊）：首次绑列表时懒创建。 */
    function ensureBulkMounts(root: HTMLElement): void {
        if (bulkStatusMode) return;
        bulkMagnet = createBulkMagnetExtractMount({
            getSelection: () => bulkStatusMode?.getSelected() ?? [],
        });
        bulkStatusMode = createBulkStatusModeMount({
            listRoot: root,
            cardSelector: profile.cardSelector,
            toolbarHost: sortRow,
            addToCollection: (videoIds) => {
                if (videoIds.length === 0) return;
                window.open(`https://www.javbus.com/users/collection_codes?movieId=${videoIds.join(',')}`, '_blank');
            },
        });
        for (const action of bulkMagnet.buildExtraActions()) {
            bulkStatusMode.addExtraAction(action);
        }
        pageJump = createPageJumpControlMount({ listRoot: root });
        pageJump.mount();
        gallery = createCoverGalleryMount({ isEnabled: masterEnabled });
        coverActions = createCoverActionsMount({
            isEnabled: masterEnabled,
            getSearchEngines: () => (settings as { searchEngines?: unknown }).searchEngines,
        });
        tagRowMount = createTagRowHighlightMount({ isEnabled: masterEnabled });
        popMount = createShortCommentPopupMount({ isEnabled: masterEnabled });
    }

    /** 排序行每次 update 重建会移除旧行上的选择模式入口；重建后把按钮/计数重挂回新行。 */
    function reattachBulkToggle(): void {
        const nodes = bulkStatusMode?.toolbarNodes();
        const toggle = nodes?.toggle;
        if (toggle && !toggle.isConnected && sortRow) {
            sortRow.appendChild(toggle);
            if (nodes.counter) sortRow.appendChild(nodes.counter);
        }
    }

    function disposeBulkMounts(): void {
        bulkStatusMode?.dispose();
        bulkStatusMode = null;
        bulkMagnet?.dispose();
        bulkMagnet = null;
        pageJump?.destroy();
        pageJump = null;
        gallery?.dispose();
        gallery = null;
        coverActions?.dispose();
        coverActions = null;
        tagRowMount?.dispose();
        tagRowMount = null;
        popMount?.dispose();
        popMount = null;
    }

    function bindListRoot(page: SitePage): boolean {
        const root = (page.bindings.list?.root ?? null) as HTMLElement | null;
        if (page.snapshot.kind !== 'list' || !root) return false;
        if (root === listRoot) return true;
        listRoot = root;
        origCounter = 0;
        appendObserver?.disconnect();
        appendObserver = new MutationObserver(mutations => {
            if (disposed) return;
            // 自动翻页追加的新卡（站点脚本或本扩展拉取后 appendChild）：显式通知内容过滤引擎做增量扫描，
            // 不只依赖 DOM 观察器根是否覆盖到追加容器。幂等由引擎 data-filter-processed 守卫保证；
            // 内容过滤子开关关闭时引擎内部短路（未装配即返回），此处不新加开关。
            const cards = new Set<HTMLElement>();
            for (const mutation of mutations) {
                for (const node of mutation.addedNodes) {
                    if (node.nodeType !== Node.ELEMENT_NODE) continue;
                    const element = node as HTMLElement;
                    if (element.matches(profile.cardSelector)) cards.add(element);
                    element.querySelectorAll<HTMLElement>(profile.cardSelector).forEach(card => cards.add(card));
                }
            }
            if (cards.size > 0) {
                try {
                    contentFilterManager.notifyItemsAppended([...cards]);
                } catch (error) {
                    log('Failed to notify content filter about appended items:', error);
                }
            }
            if (sortMode === 'date') return;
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
        document.getElementById(profile.featureStyleId)?.remove();
        document.getElementById(profile.beautifyStyleId)?.remove();
    }

    return {
        update(page: SitePage): void {
            if (disposed) return;
            if (!bindListRoot(page)) {
                sortRow?.remove();
                sortRow = null;
                appendObserver?.disconnect();
                appendObserver = null;
                listRoot = null;
                disposeBulkMounts();
                return;
            }
            ensureFeatureStyle();
            ensureBeautifyStyle();
            if (listRoot) ensureSortRow(listRoot);
            if (listRoot) ensureBulkMounts(listRoot);
            if (listRoot) reattachBulkToggle();
            tagRowMount?.update();
            popMount?.update();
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
                disposeBulkMounts();
                ensureBulkMounts(listRoot);
                reattachBulkToggle();
                tagRowMount?.update();
                popMount?.update();
                processCards();
                void applySortMode();
            }
        },
        dispose(): void {
            disposed = true;
            clearAll();
            actorDataCache.clear();
            disposeBulkMounts();
        },
    };
}

function readSortMode(key: string): SortMode {
    try {
        const stored = window.sessionStorage.getItem(key);
        return isSortMode(stored) ? stored : 'date';
    } catch {
        return 'date';
    }
}

function writeSortMode(key: string, mode: SortMode): void {
    try {
        window.sessionStorage.setItem(key, mode);
    } catch {
        /* 会话记忆失败不阻断排序本身 */
    }
}

export function createJavbusListFeatures(ctx: InstallerContext, initialSettings: ExtensionSettings): EnhancementHandle {
    return createListFeatures(ctx, initialSettings, profileFor(ctx.siteId));
}

export function createAvmooListFeatures(ctx: InstallerContext, initialSettings: ExtensionSettings): EnhancementHandle {
    return createListFeatures(ctx, initialSettings, AVMOO_PROFILE);
}

export function createJavlibraryListFeatures(ctx: InstallerContext, initialSettings: ExtensionSettings): EnhancementHandle {
    return createListFeatures(ctx, initialSettings, JAVLIBRARY_PROFILE);
}
