/**
 * @file modalScrollGuard.ts
 * @description 弹窗守卫：弹窗出现时锁住背后的页面滚动，弹窗全部关掉后还原。
 * @module dashboard/ui
 */

/**
 * Dashboard 里会被“当成一层背景遮罩”的容器类名。
 *
 * 从 modalLegacy.css / 各页面样式表里实际存在的全屏 fixed 层收集来：
 * 新增弹窗家族时必须在这里登记，否则背景会重新被滚穿。
 * tests/regression/modalScrollOverlayCoverage.test.ts 会扫样式表拦漏登记。
 */
export const MODAL_OVERLAY_CLASS_NAMES = [
    // 常驻 modal 分区（dashboard-modals.html 与各 feature 走的同一套）
    'modal-overlay',
    // modalLegacy.css 里的整屏壳（#dataViewModal 用它，里面还套一层 .modal-overlay）
    'modal',
    // 新 UI 工具箱的遮罩
    'c-modal-overlay',
    // 导入 / 迁移
    'import-modal-overlay',
    // WebDAV 配置：外层容器内联 display 控制显隐，遮罩本身跟着走
    'webdav-config-modal',
    'webdav-config-modal-overlay',
    // 新作品订阅管理
    'subscription-management-modal',
    // 新作品配置、演员选择
    'new-works-config-modal',
    'actor-selector-modal',
    // 演员 / 记录编辑、批量状态、通用确认、清单选择
    'edit-actor-modal',
    'edit-record-modal',
    'batch-status-modal',
    'custom-confirm-modal',
    'list-picker-panel',
    // Cloudflare 验证
    'cloudflare-verification-modal',
    // 隐私密码（内联样式控制显隐，样式表里查不到）
    'privacy-modal-overlay',
    'password-setup-modal-overlay',
    // 数据同步页「同步设置」弹窗（sync.css）
    'sync-settings-modal-overlay',
] as const;

/** 拼好的遮罩选择器，判定“有没有弹窗”只看这一处。 */
export const MODAL_OVERLAY_SELECTOR = MODAL_OVERLAY_CLASS_NAMES.map((name) => `.${name}`).join(',');

/**
 * 锁背景滚动只有这一个类名，和 modalLegacy.css 里的
 * body.modal-open{overflow:hidden !important} 是同一条契约。
 */
export const MODAL_SCROLL_LOCK_CLASS_NAME = 'modal-open';

/**
 * 内嵌到页面文档流里的遮罩不再遮挡背景，不应锁住页面滚动。
 *
 * 调度中心页面化会把遗留弹窗骨架搬进设置页正文，保留 `.modal-overlay` 以复用样式，
 * 但它已经 `position: static`、不覆盖视口；守卫按遮罩显隐判定时会把它当成打开的弹窗，
 * 从而给 body/html 加上滚动锁。各内嵌宿主在进入内嵌态时挂上该标记，退出时移除。
 */
export const MODAL_INLINE_EMBED_ATTR = 'data-modal-inline-embed';

/** 观察器合并窗口：一次开关会连着改动好几个 class，等它们落定再判一次。 */
const SCAN_DELAY_MS = 120;

/** 判定滚动位置是否“跑掉了”的容差（px），亚像素抖动不算。 */
const SCROLL_TOLERANCE_PX = 2;

interface ScrollDelta {
    /** null 表示拿不到方向（触摸滑动），任一方向都算可滚 */
    x: number | null;
    y: number | null;
}

interface ModalScrollGuardState {
    locked: boolean;
    scrollTopAtLock: number;
    htmlOverflowBeforeLock: string;
    scrollIntentBound: boolean;
    scanTimer: ReturnType<typeof setTimeout> | null;
    observer: MutationObserver | null;
    dispose: (() => void) | null;
}

let guardState: ModalScrollGuardState | null = null;

function readStyle(element: Element): CSSStyleDeclaration | null {
    try {
        return getComputedStyle(element);
    } catch {
        return null;
    }
}

/**
 * 元素自己或任一祖先没有布局盒子，就算没显示。
 *
 * jsdom 没有布局，所以只认 computed display 与 `.hidden` 工具类，
 * 不依赖 getBoundingClientRect / offsetParent。
 */
export function isElementDisplayed(element: HTMLElement): boolean {
    if (element.classList.contains('hidden')) return false;
    let node: HTMLElement | null = element;
    while (node) {
        const style = readStyle(node);
        if (style && style.display === 'none') return false;
        node = node.parentElement;
    }
    return true;
}

/**
 * 这一层遮罩现在是不是“开着”。
 *
 * 各家族的显隐写法不同（.visible / .is-active / 内联 display / opacity 过渡），
 * 统一按 computed 的 display + visibility + opacity 判，避免逐个点名各自的开关类。
 */
