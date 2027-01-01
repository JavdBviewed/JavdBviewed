/**
 * @file tagRowHighlight.ts
 * @description JavBus 列表卡类别标签行增强（设计稿 F2）：
 *   标签行取真站类别小标签形态——白底、1px 描边（--x-javbus-red）、小圆角、固定 18px 高，
 *   悬停加深描边；新种标记（今日新種/昨日新種）保留站点自身填色底，不参与描边改写；
 *   选中态红底白字：点击标签切换选中，选中集合按标签文本存 sessionStorage，翻页保持一致；
 *   行内标签溢出时收起为「更多 ▾」触发器（有布局按行宽贪心拟合，无布局按数量上限），
 *   点击弹层按触发控件左对齐下弹、触底翻向上，弹层日主题白面板描边，不压工具条；
 *   标签行单行不换行、标签固定高度，不撑高卡片。
 *   挂载形态：createTagRowHighlightMount({ isEnabled, document?, getCodeOrCardRoot? })，
 *   接线由主会话 installer 承担；jsdom 自测直接调用 update/dispose。
 * @module features/listEnhancement
 */

/** 功能样式元素 id（幂等注入/撤除用）。 */
const STYLE_ID = 'x-javbus-tag-row-style';
/** 标签行内小标签的增强类名（行选择器见 resolveRow）。 */
const TAG_CLASS = 'x-javbus-cat-tag';
/** 新种标记类名：保留站点填色底，不参与描边基态改写。 */
const FRESH_CLASS = 'x-javbus-tag-fresh';
/** 溢出收起的隐藏类名（display:none）。 */
const HIDDEN_CLASS = 'x-javbus-tag-hidden';
/** 选中态类名（红底白字）。 */
const SELECTED_CLASS = 'is-x-javbus-tag-selected';
/** 「更多 ▾」触发器类名。 */
const MORE_CLASS = 'x-javbus-tag-more';
/** 溢出弹层类名。 */
const POP_CLASS = 'x-javbus-tag-pop';
/** 弹层内隐藏标签的克隆按钮类名。 */
const POP_ITEM_CLASS = 'x-javbus-tag-pop-item';
/** 无布局环境（jsdom）每行可见标签数上限；有布局时按行宽贪心拟合。 */
const MAX_VISIBLE_TAGS = 3;
/** 「更多 ▾」触发器预留宽度（px），行宽拟合时为触发器留位。 */
const MORE_RESERVED_WIDTH = 56;
/** 标签间距（px），与样式 gap 保持一致。 */
const TAG_GAP = 4;
/** 选中集合的会话记忆键（按标签文本）。 */
const SELECTED_STORAGE_KEY = 'x-javbus-tag-selected';
/** 新种标记文本判据（真站文案今日新種/昨日新種及简写）。 */
const FRESH_TEXT_PATTERN = /新[種种]/;

