/**
 * @file coverActions.ts
 * @description JavBus 列表页封面悬停操作（设计稿 F9）：悬停封面时右上出现「封面」与「外站 ▾」两枚操作。
 *              「封面」复制当前卡封面图 URL（剪贴板失败回落 execCommand）；「外站 ▾」展开弹层列出
 *              第三方站番号入口——取自外部搜索引擎配置（空配置回落出厂表），按番号过滤 FC2 专用引擎、
 *              排除当前站，点击新标签打开对应站搜索页；弹层按触发按钮对齐，点外部/Esc/滚动即关。
 *              操作组与 F7 画廊徽标共用封面右上空间：F7 徽标在操作组存在时挂入组内（见 coverGallery.decorateCard
 *              与 ACTIONS_CSS 的 position:static 覆盖），两特性任一开关变化都不产生重叠或空洞。
 *              按钮日夜恒白底红描边（与 F7 徽标同语言）；弹层跟随日夜主题（暗色加 --dark 类）。
 * @module features/listEnhancement
 */
import { showToast } from '../../platform/browser/toast';
import { normalizeTheme, readThemeAttribute, type Theme } from '../../shared/theme';
import { POP_CLASS } from './shortCommentPopup';
import {
    buildSearchEngineUrl,
    DEFAULT_SEARCH_ENGINES,
    getSearchEnginesForVideo,
    type SearchEngineTemplate,
} from '../externalSearch/domain/searchEngines';
import { stripCodeDateSuffix } from '../reviewUnlock/index';

/** 红色主题色：按钮描边/文字与 F7 徽标同语言（日夜不变）。 */
const ACCENT_RED = '#d32f2f';

/** 样式节点 id：注入一次，dispose 时移除。 */
const STYLE_ID = 'x-jdb-cover-actions-style';

/** 操作组（flex 行容器）与两枚按钮、弹层、弹层条目的类名。 */
const GROUP_CLASS = 'x-jdb-cover-actions';
const COPY_CLASS = 'x-jdb-cover-action-copy';
const EXT_CLASS = 'x-jdb-cover-action-ext';
const EXT_POP_CLASS = 'x-jdb-cover-ext-pop';
const POP_DARK_CLASS = 'x-jdb-cover-ext-pop--dark';
const POP_ITEM_CLASS = 'x-jdb-cover-ext-item';

/** 布局与形状样式；弹层主题色用类切换，按钮恒白底红描边。 */
const ACTIONS_CSS = `
#waterfall .item .photo-frame { position: relative; }
.${GROUP_CLASS} {
    position: absolute; top: 6px; right: 6px; z-index: 4;
    display: flex; gap: 4px; opacity: 0; transition: opacity 120ms ease-out;
}
/* 显隐由封面 mouseenter/mouseleave 的 JS 切换驱动：悬停弹窗翻转时可能盖住封面，
   CSS :hover 在该情形下不可靠（F7 徽标同为 JS 驱动，保持同语言）。 */
.${COPY_CLASS}, .${EXT_CLASS} {
    padding: 0 6px; border: 1px solid ${ACCENT_RED}; border-radius: 4px;
    background: #ffffff; color: ${ACCENT_RED};
    font-size: 11px; line-height: 16px; cursor: pointer; user-select: none;
}
.${COPY_CLASS}:hover, .${EXT_CLASS}:hover { opacity: 0.85; }
.${EXT_POP_CLASS} {
    position: fixed; z-index: 2147483000; display: flex; flex-direction: column; gap: 2px;
    padding: 4px; background: #ffffff; border: 1px solid rgba(15, 23, 42, 0.12); border-radius: 6px;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.08); min-width: 128px; max-height: 320px; overflow-y: auto;
}
.${EXT_POP_CLASS}.${POP_DARK_CLASS} { background: #000000; border-color: #3d3d3d; }
.${POP_ITEM_CLASS} {
    border: none; background: transparent; text-align: left; padding: 4px 8px;
    font-size: 12px; line-height: 18px; cursor: pointer; border-radius: 4px; color: #20242a; white-space: nowrap;
}
.${POP_DARK_CLASS} .${POP_ITEM_CLASS} { color: #aaaaaa; }
.${POP_ITEM_CLASS}:hover { background: rgba(211, 47, 47, 0.08); color: ${ACCENT_RED}; }
.${GROUP_CLASS} .x-cover-gallery-badge { position: static; }
`;