export function isOverlayOpen(element: HTMLElement): boolean {
    // 已搬进正文文档流的内嵌视图不构成遮罩，不能触发背景滚动锁。
    if (element.hasAttribute(MODAL_INLINE_EMBED_ATTR)) return false;
    if (!isElementDisplayed(element)) return false;
    const style = readStyle(element);
    if (!style) return false;
    if (style.visibility === 'hidden' || style.visibility === 'collapse') return false;
    const opacity = Number.parseFloat(style.opacity);
    if (Number.isFinite(opacity) && opacity < 0.05) return false;
    return true;
}

/** 找当前开着的遮罩；没有就返回 null。 */
export function findOpenOverlay(): HTMLElement | null {
    let candidates: NodeListOf<HTMLElement>;
    try {
        candidates = document.querySelectorAll<HTMLElement>(MODAL_OVERLAY_SELECTOR);
    } catch {
        return null;
    }
    for (const candidate of candidates) {
        if (isOverlayOpen(candidate)) return candidate;
    }
    return null;
}

/** 从事件目标往上找，找到它所在的那层开着的遮罩。 */
function closestOpenOverlay(start: EventTarget | null): HTMLElement | null {
    if (!(start instanceof Element)) return null;
    let node: Element | null = start;
    while (node) {
        if (node instanceof HTMLElement && node.matches(MODAL_OVERLAY_SELECTOR) && isOverlayOpen(node)) {
            return node;
        }
        node = node.parentElement;
    }
    return null;
}

function isScrollableOverflow(overflow: string): boolean {
    return overflow === 'auto' || overflow === 'scroll' || overflow === 'overlay';
}

/**
 * 这个轴上还能不能继续滚。
 *
 * delta 为 null 表示方向未知（触摸滑动），只要能滚就算可滚。
 */
function canConsumeAxis(overflow: string, extent: number, clientExtent: number, position: number, delta: number | null): boolean {
    if (!isScrollableOverflow(overflow)) return false;
    if (extent - clientExtent <= 1) return false;
    if (delta === null) return true;
    if (delta > 0) return extent - clientExtent - position > 1;
    if (delta < 0) return position > 1;
    return false;
}

function canConsumeScroll(element: HTMLElement, delta: ScrollDelta): boolean {
    const style = readStyle(element);
    if (!style) return false;
    const vertical = canConsumeAxis(style.overflowY, element.scrollHeight, element.clientHeight, element.scrollTop, delta.y);
    if (vertical) return true;
    return canConsumeAxis(style.overflowX, element.scrollWidth, element.clientWidth, element.scrollLeft, delta.x);
}

/**
 * 滚动意图是否落在遮罩内部的滚动区里。
 *
 * 只在“事件目标 → 遮罩根”这一段里找可滚容器：
 * 遮罩背后的 tab 内容也常是滚动容器，不能让它吃掉滚动（那就是穿透）。
 */
function scrollAllowedInsideOverlay(target: EventTarget | null, delta: ScrollDelta): boolean {
    const overlay = closestOpenOverlay(target);
    if (!overlay) return false;
    let node: Element | null = target instanceof Element ? target : null;
    while (node) {
        if (node instanceof HTMLElement && canConsumeScroll(node, delta)) return true;
        if (node === overlay) break;
        node = node.parentElement;
    }
    return false;
}

function readScrollTop(): number {
    const scrollY = window.scrollY;
    if (typeof scrollY === 'number') return scrollY;
    return document.documentElement.scrollTop;
}

/** 把滚动位置拉回上锁前那一点；overflow 切换在部分环境会把页面打回顶部。 */
function pullBackScrollTo(top: number): void {
    const root = document.documentElement;
    const restore = () => {
        if (Math.abs(readScrollTop() - top) <= SCROLL_TOLERANCE_PX) return;
        const behaviorBefore = root.style.scrollBehavior;
        root.style.scrollBehavior = 'auto';
        try {
            window.scrollTo(0, top);
        } catch {
            return;
        } finally {
            root.style.scrollBehavior = behaviorBefore;
        }
    };
    restore();
    if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(restore);
    }
}

function handleScrollIntent(event: Event): void {
    const state = guardState;
    if (!state || !state.locked) return;
    const isWheel = typeof WheelEvent !== 'undefined' && event instanceof WheelEvent;
    const delta: ScrollDelta = isWheel ? { x: event.deltaX, y: event.deltaY } : { x: null, y: null };
    if (scrollAllowedInsideOverlay(event.target, delta)) return;
    if (event.cancelable) event.preventDefault();
}

/**
 * 滚轮 / 触摸监听只在锁定期间挂上。
 *
 * wheel 默认是 passive 的，常驻非 passive 监听会拖累整页滚动，
 * 所以上锁时挂、解锁时摘。
 */
function bindScrollIntent(): void {
    const state = guardState;
    if (!state || state.scrollIntentBound) return;
    window.addEventListener('wheel', handleScrollIntent, { capture: true, passive: false });
    window.addEventListener('touchmove', handleScrollIntent, { capture: true, passive: false });
    state.scrollIntentBound = true;
}

