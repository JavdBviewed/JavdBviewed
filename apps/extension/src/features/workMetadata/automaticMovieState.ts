/** 独立来源的逐维选择；缺省不是取消，读取不搬写状态。 */
import { siteMovieKey, validateSiteMovieListIds, type SiteMovieRecord, type SiteMovieRef, type SiteMovieSingleRequest } from '../../shared/protocols/siteMovie';
import { compareSourceKeys } from './sourceProjection';
import type { VideoStatus } from '../../types';
export type LocalMovieChoiceRequest = Extract<SiteMovieSingleRequest, { type: 'SITE_MOVIE:SET_STATUS' | 'SITE_MOVIE:SET_FAVORITE' | 'SITE_MOVIE:SET_LIST' }>;
export function initialLocalMovie(ref: SiteMovieRef): SiteMovieRecord {
  return { key: siteMovieKey(ref), ref, schemaVersion: 1, status: 'untracked', updatedAt: 0, bindingRevision: 0 };
}
function listChoices(row: SiteMovieRecord): Record<string, boolean> {
  return Object.fromEntries([...new Map([...(row.listIds ?? []).map(id => [id, true] as const), ...Object.entries(row.listChoices ?? {})]).entries()]);
}
function choice<T>(values: Array<T | undefined>, fallback: T) {
  const selected = [...new Set(values.filter((v): v is T => v !== undefined))];
  return { value: selected.length > 1 ? null : selected[0] ?? fallback, conflict: selected.length > 1 };
}
export function projectAutomaticMovieState(rows: SiteMovieRecord[]) {
  const status = choice<VideoStatus>(rows.map(row => row.statusChoice ?? (row.status !== 'untracked' ? row.status : undefined)), 'untracked');
  const favorite = choice<boolean>(rows.map(row => row.isFavorite), false);
  const choices = rows.map(listChoices); const ids = [...new Set(choices.flatMap(row => Object.keys(row)))].sort(compareSourceKeys);
  const listIds: string[] = []; const conflicts: string[] = [];
  for (const id of ids) {
    const current = choice(choices.map(row => Object.hasOwn(row, id) ? row[id] : undefined), false);
    if (current.conflict) conflicts.push(id); else if (current.value) listIds.push(id);
  }
  return { status: status.value, isFavorite: favorite.value, listIds, conflicts: { status: status.conflict, favorite: favorite.conflict, lists: conflicts } };
}
export function changeLocalMovieChoice(previous: SiteMovieRecord, request: LocalMovieChoiceRequest, now: number): SiteMovieRecord {
  const revision = previous.stateRevision ?? 0;
  if (!Number.isSafeInteger(revision) || revision < 0 || revision >= Number.MAX_SAFE_INTEGER) throw new Error('影片状态版本超出范围');
  const next = { ...previous, updatedAt: now, stateRevision: revision + 1 };
  if (request.type === 'SITE_MOVIE:SET_STATUS') { next.status = request.status; next.statusChoice = request.status; }
  else if (request.type === 'SITE_MOVIE:SET_FAVORITE') {
    next.isFavorite = request.isFavorite;
    if (request.isFavorite && previous.isFavorite !== true) next.favoritedAt = now;
  } else {
    const choices = new Map(Object.entries(listChoices(previous))); choices.set(request.listId, request.included);
    validateSiteMovieListIds([...choices.keys()]);
    next.listChoices = Object.fromEntries([...choices].sort(([a], [b]) => compareSourceKeys(a, b)));
    next.listIds = [...choices].filter(([, value]) => value).map(([id]) => id).sort(compareSourceKeys);
  }
  if (request.title && siteMovieKey(request.ref) === previous.key) next.title = request.title;
  // 类别随写请求捎带入库（与 title 同口径）：空数组=显式清空，缺省=保留旧值（老页面不发该字段时不洗数据）。
  if (request.categories && siteMovieKey(request.ref) === previous.key) next.categories = request.categories;
  return next;
}
/** 只用作本机快照比较；hash在事务外完成，事务内比较该规范正文。 */
export function canonicalSourceStateSnapshot(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonicalSourceStateSnapshot).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.entries(value).sort(([a], [b]) => compareSourceKeys(a, b)).map(([key, item]) => JSON.stringify(key) + ':' + canonicalSourceStateSnapshot(item)).join(',') + '}';
  if (value === undefined) throw new Error('作品来源快照无效');
  return JSON.stringify(value);
}
export async function sourceStateToken(snapshot: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalSourceStateSnapshot(snapshot));
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(value => value.toString(16).padStart(2, '0')).join('');
}
