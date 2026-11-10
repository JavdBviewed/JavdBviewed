/** 纯业务状态变化，由存储在同一事务中调用。 */
import { SourceSubscriptionError, actorKey, type SourceSubscription, type SourceSubscriptionInput, type SourceDiscoveredWork } from '../../shared/protocols/sourceSubscription';
import { siteMovieKey } from '../../shared/protocols/siteMovie';
import { SOURCE_FIELD_NAMES, type SourceMovieInput } from '../../shared/protocols/sourceMovie';

function nextRevision(value: number): number {
  if (!Number.isSafeInteger(value + 1)) throw new SourceSubscriptionError('版本超出范围');
  return value + 1;
}
function check(previous: SourceSubscription, expected: number): void {
  if (previous.revision !== expected) throw new SourceSubscriptionError('订阅已变化，请刷新后重试');
}
export function changeSubscription(previous: SourceSubscription | undefined, input: SourceSubscriptionInput, now: number): SourceSubscription {
  if ((previous?.revision ?? 0) !== input.expectedRevision || previous && previous.key !== actorKey(input.ref)) {
    throw new SourceSubscriptionError('订阅已变化，请刷新后重试');
  }
  return {
    key: actorKey(input.ref), schemaVersion: 1, ref: input.ref, name: input.name, url: input.url,
    revision: nextRevision(previous?.revision ?? 0), enabled: input.enabled && !input.removed,
    createdAt: previous?.createdAt ?? now, updatedAt: now,
    ...(input.removed ? { removedAt: now } : {}),
    ...(previous?.lastCheckedAt !== undefined ? { lastCheckedAt: previous.lastCheckedAt } : {}),
    ...(previous?.scan && previous.url === input.url ? { scan: structuredClone(previous.scan) } : {}),
  };
}
export function startScan(previous: SourceSubscription, expected: number, runId: string, restart: boolean, now: number): SourceSubscription {
  check(previous, expected);
  if (!previous.enabled || previous.removedAt !== undefined) throw new SourceSubscriptionError('请先恢复订阅');
  const resume = !restart && previous.scan?.status === 'partial';
  return {
    ...previous, updatedAt: now,
    scan: resume ? { ...structuredClone(previous.scan!), runId } : { runId, nextUrl: previous.url, visited: [], pages: 0, status: 'partial' },
  };
}
export function advanceScan(previous: SourceSubscription, expected: number, runId: string, pageUrl: string, nextUrl: string | undefined, now: number): SourceSubscription {
  check(previous, expected);
  const scan = previous.scan;
  if (!previous.enabled || previous.removedAt !== undefined || scan?.runId !== runId || scan.status !== 'partial' || scan.nextUrl !== pageUrl) {
    throw new SourceSubscriptionError('检查已停止或过期，请重新开始');
  }
  if (scan.pages >= 1000) throw new SourceSubscriptionError('本次检查已达到分页上限，请重新检查');
  if (scan.visited.includes(pageUrl) || nextUrl && (nextUrl === pageUrl || scan.visited.includes(nextUrl))) {
    throw new SourceSubscriptionError('站点分页出现循环，请重新检查');
  }
  return {
    ...previous, updatedAt: now, ...(!nextUrl ? { lastCheckedAt: now } : {}),
    scan: { runId, ...(nextUrl ? { nextUrl } : {}), visited: [...scan.visited, pageUrl], pages: scan.pages + 1, status: nextUrl ? 'partial' : 'complete' },
  };
}
export function mergeDiscovery(previous: SourceDiscoveredWork | undefined, subscription: SourceSubscription, movie: SourceMovieInput, now: number): SourceDiscoveredWork {
  const key = siteMovieKey(movie.ref);
  if (movie.ref.siteId !== subscription.ref.siteId || previous && previous.key !== key) throw new SourceSubscriptionError('发现来源身份不匹配');
  const edge = { subscriptionKey: subscription.key, ref: subscription.ref, name: subscription.name, discoveredAt: now };
  const sources = previous ? structuredClone(previous.sources) : [];
  if (!sources.some(source => source.subscriptionKey === edge.subscriptionKey)) sources.push(edge);
  if (sources.length > 1000) throw new SourceSubscriptionError('该影片的订阅来源过多');
  // 发现卡片保持首次显示语言，不把另一语言的旧字段改标成新语言。完整资料仍按各自locale保存。
  const display = previous && previous.movie.localeHint !== movie.localeHint ? structuredClone(previous.movie) : structuredClone(movie);
  if (previous?.movie.localeHint === movie.localeHint) {
    display.fields = structuredClone(previous.movie.fields);
    for (const name of SOURCE_FIELD_NAMES) {
      const field = movie.fields[name];
      if (field && !(display.fields[name]?.coverage === 'complete' && field.coverage === 'partial')) display.fields[name] = structuredClone(field);
    }
  }
  return {
    key, schemaVersion: 1, movie: display, sources,
    discoveredAt: previous?.discoveredAt ?? now, updatedAt: now,
    isRead: previous?.isRead ?? false, isHidden: previous?.isHidden ?? false, stateRevision: previous?.stateRevision ?? 0,
    ...(previous?.stateChoices ? { stateChoices: { ...previous.stateChoices } } : {}),
  };
}
/** 旧格式无法还原逐维操作史；有过操作的旧false须保留为反对票。 */
export function readDiscoveryChoices(work: SourceDiscoveredWork): NonNullable<SourceDiscoveredWork['stateChoices']> {
  if (work.stateChoices) return { ...work.stateChoices };
  return {
    ...(work.stateRevision > 0 || work.isRead ? { isRead: work.isRead } : {}),
    ...(work.stateRevision > 0 || work.isHidden ? { isHidden: work.isHidden } : {}),
  };
}
export function changeDiscoveryState(previous: SourceDiscoveredWork, field: 'isRead' | 'isHidden', value: boolean, expected: number, now: number): SourceDiscoveredWork {
  if (previous.stateRevision !== expected) throw new SourceSubscriptionError('影片状态已变化，请刷新后重试');
  return { ...previous, [field]: value, stateChoices: { ...readDiscoveryChoices(previous), [field]: value }, stateRevision: nextRevision(previous.stateRevision), updatedAt: now };
}
