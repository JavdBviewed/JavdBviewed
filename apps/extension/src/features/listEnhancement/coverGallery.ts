/**
 * @file coverGallery.ts
 * @description JavBus 列表页「轻量图片画廊」（设计稿 F7）：悬停封面右上出「图集 n」徽标（红描边白底小圆角），
 *              点击徽标打开轻量画廊（主图 + 缩略图条 + 计数 + 关闭✕），左右键与滚轮翻页，越界钳制；
 *              不引 ViewerJS 依赖。
 *              图集图数 n 的真站口径：封面主图（a.bigImage）+ 图集缩略图（#sample-waterfall a.sample-box），
 *              悬停时按详情链接抓取详情页解析，按详情 URL 缓存（失败不缓存，下次悬停重试）。
 *              日夜主题跟随现有机制取当前主题（shared/theme 的 html[data-theme] 判据），不发明新开关：
 *              日=白面板+1px 描边、遮罩浅灰；夜=纯黑面板+1px 描边、遮罩纯黑；缩略图选中框恒红，徽标日夜恒白底红描边。
 * @module features/listEnhancement
 */
import { normalizeTheme, readThemeAttribute, type Theme } from '../../shared/theme';

/** 红色主题色：徽标描边/文字与缩略图选中框恒用（日夜同语言）。 */
const ACCENT_RED = '#d32f2f';

/** 样式节点 id：注入一次，dispose 时移除。 */
const STYLE_ID = 'x-cover-gallery-style';

/**
 * 日夜主题色板：日=白面板+浅描边、遮罩浅灰；夜=纯黑面板+深描边（防融入暗背景）、遮罩纯黑。
 * 主题色逐次渲染内联设置（getTheme 是运行期判据，不进 CSS），CSS 只承载布局与形状。
 */
const THEME_PALETTE: Record<Theme, { overlay: string; panel: string; panelBorder: string; text: string }> = {
    light: { overlay: 'rgba(240, 240, 240, 0.94)', panel: '#ffffff', panelBorder: '#d9d9d9', text: '#666666' },
    dark: { overlay: 'rgba(0, 0, 0, 0.94)', panel: '#000000', panelBorder: '#3d3d3d', text: '#aaaaaa' },
};

/** 布局样式：徽标、遮罩、面板、主图、缩略图条；主题色由渲染期内联覆盖。 */
const GALLERY_CSS = `
#waterfall .item .photo-frame { position: relative; }
.x-cover-gallery-badge {
    position: absolute; top: 6px; right: 6px; z-index: 3;
    padding: 0 6px; border: 1px solid ${ACCENT_RED}; border-radius: 4px;
    background: #ffffff; color: ${ACCENT_RED};
    font-size: 11px; line-height: 16px; cursor: pointer; user-select: none;
}
.x-cover-gallery-overlay {
    position: fixed; inset: 0; z-index: 2147483000;
    display: flex; align-items: center; justify-content: center;
}
.x-cover-gallery-panel {
    display: flex; flex-direction: column; align-items: center; gap: 10px;
    padding: 10px 14px 14px; border-radius: 6px; max-width: 92vw; max-height: 92vh;
}
.x-cover-gallery-header { display: flex; justify-content: flex-end; width: 100%; }
.x-cover-gallery-close { border: none; background: transparent; padding: 2px 6px; font-size: 14px; line-height: 1; cursor: pointer; }
.x-cover-gallery-main { display: block; max-width: 86vw; max-height: 62vh; object-fit: contain; }
.x-cover-gallery-thumbs { display: flex; gap: 6px; max-width: 86vw; overflow-x: auto; padding: 2px; }
.x-cover-gallery-thumb { height: 56px; width: auto; flex-shrink: 0; object-fit: cover; cursor: pointer; box-sizing: border-box; }
`;

/** 默认详情抓取：同源 fetch；非 2xx 或异常返回 null（徽标不出现，下次悬停重试）。 */
async function fetchTextFromNetwork(url: string): Promise<string | null> {
    try {
        const response = await fetch(url, { credentials: 'same-origin' });
        return response.ok ? await response.text() : null;
    } catch {
        return null;
    }
}

