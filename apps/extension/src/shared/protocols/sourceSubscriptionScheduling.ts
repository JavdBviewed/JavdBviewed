/** 本机自动检查授权及运行信息；不进入来源备份或Cloud同步。 */
import { actorKey, validateActorRef, sourceSubscriptionObject, subscriptionInteger, subscriptionText, SOURCE_CHECK_INTERVALS, type SourceCheckInterval, type ActorRef } from './sourceSubscription';
export const SOURCE_SCHEDULING_KEY = 'source_subscription_scheduling_v1';
export { SOURCE_CHECK_INTERVALS, type SourceCheckInterval } from './sourceSubscription';
export interface SourceScheduleEntry {
  ref: ActorRef;
  intervalMinutes: number;
  revision: number;
  subscriptionRevision: number;
  nextCheckAt: number;
}
export interface SourceScanActivity {
  ref: ActorRef;
  name: string;
  automatic: boolean;
  startedAt: number;
  updatedAt: number;
  pages: number;
}
export interface SourceScanResult extends SourceScanActivity {
  outcome: 'complete' | 'partial' | 'error' | 'stopped' | 'interrupted';
  message: string;
}
export interface SourceSchedulingState {
  version: 1;
  revision: number;
  entries: SourceScheduleEntry[];
  active?: SourceScanActivity;
  last?: SourceScanResult;
}
export function parseSourceSchedulingState(value: unknown): SourceSchedulingState {
  if (value === undefined) return { version: 1, revision: 0, entries: [] };
  const row = sourceSubscriptionObject(value, ['version', 'revision', 'entries'], ['active', 'last']);
  if (row.version !== 1 || !Array.isArray(row.entries)) throw new Error('检查设置无效');
  subscriptionInteger(row.revision);
  const keys = new Set<string>();
  for (const raw of row.entries) {
    const entry = sourceSubscriptionObject(raw, ['ref', 'intervalMinutes', 'revision', 'subscriptionRevision', 'nextCheckAt']);
    validateActorRef(entry.ref);
    if (!SOURCE_CHECK_INTERVALS.includes(entry.intervalMinutes as SourceCheckInterval) || entry.intervalMinutes === 0) throw new Error('检查周期无效');
    subscriptionInteger(entry.revision, 1);subscriptionInteger(entry.subscriptionRevision, 1);subscriptionInteger(entry.nextCheckAt);
    if (Number(entry.revision) > Number(row.revision) || keys.has(actorKey(entry.ref))) throw new Error('检查设置版本无效');
    keys.add(actorKey(entry.ref));
  }
  for (const kind of ['active', 'last']) if (row[kind] !== undefined) {
    const activity = sourceSubscriptionObject(row[kind], ['ref', 'name', 'automatic', 'startedAt', 'updatedAt', 'pages', ...(kind === 'last' ? ['outcome', 'message'] : [])]);
    validateActorRef(activity.ref);
    subscriptionText(activity.name, 512);
    if (typeof activity.automatic !== 'boolean' || Number(activity.pages) > 1000) throw new Error('检查状态无效');
    for (const key of ['startedAt', 'updatedAt', 'pages']) subscriptionInteger(activity[key]);
    if (kind === 'last') subscriptionText(activity.message, 512);
    if (kind === 'last' && (!['complete', 'partial', 'error', 'stopped', 'interrupted'].includes(String(activity.outcome)) || typeof activity.message !== 'string' || activity.message.length > 512)) throw new Error('检查结果无效');
  }
  return structuredClone(value) as SourceSchedulingState;
}