/** 注入样式：类别小标签基态（白底 1px 描边小圆角）、悬停加深、选中红底白字、触发器与弹层。 */
const TAG_ROW_CSS = `
  :root { --x-javbus-red: #CC0000; }
  .photo-info .item-tag, .photo-info .tags {
    display: flex; flex-wrap: nowrap; align-items: center; gap: ${TAG_GAP}px; overflow: hidden;
  }
  .photo-info .item-tag > .${TAG_CLASS}:not(.${FRESH_CLASS}), .photo-info .tags > .${TAG_CLASS}:not(.${FRESH_CLASS}) {
    display: inline-flex; align-items: center; box-sizing: border-box;
    height: 18px; line-height: 18px; padding: 0 6px;
    border: 1px solid var(--x-javbus-red, #CC0000); border-radius: 4px;
    background: #fff; color: var(--x-javbus-red, #CC0000);
    font-size: 11px; text-decoration: none; cursor: pointer;
  }
  .photo-info .item-tag > .${TAG_CLASS}:not(.${FRESH_CLASS}):hover,
  .photo-info .tags > .${TAG_CLASS}:not(.${FRESH_CLASS}):hover { border-color: #990000; color: #990000; }
  .${TAG_CLASS}.${SELECTED_CLASS} {
    background: var(--x-javbus-red, #CC0000); border-color: var(--x-javbus-red, #CC0000); color: #fff;
  }
  .${TAG_CLASS}.${HIDDEN_CLASS} { display: none; }
  .${MORE_CLASS} {
    display: inline-flex; align-items: center; box-sizing: border-box;
    height: 18px; line-height: 18px; padding: 0 6px;
    border: 1px solid var(--x-javbus-red, #CC0000); border-radius: 4px;
    background: #fff; color: var(--x-javbus-red, #CC0000);
    font-size: 11px; cursor: pointer;
  }
  .${MORE_CLASS}:hover { border-color: #990000; color: #990000; }
  .${POP_CLASS} {
    position: fixed; z-index: 2147483000; max-width: 220px;
    display: flex; flex-direction: column; gap: ${TAG_GAP}px; padding: 6px;
    background: #fff; border: 1px solid rgba(15, 23, 42, 0.12); border-radius: 8px;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.08);
  }
  .${POP_ITEM_CLASS} {
    display: inline-flex; align-items: center; box-sizing: border-box;
    align-self: flex-start; height: 18px; line-height: 18px; padding: 0 6px;
    border: 1px solid var(--x-javbus-red, #CC0000); border-radius: 4px;
    background: #fff; color: var(--x-javbus-red, #CC0000);
    font-size: 11px; cursor: pointer;
  }
  .${POP_ITEM_CLASS}:hover { border-color: #990000; color: #990000; }
  .${POP_ITEM_CLASS}.${SELECTED_CLASS} {
    background: var(--x-javbus-red, #CC0000); border-color: var(--x-javbus-red, #CC0000); color: #fff;
  }
`;

/** 挂载选项：开关回调、文档（jsdom 自测可注入）、卡根解析器（缺省扫 #waterfall）。 */
export interface TagRowHighlightMountOptions {
    /** 功能开关回调，关闭时撤除样式/触发器/弹层。 */
    isEnabled: () => boolean;
    /** 文档实例，缺省为全局 document。 */
    document?: Document;
    /** 列表根或单卡根解析器；缺省取 #waterfall。 */
    getCodeOrCardRoot?: () => HTMLElement | null;
}

export interface TagRowHighlightMount {
    /** 重新扫描卡片并应用标签行样式、选中态与溢出收起（幂等）。 */
    update: () => void;
    /** 撤除样式、触发器、弹层与全部监听。 */
    dispose: () => void;
}

function ensureStyle(doc: Document): void {
    if (doc.getElementById(STYLE_ID)) return;
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = TAG_ROW_CSS;
    doc.head.appendChild(style);
}

/** 标签行：优先真站类别小标签行 .item-tag，回落 .tags 形态。 */
/** 标签样节点：带 item-tag/btn 类，或裸 button/a（真站与夹具形态不一）。 */
function isTagLike(node: Element): boolean {
    return node.classList.contains('item-tag')
        || node.classList.contains('btn')
        || node.tagName === 'BUTTON'
        || node.tagName === 'A';
}

function resolveRow(card: HTMLElement): HTMLElement | null {
    const chip = card.querySelector<HTMLElement>('.photo-info .item-tag')
        ?? card.querySelector<HTMLElement>('.photo-info .tags');
    if (!chip) return null;
    // 真站标签挂无类 span 容器、或直挂 .photo-info：首匹配可能是单个标签而非行容器。
    // 容器判定：匹配元素自身有标签子节点，或其父节点子元素全为标签样/多标签行 → 用容器/父节点。
    if (chip.querySelector('.item-tag, .btn')) return chip;
    const parent = chip.parentElement;
    const tagCount = card.querySelectorAll('.item-tag, .btn').length;
    if (parent && parent !== card && parent.children.length > 1
        && (Array.from(parent.children).every(isTagLike) || tagCount > 1)) {
        return parent;
    }
    return chip;
}

/** 行内小标签：排除功能自身注入的触发器。 */
function rowChips(row: HTMLElement): HTMLElement[] {
    return Array.from(row.children).filter((child): child is HTMLElement =>
        child instanceof HTMLElement && child.classList.contains(TAG_CLASS));
}

function chipText(chip: HTMLElement): string {
    return (chip.textContent || '').trim();
}