/** 挂载选项：开关与主题取色注入；fetchDetail/doc 供测试与特殊宿主替换。 */
export interface CoverGalleryMountOptions {
    /** 功能总开关；悬停与打开时实时读取，false 时不出徽标、不开画廊。 */
    isEnabled?: () => boolean;
    /** 当前日夜主题；缺省跟随现有机制（html[data-theme]，与 readThemeAttribute 同判据）。 */
    getTheme?: () => Theme;
    /** 详情页抓取器；返回 null 表示失败（不缓存，下次悬停重试）。 */
    fetchDetail?: (url: string) => Promise<string | null>;
    /** 挂载文档；缺省全局 document。 */
    doc?: Document;
}

/** 挂载句柄：逐卡装配、批量补挂与释放。 */
export interface CoverGalleryMount {
    /** 装配单张列表卡：绑定封面悬停与徽标点击；幂等（dataset 标记）。 */
    decorateCard(card: HTMLElement): void;
    /** 批量装配 root（缺省文档）下全部 `#waterfall .item`；幂等。 */
    rescan(root?: ParentNode | null): void;
    /** 释放：关闭画廊、移除徽标/样式/监听与缓存。 */
    dispose(): void;
}

/** 单卡绑定记录：dispose 时按记录摘除监听与徽标。 */
interface BoundCard {
    card: HTMLElement;
    cover: HTMLElement;
    badge: HTMLElement;
    onMouseEnter: () => void;
    onMouseLeave: () => void;
    onBadgeClick: (event: MouseEvent) => void;
}

/**
 * 创建 JavBus 列表封面轻量画廊挂载器。
 * 挂载接线（何时调 decorateCard/rescan）由主会话承担；本文件只负责徽标、画廊、取色与翻页。
 */
