/**
 * @file javbusMount.ts
 * @description JavBus 侧评论解锁挂载：JavBus 详情页原生没有评论区，挂载「评论」面板并以
 *   ReviewBreakerService（与 JAV-JHS 同源 API）取全量评论渲染；未解锁时面板给出横幅按钮，
 *   点击后取数渲染，失败保留重试按钮。门控=videoEnhancement 主开关 ∧ enableReviewBreaker
 *   子开关（与 JavDB 侧 runReviewBreaker 同一开关），不新增设置项。
 *   插入锚点：优先详情增强面板（.jdb-detail-entry-panel）之后，其次演员盒（.star-box）、
 *   信息列（.col-md-3.info），均缺失时不挂载。
 * @module features/reviewUnlock
 */
import { reviewBreakerService } from './index';
import type { ReviewData } from './index';
import { enhanceReviewLinkShortcuts } from './linkShortcuts';
import { getSettings } from '../../utils/storage';

export interface ReviewUnlockJavbusOptions {
    /** 功能开关回调（主开关 ∧ 子开关），关闭时撤除已挂面板。 */
    isEnabled: () => boolean;
    /** 番号提取：默认从 JavBus 详情 URL（/<CODE>）解析；测试可注入。 */
    getCode?: () => string | null;
}

/** 面板根节点 id（幂等去重用）。 */
const PANEL_ID = 'jdb-review-unlock-panel';
const STYLE_ID = 'jdb-review-unlock-styles';

function defaultGetCode(): string | null {
    const seg = window.location.pathname.split('/').filter(Boolean)[0];
    if (!seg || seg === 'search' || seg.startsWith('star') || seg.startsWith('genre')) return null;
    return seg;
}