/** 读取选中集合（标签文本数组），坏数据回落空集合。 */
function readSelected(): Set<string> {
    try {
        const raw = window.sessionStorage.getItem(SELECTED_STORAGE_KEY);
        if (!raw) return new Set<string>();
        const parsed: unknown = JSON.parse(raw);
        if (!Array.isArray(parsed)) return new Set<string>();
        return new Set(parsed.filter((item): item is string => typeof item === 'string'));
    } catch {
        return new Set<string>();
    }
}

function writeSelected(selected: Set<string>): void {
    try {
        window.sessionStorage.setItem(SELECTED_STORAGE_KEY, JSON.stringify([...selected]));
    } catch {
        /* 会话记忆失败不阻断高亮本身 */
    }
}

/** 把选中集合刷到行内小标签与弹层克隆上（同文本跨卡一致高亮）。 */
function syncSelected(doc: Document): void {
    const selected = readSelected();
    doc.querySelectorAll<HTMLElement>(`.${TAG_CLASS}`).forEach(chip => {
        chip.classList.toggle(SELECTED_CLASS, selected.has(chipText(chip)));
    });
    doc.querySelectorAll<HTMLElement>(`.${POP_ITEM_CLASS}`).forEach(item => {
        item.classList.toggle(SELECTED_CLASS, selected.has(item.textContent?.trim() || ''));
    });
}

/** 切换标签文本的选中态（红底白字），行内与弹层克隆同步。 */
function toggleSelected(doc: Document, text: string): void {
    if (!text) return;
    const selected = readSelected();
    if (selected.has(text)) selected.delete(text);
    else selected.add(text);
    writeSelected(selected);
    syncSelected(doc);
}

/** 溢出收起：有布局按行宽贪心拟合（为触发器留位），无布局按数量上限。 */
function collapseRow(row: HTMLElement): void {
    const chips = rowChips(row);
    const width = row.clientWidth;
    let limit = chips.length;
    if (width > 0) {
        const widths = chips.map(chip => chip.offsetWidth || 0);
        const total = widths.reduce((acc, w) => acc + w, 0) + TAG_GAP * Math.max(0, chips.length - 1);
        if (total > width) {
            limit = 0;
            let acc = 0;
            for (let i = 0; i < chips.length; i += 1) {
                const need = acc + (i > 0 ? TAG_GAP : 0) + widths[i];
                const withReserve = need + (i < chips.length - 1 ? TAG_GAP + MORE_RESERVED_WIDTH : 0);
                if (withReserve > width) break;
                limit = i + 1;
                acc = need;
            }
        }
    } else {
        limit = Math.min(chips.length, MAX_VISIBLE_TAGS);
    }
    chips.forEach((chip, index) => chip.classList.toggle(HIDDEN_CLASS, index >= limit));
}

/** 隐藏标签数 > 0 时在行尾挂「更多 ▾」触发器，否则撤除。 */
function syncMoreButton(doc: Document, row: HTMLElement): void {
    const hidden = rowChips(row).filter(chip => chip.classList.contains(HIDDEN_CLASS)).length;
    const existing = row.querySelector<HTMLElement>(`.${MORE_CLASS}`);
    if (hidden === 0) {
        existing?.remove();
        return;
    }
    if (existing) return;
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = MORE_CLASS;
    button.textContent = '更多 ▾';
    row.appendChild(button);
}

/** 打开/关闭溢出弹层：按触发控件左对齐下弹、触底翻向上；单弹层实例。 */
function togglePop(doc: Document, trigger: HTMLElement): void {
    const existing = doc.querySelector<HTMLElement>(`.${POP_CLASS}`);
    if (existing) {
        existing.remove();
        return;
    }
    const row = trigger.parentElement;
    if (!row) return;
    const hidden = rowChips(row).filter(chip => chip.classList.contains(HIDDEN_CLASS));
    const pop = doc.createElement('div');
    pop.className = POP_CLASS;
    for (const chip of hidden) {
        const item = doc.createElement('button');
        item.type = 'button';
        item.className = POP_ITEM_CLASS;
        item.textContent = chipText(chip);
        item.addEventListener('click', () => toggleSelected(doc, item.textContent?.trim() || ''));
        pop.appendChild(item);
    }
    doc.body.appendChild(pop);
    syncSelected(doc);
    const rect = trigger.getBoundingClientRect();
    pop.style.left = `${rect.left}px`;
    pop.style.top = `${rect.bottom + 4}px`;
    const height = pop.offsetHeight;
    if (height > 0 && rect.bottom + 4 + height > window.innerHeight) {
        pop.style.top = `${Math.max(0, rect.top - height - 4)}px`;
    }
}

