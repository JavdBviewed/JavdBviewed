/**
 * @file shortCommentPopup.ts
 * @description JavBus 列表卡短评弹窗（设计稿 F3）：悬停列表卡出短评弹窗，锚定卡片左下
 *   （弹窗顶边落在卡片底边之下、左缘与卡片左缘对齐，故不遮封面番号区；触底翻向上）；
 *   数据复用评论解锁链路 ReviewBreakerService.getReviews（与详情页解锁面板同源 API），
 *   缓存复用其既有缓存机制——成功响应按番号缓存 300s（与签名缓存同窗），进行中请求按番号去重；
 *   未解锁（无新鲜缓存且取数未成功）时弹窗顶部显示解锁横幅（含解锁按钮，失败后可重试）；
 *   日主题白面板描边（与设置页卡片同语言：白底、1px 描边、8px 圆角、轻投影）；
 *   移出卡片 180ms 后收起，移入弹窗取消收起，Esc 立即收起。
 *   挂载形态：createShortCommentPopupMount({ isEnabled, document?, getCodeOrCardRoot?, getReviews? })，
 *   接线由主会话 installer 承担；jsdom 自测直接调用 update/dispose。
 * @module features/listEnhancement
 */
import { reviewBreakerService } from '../reviewUnlock';
import type { ReviewData, ReviewResponse } from '../reviewUnlock';
import { normalizeVideoCode } from '../embyLibrary/domain/libraryIndex';

/** 功能样式元素 id（幂等注入/撤除用）。 */
const STYLE_ID = 'x-javbus-comment-pop-style';
/** 弹窗类名。 */
export const POP_CLASS = 'x-javbus-comment-pop';
/** 解锁横幅类名（弹窗顶部）。 */
const BANNER_CLASS = 'x-javbus-comment-banner';
/** 解锁按钮类名。 */
const UNLOCK_BTN_CLASS = 'x-javbus-comment-unlock-btn';
/** 说明文字类名（加载/空/错误）。 */
const NOTE_CLASS = 'x-javbus-comment-note';
/** 评论列表类名。 */
const LIST_CLASS = 'x-javbus-comment-list';
/** 单条评论类名。 */
const ITEM_CLASS = 'x-javbus-comment-item';
/** 缓存有效期（ms）：与 ReviewBreakerService 签名缓存同窗（300 秒）。 */
const CACHE_TTL_MS = 300_000;
/** 弹窗最多展示的短评条数。 */
const MAX_SHOW = 5;
/** 移出卡片后收起弹窗的延迟（ms），移入弹窗可取消。 */
const CLOSE_DELAY_MS = 180;

/** 注入样式：日主题白面板描边 + 解锁横幅 + 评论条目。 */
const POP_CSS = `
  .${POP_CLASS} {
    position: fixed; z-index: 2147483000; width: 240px;
    padding: 8px 10px; background: #fff;
    border: 1px solid rgba(15, 23, 42, 0.12); border-radius: 8px;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.08);
  }
  .${BANNER_CLASS} {
    display: flex; align-items: center; gap: 6px; margin-bottom: 6px;
    padding: 3px 6px; border: 1px solid var(--x-javbus-red, #CC0000); border-radius: 6px;
    background: #fff; color: var(--x-javbus-red, #CC0000); font-size: 11px; line-height: 16px;
  }
  .${UNLOCK_BTN_CLASS} {
    border: 1px solid var(--x-javbus-red, #CC0000); border-radius: 999px;
    background: var(--x-javbus-red, #CC0000); color: #fff;
    font-size: 11px; line-height: 16px; padding: 0 8px; cursor: pointer;
  }
  .${UNLOCK_BTN_CLASS}:disabled { opacity: 0.5; cursor: default; }
  .${NOTE_CLASS} { color: #64748b; font-size: 11px; line-height: 16px; }
  .${LIST_CLASS} { display: flex; flex-direction: column; gap: 6px; }
  .${ITEM_CLASS} { border: 1px solid rgba(15, 23, 42, 0.10); border-radius: 6px; padding: 4px 6px; }
  .x-javbus-comment-meta { color: #64748b; font-size: 11px; line-height: 16px; }
  .x-javbus-comment-stars { color: #f59e0b; margin-right: 4px; }
  .x-javbus-comment-content {
    margin-top: 2px; font-size: 12px; line-height: 17px; color: #1f2937;
    display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
  }
`;