export function createCoverGalleryMount(options: CoverGalleryMountOptions = {}): CoverGalleryMount {
    const doc: Document = options.doc ?? document;
    const isEnabled: () => boolean = options.isEnabled ?? (() => true);
    const getTheme: () => Theme = options.getTheme ?? (() => readThemeAttribute(doc.documentElement));
    const fetchDetail: (url: string) => Promise<string | null> = options.fetchDetail ?? fetchTextFromNetwork;

    let disposed = false;
    /** 详情 URL → 图集图片列表；抓取成功才缓存（失败下次悬停重试）。 */
    const imageCache = new Map<string, string[]>();
    /** 进行中的抓取：同卡快速重复悬停不重复请求。 */
    const pendingFetches = new Map<string, Promise<string[]>>();
    const boundCards = new Set<BoundCard>();

    /** 画廊打开态：全部 undefined 即关闭；galleryImages/galleryIndex 为当前图集与索引。 */
    let overlay: HTMLDivElement | undefined;
    let panel: HTMLDivElement | undefined;
    let mainImage: HTMLImageElement | undefined;
    let thumbStrip: HTMLDivElement | undefined;
    let countElement: HTMLSpanElement | undefined;
    let closeButton: HTMLButtonElement | undefined;
    let galleryImages: string[] = [];
    let galleryIndex = 0;

    function ensureStyle(): void {
        if (doc.getElementById(STYLE_ID) !== null) return;
        const style = doc.createElement('style');
        style.id = STYLE_ID;
        style.textContent = GALLERY_CSS;
        doc.head.appendChild(style);
    }

    /** 详情链接 → 绝对 URL；非法或缺失返回 null（该卡不装配）。 */
    function resolveUrl(href: string | null): string | null {
        if (!href) return null;
        try {
            return new URL(href, doc.location.href).href;
        } catch {
            return null;
        }
    }

    /**
     * 解析详情页 HTML 为图集图片列表：封面主图（a.bigImage 的 img src，缺回落 href）在前，
     * 图集缩略图（#sample-waterfall a.sample-box 的 href，缺回落 img src）按 DOM 序在后；按解析后 URL 去重。
     */
    function parseGalleryImages(html: string, baseUrl: string): string[] {
        const parsed = new DOMParser().parseFromString(html, 'text/html');
        const images: string[] = [];
        const push = (raw: string | null | undefined): void => {
            if (!raw) return;
            try {
                const resolved = new URL(raw, baseUrl).href;
                if (!images.includes(resolved)) images.push(resolved);
            } catch {
                /* URL 非法即丢弃，不打断其余解析 */
            }
        };
        const main = parsed.querySelector('a.bigImage');
        push(main?.querySelector('img')?.getAttribute('src') || main?.getAttribute('href'));
        parsed.querySelectorAll('#sample-waterfall a.sample-box').forEach((box) => {
            push(box.getAttribute('href') || box.querySelector('img')?.getAttribute('src'));
        });
        return images;
    }

    /** 取图集图片：命中缓存即返；进行中复用同一 promise；失败不缓存（返回空数组，下次悬停重试）。 */
    function loadImages(url: string): Promise<string[]> {
        const cached = imageCache.get(url);
        if (cached !== undefined) return Promise.resolve(cached);
        const pending = pendingFetches.get(url);
        if (pending !== undefined) return pending;
        const promise = fetchDetail(url).catch(() => null).then((html: string | null): string[] => {
            pendingFetches.delete(url);
            const images = html === null ? [] : parseGalleryImages(html, url);
            if (html !== null) imageCache.set(url, images);
            return images;
        });
        pendingFetches.set(url, promise);
        return promise;
    }

    /** 徽标显隐：可见时写「图集 n」，否则隐藏（开关关闭、无图或已释放都不出）。 */
    function showBadge(badge: HTMLElement, images: string[]): void {
        const visible = !disposed && isEnabled() && images.length > 0;
        if (visible) {
            badge.textContent = `图集 ${images.length}`;
            badge.style.display = '';
        } else {
            badge.style.display = 'none';
        }
    }

    /** 按当前主题与索引渲染画廊：主题色内联覆盖，计数「当前 / 总数」，选中缩略框恒红。 */
    function renderGallery(): void {
        if (!overlay || !panel || !mainImage || !thumbStrip || !countElement || galleryImages.length === 0) return;
        const palette = THEME_PALETTE[normalizeTheme(getTheme())];
        overlay.style.backgroundColor = palette.overlay;
        panel.style.backgroundColor = palette.panel;
        panel.style.border = `1px solid ${palette.panelBorder}`;
        countElement.textContent = `${galleryIndex + 1} / ${galleryImages.length}`;
        countElement.style.color = palette.text;
        if (closeButton !== undefined) closeButton.style.color = palette.text;
        const current = galleryImages[galleryIndex];
        if (current !== undefined) mainImage.src = current;
        [...thumbStrip.children].forEach((node: Element, index: number): void => {
            if (node instanceof HTMLImageElement) {
                node.style.border = index === galleryIndex ? `2px solid ${ACCENT_RED}` : '2px solid transparent';
            }
        });
    }

    /** 翻页：索引钳制在 [0, 总数-1]，越界保持原位。 */
    function stepGallery(delta: number): void {
        const total = galleryImages.length;
        if (total === 0) return;
        galleryIndex = Math.min(total - 1, Math.max(0, galleryIndex + delta));
        renderGallery();
    }

    /** 关闭并回收：移除遮罩与键听，清空打开态。 */
    function closeGallery(): void {
        doc.removeEventListener('keydown', onKeyDown);
        overlay?.remove();
        overlay = undefined;
        panel = undefined;
        mainImage = undefined;
        thumbStrip = undefined;
        countElement = undefined;
        closeButton = undefined;
        galleryImages = [];
        galleryIndex = 0;
    }

    function onOverlayClick(event: MouseEvent): void {
        if (event.target === overlay) closeGallery();
    }

    function onWheel(event: WheelEvent): void {
        event.preventDefault();
        if (event.deltaY > 0) stepGallery(1);
        else if (event.deltaY < 0) stepGallery(-1);
    }

    function onKeyDown(event: KeyboardEvent): void {
        if (event.key === 'ArrowLeft') stepGallery(-1);
        else if (event.key === 'ArrowRight') stepGallery(1);
        else if (event.key === 'Escape') closeGallery();
    }

    /** 打开画廊：先关闭旧实例（幂等），再建遮罩/面板/主图/缩略图条/计数并挂事件。 */
    function openGallery(images: string[]): void {
        closeGallery();
        if (images.length === 0 || disposed) return;
        ensureStyle();
        galleryImages = images;
        galleryIndex = 0;

        const nextOverlay = doc.createElement('div');
        nextOverlay.className = 'x-cover-gallery-overlay';
        const nextPanel = doc.createElement('div');
        nextPanel.className = 'x-cover-gallery-panel';
        const header = doc.createElement('div');
        header.className = 'x-cover-gallery-header';
        const nextClose = doc.createElement('button');
        nextClose.type = 'button';
        nextClose.className = 'x-cover-gallery-close';
        nextClose.textContent = '✕';
        nextClose.addEventListener('click', closeGallery);
        header.appendChild(nextClose);

        const nextMain = doc.createElement('img');
        nextMain.className = 'x-cover-gallery-main';
        nextMain.alt = '图集图片';

        const nextStrip = doc.createElement('div');
        nextStrip.className = 'x-cover-gallery-thumbs';
        images.forEach((src: string, index: number): void => {
            const thumb = doc.createElement('img');
            thumb.className = 'x-cover-gallery-thumb';
            thumb.src = src;
            thumb.alt = `缩略图 ${index + 1}`;
            thumb.addEventListener('click', (): void => { galleryIndex = index; renderGallery(); });
            nextStrip.appendChild(thumb);
        });

        const nextCount = doc.createElement('span');
        nextCount.className = 'x-cover-gallery-count';

        nextPanel.appendChild(header);
        nextPanel.appendChild(nextMain);
        nextPanel.appendChild(nextStrip);
        nextPanel.appendChild(nextCount);
        nextOverlay.appendChild(nextPanel);
        nextOverlay.addEventListener('click', onOverlayClick);
        nextOverlay.addEventListener('wheel', onWheel, { passive: false });
        doc.addEventListener('keydown', onKeyDown);
        doc.body.appendChild(nextOverlay);

        overlay = nextOverlay;
        panel = nextPanel;
        mainImage = nextMain;
        thumbStrip = nextStrip;
        countElement = nextCount;
        closeButton = nextClose;
        renderGallery();
    }

    function decorateCard(card: HTMLElement): void {
        if (disposed) return;
        if (card.dataset.xCoverGalleryBound === '1') return;
        const cover = card.querySelector<HTMLElement>('.photo-frame');
        const link = card.querySelector<HTMLAnchorElement>('a.movie-box[href]');
        if (!cover || !link) return;
        const url = resolveUrl(link.getAttribute('href'));
        if (!url) return;
        ensureStyle();
        card.dataset.xCoverGalleryBound = '1';

        const badge = doc.createElement('span');
        badge.className = 'x-cover-gallery-badge';
        badge.style.display = 'none';
        // F9 操作组存在时徽标挂入组内同排（CSS 覆盖为 static）；否则仍直挂封面。
        const actionsHost = cover.querySelector<HTMLElement>('.x-jdb-cover-actions');
        if (actionsHost) actionsHost.appendChild(badge);
        else cover.appendChild(badge);

        let hovered = false;
        const onMouseEnter = (): void => {
            if (disposed || !isEnabled()) return;
            hovered = true;
            void loadImages(url).then((images: string[]): void => {
                if (hovered) showBadge(badge, images);
            });
        };
        const onMouseLeave = (): void => {
            hovered = false;
            badge.style.display = 'none';
        };
        const onBadgeClick = (event: MouseEvent): void => {
            // 徽标在 a.movie-box 内：拦截默认导航与冒泡，避免点开画廊同时跳详情页。
            event.preventDefault();
            event.stopPropagation();
            if (disposed || !isEnabled()) return;
            const images = imageCache.get(url);
            if (images !== undefined && images.length > 0) openGallery(images);
        };
        cover.addEventListener('mouseenter', onMouseEnter);
        cover.addEventListener('mouseleave', onMouseLeave);
        badge.addEventListener('click', onBadgeClick);
        boundCards.add({ card, cover, badge, onMouseEnter, onMouseLeave, onBadgeClick });
    }

    function rescan(root?: ParentNode | null): void {
        const scope: ParentNode = root ?? doc;
        scope.querySelectorAll<HTMLElement>('#waterfall .item').forEach((card: HTMLElement): void => {
            decorateCard(card);
        });
    }

    function dispose(): void {
        disposed = true;
        closeGallery();
        boundCards.forEach((entry: BoundCard): void => {
            entry.cover.removeEventListener('mouseenter', entry.onMouseEnter);
            entry.cover.removeEventListener('mouseleave', entry.onMouseLeave);
            entry.badge.removeEventListener('click', entry.onBadgeClick);
            entry.badge.remove();
            entry.card.removeAttribute('data-x-cover-gallery-bound');
        });
        boundCards.clear();
        imageCache.clear();
        pendingFetches.clear();
        doc.getElementById(STYLE_ID)?.remove();
    }

    return { decorateCard, rescan, dispose };
}