function injectStyles(): void {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      .jdb-review-unlock-panel { display: block; }
      .jdb-review-unlock-body { margin-left: 0.5rem; display: inline-flex; flex-direction: column; gap: 0.35rem; vertical-align: middle; }
      .jdb-review-unlock-btn {
        border: 1px solid rgba(15, 23, 42, 0.18);
        border-radius: 999px;
        background: #ffffff;
        color: #0f73a8;
        font-size: 0.8125rem;
        line-height: 1.4;
        padding: 0.15rem 0.7rem;
        cursor: pointer;
      }
      .jdb-review-unlock-btn:hover { border-color: #0f73a8; }
      .jdb-review-note { color: #64748b; font-size: 0.75rem; }
      .jdb-review-list { display: flex; flex-direction: column; gap: 0.4rem; }
      .jdb-review-item {
        background: #ffffff;
        border: 1px solid rgba(15, 23, 42, 0.10);
        border-radius: 8px;
        padding: 0.45rem 0.6rem;
      }
      .jdb-review-meta { color: #64748b; font-size: 0.75rem; }
      .jdb-review-stars { color: #f59e0b; margin-right: 0.35rem; }
      .jdb-review-content { margin-top: 0.2rem; font-size: 0.8125rem; color: #1f2937; word-break: break-word; }
    `;
    document.head.appendChild(style);
}

function findAnchor(): HTMLElement | null {
    const candidates = ['.jdb-detail-entry-panel', '.star-box', '.col-md-3.info'];
    for (const selector of candidates) {
        const el = document.querySelector<HTMLElement>(selector);
        if (el?.parentElement) return el;
    }
    return null;
}

function renderReviewItem(review: ReviewData): HTMLElement {
    const item = document.createElement('div');
    item.className = 'jdb-review-item';
    const meta = document.createElement('span');
    meta.className = 'jdb-review-meta';
    const stars = typeof review.rating === 'number' && review.rating > 0
        ? '★'.repeat(Math.min(5, Math.max(1, Math.round(review.rating))))
        : '';
    const parts = [stars ? `★ ${review.rating}` : '', review.author, review.date, typeof review.likes === 'number' ? `点赞 ${review.likes}` : ''].filter(Boolean);
    meta.textContent = parts.join(' · ');
    const content = document.createElement('p');
    content.className = 'jdb-review-content';
    content.textContent = review.content;
    item.appendChild(meta);
    item.appendChild(content);
    return item;
}

/** 面板评论渲染后注入快捷按钮：门控与详情页注入点同口径（增强主开关 ∧ 115 子开关；OpenList 需已配置）。 */
async function applyLinkShortcuts(root: HTMLElement, videoId: string): Promise<void> {
    const settings = await getSettings();
    const ve = (settings as { videoEnhancement?: Record<string, unknown> }).videoEnhancement ?? {};
    const openlist = (settings as { openlist?: { baseUrl?: string; token?: string } }).openlist ?? null;
    enhanceReviewLinkShortcuts(root, {
        videoId,
        enable115: ve.enableReviewEnhancement === true && ve.enableReviewPush115 !== false,
        enableOpenlist: ve.enableReviewEnhancement === true && Boolean(openlist?.baseUrl && openlist?.token),
    });
}

/**
 * JavBus 评论解锁挂载控制器：update 在每次详情页就绪时调用（幂等），dispose 撤除面板。
 */
export function createReviewUnlockJavbusMount(options: ReviewUnlockJavbusOptions): {
    update: (page?: unknown) => void;
    dispose: () => void;
} {
    const getCode = options.getCode ?? defaultGetCode;
    let running = false;

    const removePanel = (): void => {
        document.querySelectorAll(`#${PANEL_ID}`).forEach(el => el.remove());
    };

    const update = (page?: unknown): void => {
        void page;
        if (!options.isEnabled()) {
            removePanel();
            return;
        }
        const code = getCode();
        if (!code) {
            removePanel();
            return;
        }
        removePanel();
        const anchor = findAnchor();
        if (!anchor?.parentElement) return;
        injectStyles();

        const panel = document.createElement('section');
        panel.id = PANEL_ID;
        panel.className = 'panel-block jdb-review-unlock-panel';
        const label = document.createElement('strong');
        label.textContent = '评论:';
        const body = document.createElement('div');
        body.className = 'jdb-review-unlock-body';
        panel.appendChild(label);
        panel.appendChild(body);
        anchor.parentElement.insertBefore(panel, anchor.nextSibling);

        const renderButton = (text: string, onClick: () => void): void => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'jdb-review-unlock-btn';
            btn.textContent = text;
            btn.addEventListener('click', onClick);
            body.appendChild(btn);
        };

        const unlock = async (): Promise<void> => {
            if (running) return;
            running = true;
            body.textContent = '';
            const note = document.createElement('span');
            note.className = 'jdb-review-note';
            note.textContent = '🔓 正在解锁评论...';
            body.appendChild(note);
            try {
                const resp = await reviewBreakerService.getReviews(code, 1, 50);
                const list = resp.success && Array.isArray(resp.data) ? resp.data : [];
                body.textContent = '';
                if (list.length > 0) {
                    const wrap = document.createElement('div');
                    wrap.className = 'jdb-review-list';
                    list.slice(0, 50).forEach(review => wrap.appendChild(renderReviewItem(review)));
                    body.appendChild(wrap);
                    // 评论渲染后补磁链/ed2k/直链的快捷下载按钮（门控随评论区子开关与 OpenList 配置）。
                    void applyLinkShortcuts(wrap, code);
                    const count = document.createElement('span');
                    count.className = 'jdb-review-note';
                    count.textContent = `已解锁 ${list.length} 条评论`;
                    body.appendChild(count);
                } else if (resp.success) {
                    const empty = document.createElement('span');
                    empty.className = 'jdb-review-note';
                    empty.textContent = '暂无评论';
                    body.appendChild(empty);
                } else {
                    const err = document.createElement('span');
                    err.className = 'jdb-review-note';
                    err.textContent = resp.error || '评论获取失败';
                    body.appendChild(err);
                    renderButton('重试', () => { void unlock(); });
                }
            } finally {
                running = false;
            }
        };

        renderButton('解锁全部评论', () => { void unlock(); });
    };

    return { update, dispose: removePanel };
}