/** 取数依赖：默认走评论解锁链路，测试可注入同形函数。 */
export type ReviewsFetcher = (movieId: string, page?: number, limit?: number) => Promise<ReviewResponse>;

/** 挂载选项：开关回调、文档、卡根解析器、取数注入。 */
export interface ShortCommentPopupMountOptions {
    /** 功能开关回调，关闭时撤除弹窗与监听。 */
    isEnabled: () => boolean;
    /** 文档实例，缺省为全局 document。 */
    document?: Document;
    /** 列表根或单卡根解析器；缺省取 #waterfall。 */
    getCodeOrCardRoot?: () => HTMLElement | null;
    /** 取数注入：缺省 ReviewBreakerService.getReviews。 */
    getReviews?: ReviewsFetcher;
}

export interface ShortCommentPopupMount {
    /** 重新扫描卡片并绑定悬停监听（幂等）。 */
    update: () => void;
    /** 撤除弹窗、样式与全部监听，清空缓存。 */
    dispose: () => void;
}

interface CacheEntry {
    at: number;
    resp: ReviewResponse;
}

function ensureStyle(doc: Document): void {
    if (doc.getElementById(STYLE_ID)) return;
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = POP_CSS;
    doc.head.appendChild(style);
}

/** 番号提取：优先信息区首个 date，回落卡片链接首段。 */
function readCode(card: HTMLElement): string {
    const raw = card.querySelector<HTMLElement>('.photo-info date')?.textContent ?? '';
    const normalized = normalizeVideoCode(raw);
    if (normalized) return normalized;
    const href = card.querySelector<HTMLAnchorElement>('a.movie-box[href]')?.getAttribute('href') ?? '';
    return href.split('/').filter(Boolean)[0] ?? '';
}

/** 单条评论：作者/星级/点赞元信息 + 两行截断内容。 */
function renderReviewItem(doc: Document, review: ReviewData): HTMLElement {
    const item = doc.createElement('div');
    item.className = ITEM_CLASS;
    const meta = doc.createElement('span');
    meta.className = 'x-javbus-comment-meta';
    const stars = typeof review.rating === 'number' && review.rating > 0
        ? '★'.repeat(Math.min(5, Math.max(1, Math.round(review.rating))))
        : '';
    const parts = [stars ? `★ ${review.rating}` : '', review.author, typeof review.likes === 'number' && review.likes > 0 ? `点赞 ${review.likes}` : ''].filter(Boolean);
    meta.textContent = parts.join(' · ');
    const content = doc.createElement('p');
    content.className = 'x-javbus-comment-content';
    content.textContent = review.content;
    item.appendChild(meta);
    item.appendChild(content);
    return item;
}

/**
 * JavBus 列表短评弹窗挂载控制器：悬停出窗、左下锚定、解锁横幅、缓存去重。
 */
