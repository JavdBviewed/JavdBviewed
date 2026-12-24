/** 普通页面的本机周期检查；自动与手动共用一个执行入口。 */
import { actorKey, SourceSubscriptionError, type ActorRef, type SourceSubscription } from '../../shared/protocols/sourceSubscription';
import { SOURCE_CHECK_INTERVALS, type SourceCheckInterval, type SourceScheduleEntry, type SourceSchedulingState, type SourceScanActivity, type SourceScanResult } from '../../shared/protocols/sourceSubscriptionScheduling';
import type { SourceScanOptions } from './service';
import { describeLogError, recordLogCenter } from '../../platform/logging/logCenter';
interface SchedulerPorts {
  readState(): Promise<SourceSchedulingState>;
  updateState(mutate: (current: SourceSchedulingState) => SourceSchedulingState): Promise<SourceSchedulingState>;
  readSubscription(ref: ActorRef): Promise<SourceSubscription | undefined>;
  scan(ref: ActorRef, expected: number, restart: boolean, options: SourceScanOptions): Promise<{ subscription: SourceSubscription; notice: string }>;
  stop(ref: ActorRef, expected: number): Promise<SourceSubscription>;
  now(): number;
}
const minute = 60000;
export function createSourceSubscriptionScheduler(ports: SchedulerPorts) {
  let recovery: Promise<void> | undefined;
  let running: { ref: ActorRef; automatic: boolean; cancelled: boolean } | undefined;
  function recover(): Promise<void> {
    if (!recovery) recovery = (async () => {
      const state = await ports.readState();
      if (state.active) await ports.updateState(current => {
        const { active, ...rest } = current;
        return active ? { ...rest, last: { ...active, updatedAt: ports.now(), outcome: 'interrupted', message: '上次检查已中断，已保存进度；可以继续。' } } : rest;
      });
    })().catch(error => { recovery = undefined;throw error; });
    return recovery;
  }
  async function configure(ref: ActorRef, expectedRevision: number, interval: number): Promise<SourceSchedulingState> {
    if (!SOURCE_CHECK_INTERVALS.includes(interval as SourceCheckInterval)) throw new SourceSubscriptionError('请选择有效的检查周期');
    await recover();
    const sub = await ports.readSubscription(ref);
    if (!sub || sub.revision !== expectedRevision) throw new SourceSubscriptionError('订阅已变化，请刷新后重试');
    if (interval && (!sub.enabled || sub.removedAt !== undefined)) throw new SourceSubscriptionError('请先恢复订阅');
    const key = actorKey(ref);
    if (!interval && running?.automatic && actorKey(running.ref) === key) running.cancelled = true;
    const updated = await ports.updateState(current => {
      if (!Number.isSafeInteger(current.revision + 1)) throw new SourceSubscriptionError('检查设置版本超出范围');
      const revision = current.revision + 1;
      return { ...current, revision, entries: [...current.entries.filter(entry => actorKey(entry.ref) !== key), ...(interval ? [{ ref, intervalMinutes: interval, revision, subscriptionRevision: expectedRevision, nextCheckAt: ports.now() }] : [])] };
    });
    if (!interval && running?.automatic && actorKey(running.ref) === key) {
      running.cancelled = true;
      await ports.stop(ref, expectedRevision);
    }
    return updated;
  }
  async function revoke(ref: ActorRef): Promise<void> {
    if (running && actorKey(running.ref) === actorKey(ref)) running.cancelled = true;
    await ports.updateState(current => ({ ...current, entries: current.entries.filter(entry => actorKey(entry.ref) !== actorKey(ref)) }));
  }
  async function stop(ref: ActorRef, expectedRevision: number) {
    const sub = await ports.stop(ref, expectedRevision);
    if (running && actorKey(running.ref) === actorKey(ref)) running.cancelled = true;
    await ports.updateState(current => ({ ...current, entries: current.entries.map(entry => actorKey(entry.ref) === actorKey(ref) ? { ...entry, subscriptionRevision: sub.revision, nextCheckAt: ports.now() + entry.intervalMinutes * minute } : entry) }));
    return sub;
  }
  async function run(ref: ActorRef, expectedRevision: number, restart: boolean, automatic = false, scheduled?: SourceScheduleEntry) {
    if (running) throw new SourceSubscriptionError('已有订阅正在检查，请等待完成或停止后再试');
    const token = { ref, automatic, cancelled: false };running = token;
    let activity: SourceScanActivity | undefined;
    let authorization: SourceScheduleEntry | undefined;
    let limit = false;
    try {
      await recover();
      authorization = (await ports.readState()).entries.find(entry => actorKey(entry.ref) === actorKey(ref));
      if (automatic) {
        if (!scheduled || authorization?.revision !== scheduled.revision || token.cancelled) throw new SourceSubscriptionError('自动检查设置已变化');
      }
      const sub = await ports.readSubscription(ref);
      if (!sub || sub.revision !== expectedRevision || !sub.enabled || sub.removedAt !== undefined) throw new SourceSubscriptionError('订阅已变化或暂停，请刷新后重试');
      const initialActivity: SourceScanActivity = { ref, name: sub.name, automatic, startedAt: ports.now(), updatedAt: ports.now(), pages: restart ? 0 : sub.scan?.status === 'partial' ? sub.scan.pages : 0 };
      activity = initialActivity;
      await ports.updateState(current => ({ ...current, active: activity }));
      limit = !restart && sub.scan?.status === 'partial' && sub.scan.pages >= 1000;
      if (limit) throw new SourceSubscriptionError('已达到检查页数上限，请从第一页重新检查。');
      const result = await ports.scan(ref, expectedRevision, restart, {
        maxPages: automatic ? 1 : 10,
        canContinue: () => !token.cancelled,
        onProgress: async current => {
          activity = { ...initialActivity, pages: current.scan?.pages ?? 0, updatedAt: ports.now() };
          await ports.updateState(state => ({ ...state, active: activity }));
        },
      });
      if (token.cancelled) throw new SourceSubscriptionError('已停止检查，当前进度保留');
      const outcome = result.subscription.scan?.status === 'complete' ? 'complete' : 'partial';
      limit = outcome === 'partial' && result.subscription.scan?.pages === 1000;
      await finish({ ...activity, outcome, message: limit ? '已达到检查页数上限，自动检查已关闭。可从第一页重新检查。' : result.notice }, authorization, limit);
      recordLogCenter('INFO', '[BG] 来源订阅检查完成', {
        automatic,
        outcome,
        pages: result.subscription.scan?.pages ?? 0,
      });
      return result;
    } catch (error) {
      if (activity) await finish({ ...activity, updatedAt: ports.now(), outcome: token.cancelled ? 'stopped' : 'error', message: token.cancelled ? '已停止检查，当前进度保留。' : error instanceof SourceSubscriptionError ? error.message : '检查未完成，已保存的进度保留。可以稍后重试。' }, authorization, limit);
      if (token.cancelled) {
        recordLogCenter('INFO', '[BG] 来源订阅检查已停止', { automatic });
      } else {
        recordLogCenter('WARN', '[BG] 来源订阅检查失败', { automatic, error: describeLogError(error) });
      }
      throw error;
    } finally { if (running === token) running = undefined; }
  }
  async function finish(last: SourceScanResult, scheduled?: SourceScheduleEntry, limit = false) {
    await ports.updateState(current => {
      const { active: _active, ...rest } = current;
      return { ...rest, last, entries: current.entries.flatMap(entry => {
        if (actorKey(entry.ref) !== actorKey(last.ref)) return [entry];
        if (!scheduled || entry.revision !== scheduled.revision || last.outcome === 'stopped') return [entry];
        // 达到累计上限时撤销自动执行，保留可由用户从头检查的进度。
        if (limit) return [];
        const delay = last.outcome === 'complete' ? entry.intervalMinutes : last.outcome === 'error' ? 5 : 1;
        return [{ ...entry, nextCheckAt: ports.now() + delay * minute }];
      }) };
    });
  }
  async function tick(): Promise<void> {
    await recover();if (running) return;
    const state = await ports.readState();
    const due = state.entries.filter(entry => entry.nextCheckAt <= ports.now()).sort((a, b) => a.nextCheckAt - b.nextCheckAt || actorKey(a.ref).localeCompare(actorKey(b.ref)))[0];
    if (!due) return;
    let sub: SourceSubscription | undefined;
    try { sub = await ports.readSubscription(due.ref); }
    catch (error) {
      recordLogCenter('WARN', '[BG] 读取来源订阅失败', { error: describeLogError(error) });
      await ports.updateState(current => {
        // 不让到期预检的旧结果覆盖其间开始的手动检查或新配置。
        if (running || !current.entries.some(entry => actorKey(entry.ref) === actorKey(due.ref) && entry.revision === due.revision)) return current;
        const now = ports.now();
        return { ...current, last: { ref: due.ref, name: due.ref.externalId, automatic: true, startedAt: now, updatedAt: now, pages: 0, outcome: 'error', message: '暂时无法读取订阅，5分钟后重试。' }, entries: current.entries.map(entry => actorKey(entry.ref) === actorKey(due.ref) ? { ...entry, nextCheckAt: now + 5 * minute } : entry) };
      });
      return;
    }
    if (!sub || sub.revision !== due.subscriptionRevision || !sub.enabled || sub.removedAt !== undefined) {
      await ports.updateState(current => ({ ...current, entries: current.entries.filter(entry => actorKey(entry.ref) !== actorKey(due.ref) || entry.revision !== due.revision) }));
      return;
    }
    try { await run(due.ref, sub.revision, false, true, due); }
    catch { /* 明确失败已保留在last，下一次按退避执行。 */ }
  }
  async function runtime(): Promise<SourceSchedulingState> { await recover();return ports.readState(); }
  return { configure, revoke, stop, run, tick, recover, runtime };
}