/** 挂载选项：开关与引擎配置实时读取；doc 供测试替换。 */
export interface CoverActionsMountOptions {
    /** 功能总开关；装配与点击时实时读取，false 时移除操作组、不弹层。 */
    isEnabled: () => boolean;
    /** 外部搜索引擎配置（用户配置数组）；空配置回落出厂表。 */
    getSearchEngines?: () => unknown;
    /** 挂载文档；缺省全局 document。 */
    doc?: Document;
}

/** 挂载句柄：逐卡装配、批量补挂与释放。 */
export interface CoverActionsMount {
    /** 装配单张列表卡：建操作组（幂等），并把已挂封面的 F7 徽标迁入组内；开关关闭时移除操作组。 */
    decorateCard(card: HTMLElement): void;
    /** 批量装配 root（缺省文档）下全部 `#waterfall .item`；幂等。 */
    rescan(root?: ParentNode | null): void;
    /** 释放：关闭弹层、移除操作组与样式。 */
    dispose(): void;
}

/** 弹层打开态：undefined 即关闭。 */
interface PopState {
    element: HTMLElement;
    anchor: HTMLElement;
    onDocMouseDown: (event: MouseEvent) => void;
    onKeyDown: (event: KeyboardEvent) => void;
    onScroll: () => void;
}

/** 剪贴板写入：navigator.clipboard 可用走 Promise，否则回落 execCommand；均失败返回 false。 */
async function writeClipboard(text: string): Promise<boolean> {
    try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(text);
            return true;
        }
    } catch {
        /* 落到回落路径 */
    }
    try {
        const area = document.createElement('textarea');
        area.value = text;
        area.style.cssText = 'position:fixed;left:-9999px;top:0;';
        document.body.appendChild(area);
        area.select();
        const ok = document.execCommand('copy');
        area.remove();
        return ok;
    } catch {
        return false;
    }
}

/** 两矩形是否相交（悬停弹窗与操作组避让判定用）。 */
function rectsIntersect(a: DOMRect, b: DOMRect): boolean {
    return !(a.right < b.left || a.left > b.right || a.bottom < b.top || a.top > b.bottom);
}

/**
 * 创建 JavBus 列表封面悬停操作挂载器（设计稿 F9）。
 * 挂载接线（何时调 decorateCard/rescan）由主会话承担；本文件只负责操作组、复制与外站弹层。
 */