export function createShortCommentPopupMount(options: ShortCommentPopupMountOptions): ShortCommentPopupMount {
    const doc = options.document ?? document;
    const fetchReviews: ReviewsFetcher = options.getReviews ?? ((movieId, page, limit) => reviewBreakerService.getReviews(movieId, page, limit));
    const controller = new AbortController();
    let disposed = false;
    let pop: HTMLElement | null = null;
    let closeTimer: ReturnType<typeof setTimeout> | null = null;
    /** 成功响应缓存：番号 → { at, resp }，窗口与签名缓存一致（300s）。 */
    const cache = new Map<string, CacheEntry>();
    /** 进行中请求去重：番号 → Promise。 */
    const pending = new Map<string, Promise<ReviewResponse>>();

    const load = (code: string): Promise<ReviewResponse> => {
        const hit = cache.get(code);
        if (hit && Date.now() - hit.at <= CACHE_TTL_MS) return Promise.resolve(hit.resp);
        const inflight = pending.get(code);
        if (inflight) return inflight;
        const task = fetchReviews(code, 1, MAX_SHOW)
            .then(resp => {
                if (resp.success) cache.set(code, { at: Date.now(), resp });
                return resp;
            })
            .finally(() => pending.delete(code));
        pending.set(code, task);
        return task;
    };

    const cancelClose = (): void => {
        if (closeTimer) {
            clearTimeout(closeTimer);
            closeTimer = null;
        }
    };

    const removePop = (): void => {
        cancelClose();
        pop?.remove();
        pop = null;
    };

    const scheduleClose = (): void => {
        cancelClose();
        closeTimer = setTimeout(() => removePop(), CLOSE_DELAY_MS);
    };

    /** 弹窗顶部解锁横幅：未解锁态（取数未成功）显示，含解锁/重试按钮。 */
    const renderBanner = (error?: string): void => {
        if (!pop) return;
        let banner = pop.querySelector<HTMLElement>(`.${BANNER_CLASS}`);
        if (!banner) {
            banner = doc.createElement('div');
            banner.className = BANNER_CLASS;
            pop.insertBefore(banner, pop.firstChild);
        }
        banner.textContent = '';
        const label = doc.createElement('span');
        label.textContent = error ?? '短评未解锁';
        const button = doc.createElement('button');
        button.type = 'button';
        button.className = UNLOCK_BTN_CLASS;
        button.textContent = '解锁';
        button.addEventListener('click', () => {
            button.disabled = true;
            void load(codeOfBanner()).then(resp => renderResult(resp));
        });
        banner.appendChild(label);
        banner.appendChild(button);
    };

    let bannerCode = '';
    const codeOfBanner = (): string => bannerCode;

    const renderResult = (resp: ReviewResponse): void => {
        if (!pop) return;
        pop.querySelectorAll(`.${BANNER_CLASS}, .${LIST_CLASS}, .${NOTE_CLASS}`).forEach(el => el.remove());
        if (!resp.success) {
            renderBanner(resp.error);
            return;
        }
        const list = resp.data ?? [];
        if (list.length === 0) {
            const note = doc.createElement('span');
            note.className = NOTE_CLASS;
            note.textContent = '暂无短评';
            pop.appendChild(note);
            return;
        }
        const wrap = doc.createElement('div');
        wrap.className = LIST_CLASS;
        list.slice(0, MAX_SHOW).forEach(review => wrap.appendChild(renderReviewItem(doc, review)));
        pop.appendChild(wrap);
    };

    const openPop = (card: HTMLElement): void => {
        if (!options.isEnabled() || disposed) return;
        const code = readCode(card);
        if (!code) return;
        cancelClose();
        removePop();
        bannerCode = code;
        pop = doc.createElement('div');
        pop.className = POP_CLASS;
        doc.body.appendChild(pop);
        pop.addEventListener('mouseenter', cancelClose);
        pop.addEventListener('mouseleave', scheduleClose);
        const rect = card.getBoundingClientRect();
        pop.style.left = `${rect.left}px`;
        pop.style.top = `${rect.bottom + 4}px`;
        const cached = cache.get(code);
        if (cached && Date.now() - cached.at <= CACHE_TTL_MS) {
            renderResult(cached.resp);
        } else {
            renderBanner();
            void load(code).then(renderResult);
        }
        const height = pop.offsetHeight;
        if (height > 0 && rect.bottom + 4 + height > window.innerHeight) {
            pop.style.top = `${Math.max(0, rect.top - height - 4)}px`;
        }
    };

    const cards = (): HTMLElement[] => {
        const root = options.getCodeOrCardRoot?.() ?? doc.getElementById('waterfall');
        if (!root) return [];
        if (root.matches('.item')) return [root];
        return Array.from(root.querySelectorAll<HTMLElement>('.item'));
    };

    const bindCard = (card: HTMLElement): void => {
        if (card.dataset.xCommentBound === '1') return;
        card.dataset.xCommentBound = '1';
        card.addEventListener('mouseenter', () => openPop(card), { signal: controller.signal });
        card.addEventListener('mouseleave', () => { if (pop) scheduleClose(); }, { signal: controller.signal });
    };

    const update = (): void => {
        if (disposed) return;
        if (!options.isEnabled()) {
            removePop();
            doc.getElementById(STYLE_ID)?.remove();
            doc.querySelectorAll<HTMLElement>('.item').forEach(card => { delete card.dataset.xCommentBound; });
            return;
        }
        ensureStyle(doc);
        cards().forEach(bindCard);
    };

    const dispose = (): void => {
        disposed = true;
        controller.abort();
        removePop();
        doc.getElementById(STYLE_ID)?.remove();
        cache.clear();
        doc.querySelectorAll<HTMLElement>('.item').forEach(card => { delete card.dataset.xCommentBound; });
    };

    const onEscape = (event: KeyboardEvent): void => {
        if (event.key === 'Escape') removePop();
    };
    doc.addEventListener('keydown', onEscape, { signal: controller.signal });

    return { update, dispose };
}