/**
 * JavBus 列表类别标签行挂载控制器：update 幂等重扫，dispose 全撤。
 */
export function createTagRowHighlightMount(options: TagRowHighlightMountOptions): TagRowHighlightMount {
    const doc = options.document ?? document;
    const controller = new AbortController();
    let disposed = false;

    const cards = (): HTMLElement[] => {
        const root = options.getCodeOrCardRoot?.() ?? doc.getElementById('waterfall');
        if (!root) return [];
        if (root.matches('.item')) return [root];
        return Array.from(root.querySelectorAll<HTMLElement>('.item'));
    };

    const bindChip = (chip: HTMLElement): void => {
        if (chip.dataset.xTagBound === '1') return;
        chip.dataset.xTagBound = '1';
        chip.addEventListener('click', () => toggleSelected(doc, chipText(chip)), { signal: controller.signal });
    };

    const bindTrigger = (button: HTMLElement): void => {
        if (button.dataset.xTagBound === '1') return;
        button.dataset.xTagBound = '1';
        button.addEventListener('click', event => {
            event.stopPropagation();
            togglePop(doc, button);
        }, { signal: controller.signal });
    };

    const processCard = (card: HTMLElement): void => {
        const row = resolveRow(card);
        if (!row) return;
        for (const child of Array.from(row.children)) {
            if (!(child instanceof HTMLElement)) continue;
            if (child.classList.contains(MORE_CLASS)) continue;
            // 行容器可能含非标签子节点（番号/日期 span）：只给标签样节点加类与绑定。
            if (!child.classList.contains(TAG_CLASS) && !isTagLike(child)) continue;
            child.classList.add(TAG_CLASS);
            if (FRESH_TEXT_PATTERN.test(chipText(child))) child.classList.add(FRESH_CLASS);
            bindChip(child);
        }
        // 单标签行（row 即标签本身）：自绑。
        if (!row.querySelector(`.${TAG_CLASS}`)) {
            row.classList.add(TAG_CLASS);
            bindChip(row);
        }
        syncSelected(doc);
        collapseRow(row);
        syncMoreButton(doc, row);
        const more = row.querySelector<HTMLElement>(`.${MORE_CLASS}`);
        if (more) bindTrigger(more);
    };

    const onDocumentClick = (event: Event): void => {
        const pop = doc.querySelector<HTMLElement>(`.${POP_CLASS}`);
        if (!pop) return;
        const target = event.target as Node | null;
        if (target && (pop.contains(target) || (target instanceof HTMLElement && target.closest(`.${MORE_CLASS}`)))) return;
        pop.remove();
    };

    const onKeyDown = (event: KeyboardEvent): void => {
        if (event.key === 'Escape') doc.querySelector(`.${POP_CLASS}`)?.remove();
    };

    const onResize = (): void => {
        if (disposed) return;
        cards().forEach(card => {
            const row = resolveRow(card);
            if (row) collapseRow(row);
        });
    };

    const update = (): void => {
        if (disposed) return;
        if (!options.isEnabled()) {
            doc.getElementById(STYLE_ID)?.remove();
            doc.querySelectorAll(`.${POP_CLASS}, .${MORE_CLASS}`).forEach(el => el.remove());
            return;
        }
        ensureStyle(doc);
        cards().forEach(processCard);
    };

    const dispose = (): void => {
        disposed = true;
        controller.abort();
        doc.getElementById(STYLE_ID)?.remove();
        doc.querySelectorAll(`.${POP_CLASS}`).forEach(el => el.remove());
        doc.querySelectorAll<HTMLElement>(`.${MORE_CLASS}`).forEach(el => {
            delete el.dataset.xTagBound;
            el.remove();
        });
        doc.querySelectorAll<HTMLElement>(`.${TAG_CLASS}`).forEach(chip => {
            delete chip.dataset.xTagBound;
        });
    };

    doc.addEventListener('click', onDocumentClick, { signal: controller.signal });
    doc.addEventListener('keydown', onKeyDown, { signal: controller.signal });
    window.addEventListener('resize', onResize, { signal: controller.signal });

    return { update, dispose };
}