export function createCoverActionsMount(options: CoverActionsMountOptions): CoverActionsMount {
    const doc: Document = options.doc ?? document;
    const isEnabled: () => boolean = options.isEnabled;
    const getSearchEngines: () => unknown = options.getSearchEngines ?? (() => undefined);

    let disposed = false;
    let pop: PopState | undefined;
    /** 逐卡 MutationObserver：悬停弹窗增删时重算操作组显隐，dispose 时统一断开。 */
    const observers: MutationObserver[] = [];

    function ensureStyle(): void {
        if (doc.getElementById(STYLE_ID) !== null) return;
        const style = doc.createElement('style');
        style.id = STYLE_ID;
        style.textContent = ACTIONS_CSS;
        doc.head.appendChild(style);
    }

    /** 卡片番号：详情链接末段去日期后缀（FJIN-179_2026-12-31 → FJIN-179）；链接缺失返回空。 */
    function extractCode(card: HTMLElement): string {
        const link = card.querySelector<HTMLAnchorElement>('a.movie-box[href]');
        const href = link?.getAttribute('href') || '';
        const segment = href.split('/').filter(Boolean).pop() || '';
        if (!segment) return '';
        return stripCodeDateSuffix(segment) || segment;
    }

    /** 关闭弹层：移除节点与三类关闭监听，清空打开态。 */
    function closePop(): void {
        if (!pop) return;
        pop.element.remove();
        doc.removeEventListener('mousedown', pop.onDocMouseDown, true);
        doc.removeEventListener('keydown', pop.onKeyDown, true);
        window.removeEventListener('scroll', pop.onScroll, true);
        pop = undefined;
    }

    /** 复制封面图 URL：成功 toast 提示并把按钮短暂改为「已复制」；失败提示错误。 */
    function onCopyClick(card: HTMLElement): void {
        if (disposed || !isEnabled()) return;
        const cover = card.querySelector<HTMLElement>('.photo-frame');
        const img = cover?.querySelector('img');
        const raw = img?.getAttribute('src') || img?.getAttribute('data-src') || '';
        if (!raw) {
            showToast('封面图不存在，无法复制', 'error');
            return;
        }
        let url = raw;
        try {
            url = new URL(raw, doc.location.href).href;
        } catch {
            /* 相对路径解析失败就用原值 */
        }
        void writeClipboard(url).then((ok: boolean): void => {
            if (disposed) return;
            if (ok) showToast('已复制封面链接', 'success');
            else showToast('复制封面链接失败', 'error');
        });
        const button = card.querySelector<HTMLButtonElement>(`.${COPY_CLASS}`);
        if (button) {
            const previous = button.textContent || '';
            button.textContent = '已复制';
            window.setTimeout((): void => {
                if (button.isConnected) button.textContent = previous;
            }, 800);
        }
    }

    /** 打开外站弹层：先关旧弹层（幂等）；无番号或无入口时 toast 提示。 */
    function onExtClick(anchor: HTMLElement, card: HTMLElement): void {
        if (disposed || !isEnabled()) return;
        if (pop) {
            closePop();
            return;
        }
        const code = extractCode(card);
        if (!code) {
            showToast('番号不存在，无法搜索', 'error');
            return;
        }
        const configured = getSearchEnginesForVideo(getSearchEngines(), code, 'detail');
        const source = configured.length > 0 ? configured : getSearchEnginesForVideo(DEFAULT_SEARCH_ENGINES, code, 'detail');
        const engines = source.filter((engine: SearchEngineTemplate): boolean => String(engine.id || '').trim() !== 'javbus');
        if (engines.length === 0) {
            showToast('无可用第三方站入口', 'error');
            return;
        }
        openPop(anchor, code, engines);
    }

    /** 建弹层并定位：贴触发按钮下沿右对齐，触底翻到按钮上方；挂三类关闭监听。 */
    function openPop(anchor: HTMLElement, code: string, engines: SearchEngineTemplate[]): void {
        ensureStyle();
        const element = doc.createElement('div');
        element.className = EXT_POP_CLASS;
        const theme: Theme = normalizeTheme(readThemeAttribute(doc.documentElement));
        if (theme === 'dark') element.classList.add(POP_DARK_CLASS);
        engines.forEach((engine: SearchEngineTemplate): void => {
            const item = doc.createElement('button');
            item.type = 'button';
            item.className = POP_ITEM_CLASS;
            item.textContent = String(engine.name || '').trim();
            item.addEventListener('click', (event: MouseEvent): void => {
                event.preventDefault();
                event.stopPropagation();
                window.open(buildSearchEngineUrl(String(engine.urlTemplate), code), '_blank', 'noopener,noreferrer');
                closePop();
            });
            element.appendChild(item);
        });
        doc.body.appendChild(element);

        const rect = anchor.getBoundingClientRect();
        const popRect = element.getBoundingClientRect();
        const margin = 8;
        let top = rect.bottom + 4;
        if (top + popRect.height > window.innerHeight - margin) {
            top = Math.max(margin, rect.top - popRect.height - 4);
        }
        let left = rect.right - popRect.width;
        if (left < margin) left = Math.min(margin, window.innerWidth - popRect.width - margin);

        const onDocMouseDown = (event: MouseEvent): void => {
            const target = event.target as Node | null;
            if (target && !element.contains(target) && !anchor.contains(target)) closePop();
        };
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.key === 'Escape') closePop();
        };
        const onScroll = (): void => closePop();
        doc.addEventListener('mousedown', onDocMouseDown, true);
        doc.addEventListener('keydown', onKeyDown, true);
        window.addEventListener('scroll', onScroll, true);

        element.style.top = `${top}px`;
        element.style.left = `${left}px`;
        pop = { element, anchor, onDocMouseDown, onKeyDown, onScroll };
    }

    function decorateCard(card: HTMLElement): void {
        if (disposed) return;
        const cover = card.querySelector<HTMLElement>('.photo-frame');
        if (!cover) return;
        if (!isEnabled()) {
            cover.querySelector(`.${GROUP_CLASS}`)?.remove();
            return;
        }
        ensureStyle();

        let group = cover.querySelector<HTMLElement>(`.${GROUP_CLASS}`);
        if (!group) {
            group = doc.createElement('div');
            group.className = GROUP_CLASS;
            // 操作组在 a.movie-box 内：拦截默认导航，避免点按钮跳详情页。
            group.addEventListener('click', (event: MouseEvent): void => {
                event.preventDefault();
                event.stopPropagation();
            });
            const copyButton = doc.createElement('button');
            copyButton.type = 'button';
            copyButton.className = COPY_CLASS;
            copyButton.textContent = '封面';
            copyButton.addEventListener('click', (): void => onCopyClick(card));
            const extButton = doc.createElement('button');
            extButton.type = 'button';
            extButton.className = EXT_CLASS;
            extButton.textContent = '外站 ▾';
            extButton.addEventListener('click', (): void => onExtClick(extButton, card));
            group.appendChild(copyButton);
            group.appendChild(extButton);
            cover.appendChild(group);
            // 显隐随封面悬停，且与悬停评论弹窗避让：弹窗翻转时可能盖住封面，
            // CSS :hover 在该情形下不可靠；弹窗与操作组矩形相交时同样隐藏（F7 徽标同用 JS 切换）。
            const createdGroup: HTMLElement = group;
            let hovered = false;
            const updateVisibility = (): void => {
                if (disposed) return;
                const popElement = doc.querySelector<HTMLElement>(`.${POP_CLASS}`);
                const covered = popElement !== null && rectsIntersect(popElement.getBoundingClientRect(), createdGroup.getBoundingClientRect());
                createdGroup.style.opacity = hovered && !covered ? '1' : '0';
            };
            cover.addEventListener('mouseenter', (): void => {
                if (!disposed && isEnabled()) hovered = true;
                updateVisibility();
            });
            cover.addEventListener('mouseleave', (): void => {
                hovered = false;
                updateVisibility();
            });
            const observer = new MutationObserver((): void => {
                window.setTimeout(updateVisibility, 0);
            });
            observer.observe(doc.body, { childList: true });
            observers.push(observer);
        }

        // F7 徽标若已直接挂在封面上（coverGallery 先装配），迁入操作组保持同排。
        const badge = cover.querySelector<HTMLElement>('.x-cover-gallery-badge');
        if (badge && badge.parentElement !== group) group.appendChild(badge);
    }

    function rescan(root?: ParentNode | null): void {
        const scope: ParentNode = root ?? doc;
        scope.querySelectorAll<HTMLElement>('#waterfall .item').forEach((card: HTMLElement): void => {
            decorateCard(card);
        });
    }

    function dispose(): void {
        disposed = true;
        closePop();
        observers.forEach((observer: MutationObserver): void => observer.disconnect());
        observers.length = 0;
        doc.querySelectorAll<HTMLElement>(`.${GROUP_CLASS}`).forEach((group: HTMLElement): void => {
            group.remove();
        });
        doc.getElementById(STYLE_ID)?.remove();
    }

    return { decorateCard, rescan, dispose };
}
