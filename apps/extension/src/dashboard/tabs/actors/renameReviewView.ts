/**
 * @file renameReviewView.ts
 * @description 待确认改名列表：多候选或对不上的时候摆出来，点一下就改，不弹窗
 * @module dashboard/tabs/actors
 */
import type { PendingRenameReview, RenameCandidate } from '../../../features/actors';
import { actorSourceLabel } from '../../../features/actors';

export interface RenameReviewRow {
    key: string;
    actorId: string;
    siteId: string;
    platformLabel: string;
    staleName: string;
    /** 给人看的说明：为什么要他自己确认一次 */
    hint: string;
    candidates: RenameCandidate[];
}

const REVIEW_HINTS: Readonly<Record<PendingRenameReview['reason'], string>> = {
    multipleCandidates: '平台返回了好几个账号，不确定是哪个',
    notMarkedAsFormer: '平台没有说这个旧 ID 是他的',
    noCandidate: '平台没有返回可对上的账号',
};

/** 一条待确认项的界面行数据。 */
export function buildRenameReviewRow(review: PendingRenameReview): RenameReviewRow {
    return {
        key: `${review.actorId}:${review.siteId}:${review.staleName}`,
        actorId: review.actorId,
        siteId: review.siteId,
        platformLabel: actorSourceLabel(review.siteId),
        staleName: review.staleName,
        hint: REVIEW_HINTS[review.reason] ?? '需要你确认一次',
        candidates: review.candidates ?? [],
    };
}

/** 只留下还有待选账号的项，空的不上屏。 */
export function buildRenameReviewRows(reviews: readonly PendingRenameReview[]): RenameReviewRow[] {
    return reviews.map(buildRenameReviewRow).filter(row => row.candidates.length > 0);
}

function escapeHtml(value: string): string {
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/**
 * 列表 HTML。每行的每个候选一个「就是这个人」按钮：点一次直接改，不弹确认框；
 * 另有一个「先不改」把这行清掉。没有待确认项时返回空串，容器自己隐藏。
 */
export function buildRenameReviewHtml(rows: readonly RenameReviewRow[], total = rows.length): string {
    if (rows.length === 0) return '';

    const items = rows.map(row => `
            <li class="rename-review-item" data-actor-id="${escapeHtml(row.actorId)}" data-site-id="${escapeHtml(row.siteId)}" data-stale-name="${escapeHtml(row.staleName)}">
                <div class="rename-review-head">
                    <span class="rename-review-old">${escapeHtml(row.staleName)}</span>
                    <span class="rename-review-platform">${escapeHtml(row.platformLabel)}</span>
                </div>
                <p class="rename-review-hint">${escapeHtml(row.hint)}</p>
                <div class="rename-review-candidates">
                    ${row.candidates.map(candidate => `
                        <button type="button" class="rename-review-accept"
                                data-actor-id="${escapeHtml(row.actorId)}"
                                data-site-id="${escapeHtml(row.siteId)}"
                                data-stale-name="${escapeHtml(row.staleName)}"
                                data-name="${escapeHtml(candidate.name)}"
                                data-url="${escapeHtml(candidate.url ?? '')}">
                            就是 ${escapeHtml(candidate.name)}
                        </button>`).join('')}
                    <button type="button" class="rename-review-dismiss"
                            data-actor-id="${escapeHtml(row.actorId)}"
                            data-site-id="${escapeHtml(row.siteId)}"
                            data-stale-name="${escapeHtml(row.staleName)}">
                        先不改
                    </button>
                </div>
            </li>`).join('');

    return `
        <div class="rename-review-panel">
            <h4>有待确认的改名（${total} 条）</h4>
            <p class="rename-review-desc">下面这些 ID 在平台上已经搜不到了，平台给出的可能对上的账号列在这里，点一下就换过来。</p>
            <ul class="rename-review-list">${items}</ul>
        </div>
    `;
}
