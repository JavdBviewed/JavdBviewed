/**
 * @file renameReviewRuntime.ts
 * @description 待确认改名列表的挂载：点一下按钮就把这条改名落实，不弹确认框
 * @module dashboard/tabs/actors
 */
import type { ActorRecord, PendingRenameReview } from '../../../features/actors';

export interface RenameReviewRuntimeHandlers {
    /** 用户点了某个候选：落数据 + 刷新列表，由调用方实现 */
    confirm(review: PendingRenameReview, candidate: { name: string; url?: string }): void | Promise<void>;
    logError(context: string, error: unknown): void;
}

/** 按 dataset 找回原始待确认项，避免把候选名再拼回去时丢信息。 */
function findReview(reviews: readonly PendingRenameReview[], actorId: string, siteId: string, staleName: string): PendingRenameReview | undefined {
    return reviews.find(review => review.actorId === actorId && review.siteId === siteId && review.staleName === staleName);
}

/** 同一次挂载只绑一遍，重复渲染时先清掉旧标记。 */
const boundMarker = 'data-rename-review-bound';

export function setupRenameReviewRuntime(
    root: HTMLElement,
    reviews: readonly PendingRenameReview[],
    handlers: RenameReviewRuntimeHandlers,
): void {
    if (root.getAttribute(boundMarker) === '1') return;
    root.setAttribute(boundMarker, '1');

    root.querySelectorAll<HTMLButtonElement>('.rename-review-accept').forEach(button => {
        button.addEventListener('click', async event => {
            event.preventDefault();
            const target = event.currentTarget as HTMLButtonElement;
            const review = findReview(
                reviews,
                target.dataset.actorId ?? '',
                target.dataset.siteId ?? '',
                target.dataset.staleName ?? '',
            );
            const name = target.dataset.name ?? '';
            if (!review || !name) return;

            target.disabled = true;
            try {
                await handlers.confirm(review, { name, url: target.dataset.url || undefined });
            } catch (error) {
                target.disabled = false;
                handlers.logError('[Actor] 确认改名失败:', error);
            }
        });
    });
}

/** 释放挂载标记（面板被替换内容后重新绑）。 */
export function resetRenameReviewRuntime(root: HTMLElement): void {
    root.removeAttribute(boundMarker);
}

/** 演员库里哪些记录不该再走 JavDB 的作品入口（防御性判断，界面按来源隐藏入口）。 */
export function actorHasWorksSection(actor: ActorRecord): boolean {
    return !actor.source || actor.source === 'javdb' || actor.source === 'local';
}