function unbindScrollIntent(): void {
    const state = guardState;
    if (!state || !state.scrollIntentBound) return;
    window.removeEventListener('wheel', handleScrollIntent, { capture: true });
    window.removeEventListener('touchmove', handleScrollIntent, { capture: true });
    state.scrollIntentBound = false;
}

function enterLock(state: ModalScrollGuardState): void {
    state.locked = true;
    state.scrollTopAtLock = readScrollTop();
    state.htmlOverflowBeforeLock = document.documentElement.style.overflow;
    document.body.classList.add(MODAL_SCROLL_LOCK_CLASS_NAME);
    document.documentElement.style.overflow = 'hidden';
    bindScrollIntent();
    pullBackScrollTo(state.scrollTopAtLock);
}

/**
 * 已经锁着时补一次写入。
 *
 * 叠层弹窗里关掉一个，别的弹窗（dataViewModal / confirmModal 这类）
 * 会顺手把 overflow 或类名清掉，这里按状态补回来，写前先比旧值。
 */
function reassertLock(): void {
    if (!document.body.classList.contains(MODAL_SCROLL_LOCK_CLASS_NAME)) {
        document.body.classList.add(MODAL_SCROLL_LOCK_CLASS_NAME);
    }
    if (document.documentElement.style.overflow !== 'hidden') {
        document.documentElement.style.overflow = 'hidden';
    }
    bindScrollIntent();
}

function exitLock(state: ModalScrollGuardState): void {
    state.locked = false;
    document.body.classList.remove(MODAL_SCROLL_LOCK_CLASS_NAME);
    document.documentElement.style.overflow = state.htmlOverflowBeforeLock;
    state.htmlOverflowBeforeLock = '';
    unbindScrollIntent();
    pullBackScrollTo(state.scrollTopAtLock);
}

/**
 * 按当前 DOM 判一次要不要锁，状态翻转才写 DOM。
 * @returns 本次判定后的锁定状态
 */
export function syncModalScrollLock(): boolean {
    const state = guardState;
    if (!state) return false;
    if (!document.body) return false;
    const shouldLock = findOpenOverlay() !== null;
    if (shouldLock === state.locked) {
        if (shouldLock) reassertLock();
        return state.locked;
    }
    if (shouldLock) {
        enterLock(state);
    } else {
        exitLock(state);
    }
    return state.locked;
}

/** 当前是否锁着，给调用方和测试看。 */
export function isModalScrollLocked(): boolean {
    return guardState?.locked === true;
}

function scheduleScan(): void {
    const state = guardState;
    if (!state || state.scanTimer !== null) return;
    state.scanTimer = setTimeout(() => {
        if (!guardState) return;
        guardState.scanTimer = null;
        syncModalScrollLock();
    }, SCAN_DELAY_MS);
}

/**
 * 淡出结束后补一次判定。
 *
 * 弹窗收起来是 opacity 1 → 0 的 0.3s 过渡，过渡期间 computed 仍是“可见”，
 * 而过渡本身不产生 mutation；不在这里补一刀就会一直锁着。
 */
function handleTransitionSettled(): void {
    scheduleScan();
}

/**
 * 装上弹窗滚动守卫（重复调用返回同一个卸载函数，不会挂两套监听）。
 * @returns 卸载函数
 */
export function installModalScrollGuard(): () => void {
    const existingDispose = guardState?.dispose;
    if (existingDispose) return existingDispose;

    const state: ModalScrollGuardState = {
        locked: false,
        scrollTopAtLock: 0,
        htmlOverflowBeforeLock: '',
        scrollIntentBound: false,
        scanTimer: null,
        observer: null,
        dispose: null,
    };
    guardState = state;

    try {
        state.observer = new MutationObserver(scheduleScan);
        state.observer.observe(document.documentElement, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['class', 'style', 'hidden', MODAL_INLINE_EMBED_ATTR],
        });
    } catch {
        state.observer = null;
    }

    document.addEventListener('transitionend', handleTransitionSettled, true);
    document.addEventListener('transitioncancel', handleTransitionSettled, true);
    document.addEventListener('animationend', handleTransitionSettled, true);

    const dispose = () => {
        if (state.scanTimer !== null) {
            clearTimeout(state.scanTimer);
            state.scanTimer = null;
        }
        state.observer?.disconnect();
        state.observer = null;
        document.removeEventListener('transitionend', handleTransitionSettled, true);
        document.removeEventListener('transitioncancel', handleTransitionSettled, true);
        document.removeEventListener('animationend', handleTransitionSettled, true);
        unbindScrollIntent();
        if (state.locked) exitLock(state);
        state.dispose = null;
        if (guardState === state) guardState = null;
    };
    state.dispose = dispose;

    if (document.body) {
        syncModalScrollLock();
    } else {
        document.addEventListener('DOMContentLoaded', () => { syncModalScrollLock(); }, { once: true });
    }

    return dispose;
}
