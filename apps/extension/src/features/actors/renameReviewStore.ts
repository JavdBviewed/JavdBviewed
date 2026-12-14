/**
 * @file renameReviewStore.ts
 * @description 待确认改名的存放：独立存储键，确认或取消即清除，不设过期也不设条数上限
 * @module features/actors
 *
 * 为什么单独一个键：设置页保存走的是"按表单重建整个 settings 对象再写回"，
 * 待确认项若住在 settings 里，用户存一次设置就可能把它们整块抹掉。
 * 存放的是人还没表态的线索，丢了就等于那次平台反查白做。
 */
import type { PendingRenameReview } from './identityRenameFollow';
import { getValue, setValue } from '../../utils/storage';
import { STORAGE_KEYS } from '../../utils/config';

/** 一条待确认改名的唯一键：同一个人、同一个平台、同一个失效旧名算同一条。 */
export function renameReviewKey(review: Pick<PendingRenameReview, 'actorId' | 'siteId' | 'staleName'>): string {
  return `${review.actorId}:${review.siteId}:${review.staleName}`;
}

function isReviewShape(value: unknown): value is PendingRenameReview {
  if (!value || typeof value !== 'object') return false;
  const review = value as Partial<PendingRenameReview>;
  return typeof review.actorId === 'string'
    && typeof review.siteId === 'string'
    && typeof review.staleName === 'string'
    && Array.isArray(review.candidates);
}

function parsePendingRenameReviews(value: unknown): PendingRenameReview[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isReviewShape).map(review => ({
    ...review,
    candidates: review.candidates.filter(candidate => candidate && typeof candidate.name === 'string'),
  }));
}

/**
 * 两份待确认列表按条目并集合并：两边独有的条目都保留，同键（actorId:siteId:staleName）
 * 取 foundAt 更新的一方，平局以 incoming 为准。不删除任何一边已有的条目。
 */
export function mergePendingRenameReviews(localValue: unknown, incomingValue: unknown): PendingRenameReview[] {
  const byKey = new Map<string, PendingRenameReview>();
  for (const review of parsePendingRenameReviews(localValue)) {
    byKey.set(renameReviewKey(review), review);
  }
  for (const review of parsePendingRenameReviews(incomingValue)) {
    const key = renameReviewKey(review);
    const previous = byKey.get(key);
    if (!previous || review.foundAt >= previous.foundAt) byKey.set(key, review);
  }
  return Array.from(byKey.values());
}

/** 读回待确认列表；结构不对的条目读不出来（不猜、不补默认值）。 */
export async function loadPendingRenames(): Promise<PendingRenameReview[]> {
  const stored = await getValue<unknown>(STORAGE_KEYS.ACTOR_RENAME_REVIEWS, []);
  return parsePendingRenameReviews(stored);
}

/** 整表写入。调用方负责给出完整列表（确认/取消后各删一条再写回）。 */
export async function savePendingRenames(reviews: readonly PendingRenameReview[]): Promise<void> {
  await setValue(STORAGE_KEYS.ACTOR_RENAME_REVIEWS, reviews.map(review => ({ ...review })));
}

/**
 * 并入新一批待确认项：同键只留确认时间更新的那一条，不同键各自保留。
 * 不去重条数上限——用户没提过要限制条数，也不允许悄悄淘汰。
 */
export async function addPendingRenames(
  incoming: readonly PendingRenameReview[],
): Promise<PendingRenameReview[]> {
  const existing = await loadPendingRenames();
  const byKey = new Map<string, PendingRenameReview>();
  for (const review of existing) byKey.set(renameReviewKey(review), review);
  for (const review of incoming) {
    const key = renameReviewKey(review);
    const previous = byKey.get(key);
    if (!previous || review.foundAt >= previous.foundAt) byKey.set(key, review);
  }
  const merged = Array.from(byKey.values());
  await savePendingRenames(merged);
  return merged;
}

/** 确认或取消后清掉一条。 */
export async function removePendingRenames(
  targets: readonly Pick<PendingRenameReview, 'actorId' | 'siteId' | 'staleName'>[],
): Promise<PendingRenameReview[]> {
  const drop = new Set(targets.map(renameReviewKey));
  const rest = (await loadPendingRenames()).filter(review => !drop.has(renameReviewKey(review)));
  await savePendingRenames(rest);
  return rest;
}
