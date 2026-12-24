import { describe, expect, it, vi } from 'vitest';

const logCenterMock = vi.hoisted(() => ({
  recordLogCenter: vi.fn(),
  describeLogError: vi.fn((error: unknown) => (error instanceof Error ? error.message : String(error))),
}));

vi.mock('../../platform/logging/logCenter', () => logCenterMock);

import { createSourceSubscriptionScheduler } from './scheduler';
import { changeSubscription, startScan, advanceScan } from './state';
import { actorKey, type ActorRef, type SourceSubscription } from '../../shared/protocols/sourceSubscription';
import type { SourceSchedulingState } from '../../shared/protocols/sourceSubscriptionScheduling';
const ref = (id = 'a'): ActorRef => ({ siteId: 'javbus', kind: 'actor', externalId: id });
function setup() {
  let now = 1000000;let state: SourceSchedulingState = { version: 1, revision: 0, entries: [] };
  const subscriptions = new Map<string, SourceSubscription>();const calls: Array<{ ref: ActorRef; maxPages: number; restart: boolean }> = [];
  let fail = false;let block: Promise<void> | undefined;let pages = 0;
  function add(id = 'a') { const actor = ref(id);const sub = changeSubscription(undefined, { ref: actor, name: `Actor ${id}`, url: `https://synthetic.test/star/${id}`, enabled: true, removed: false, expectedRevision: 0 }, now);subscriptions.set(actorKey(actor), sub);return sub; }
  const ports = {
    readState: async () => structuredClone(state),
    updateState: async (mutate: (current: SourceSchedulingState) => SourceSchedulingState) => { state = mutate(state);return structuredClone(state); },
    readSubscription: async (actor: ActorRef) => structuredClone(subscriptions.get(actorKey(actor))),
    scan: async (actor: ActorRef, expected: number, restart: boolean, options: { maxPages: number; canContinue(): boolean; onProgress(sub: SourceSubscription): Promise<void> }) => {
      calls.push({ ref: actor, maxPages: options.maxPages, restart });await block;
      if (!options.canContinue()) throw new Error('cancelled');if (fail) throw new Error('private provider exception');
      let sub = startScan(subscriptions.get(actorKey(actor))!, expected, 'run', restart, now);
      sub = advanceScan(sub, expected, 'run', sub.scan!.nextUrl!, ++pages % 2 ? `${sub.url}/2` : undefined, now);
      subscriptions.set(actorKey(actor), sub);await options.onProgress(sub);return { subscription: sub, notice: 'saved' };
    },
    stop: async (actor: ActorRef, expected: number) => { const sub = subscriptions.get(actorKey(actor))!;const next = changeSubscription(sub, { ref: actor, name: sub.name, url: sub.url, enabled: sub.enabled, removed: sub.removedAt !== undefined, expectedRevision: expected }, now);subscriptions.set(actorKey(actor), next);return next; },
    now: () => now,
  };
  const scheduler = createSourceSubscriptionScheduler(ports);
  return { scheduler, ports, add, calls, subscriptions, state: () => state, clock: (value: number) => { now = value; }, fail: (value: boolean) => { fail = value; }, block: (value: Promise<void> | undefined) => { block = value; } };
}
describe('source subscription device scheduling', () => {
  it('does nothing without explicit device authorization and advances one page per alarm', async () => {
    const x = setup();x.add();await x.scheduler.tick();expect(x.calls).toEqual([]);
    await x.scheduler.configure(ref(), 1, 60);await x.scheduler.tick();expect(x.calls[0].maxPages).toBe(1);
    expect(x.state().entries[0].nextCheckAt).toBe(1060000);expect(x.state().last?.outcome).toBe('partial');
    await x.scheduler.tick();expect(x.calls).toHaveLength(1);
    x.clock(1060000);await x.scheduler.tick();expect(x.calls).toHaveLength(2);expect(x.state().entries[0].nextCheckAt).toBe(4660000);
    expect(x.state().last?.outcome).toBe('complete');
  });
  it('backs off failures, preserves checkpoints and never records internal error text', async () => {
    const x = setup();x.add();await x.scheduler.configure(ref(), 1, 360);x.fail(true);
    await x.scheduler.tick();expect(x.state().last?.outcome).toBe('error');expect(x.state().entries[0].nextCheckAt).toBe(1300000);
    expect(JSON.stringify(x.state())).not.toContain('private provider');expect(x.subscriptions.get(actorKey(ref()))!.scan).toBeUndefined();
  });
  it('shares one running operation with manual checks and revocation fences late automatic results', async () => {
    const x = setup();x.add();let release!: () => void;x.block(new Promise(resolve => { release = resolve; }));
    await x.scheduler.configure(ref(), 1, 60);const running = x.scheduler.tick();await new Promise(resolve => setTimeout(resolve, 0));
    await expect(x.scheduler.run(ref(), 1, false)).rejects.toThrow('正在检查');
    await x.scheduler.configure(ref(), 1, 0);release();await running;
    expect(x.state().entries).toEqual([]);expect(x.subscriptions.get(actorKey(ref()))!.scan).toBeUndefined();expect(x.state().last?.outcome).toBe('stopped');
  });
  it('stopping keeps the authorization but defers the next automatic run by its interval', async () => {
    const x = setup();x.add();await x.scheduler.configure(ref(), 1, 60);await x.scheduler.stop(ref(), 1);
    expect(x.state().entries[0].nextCheckAt).toBe(4600000);await x.scheduler.tick();expect(x.calls).toHaveLength(0);
  });
  it('recovers an interrupted activity and resumes the preserved subscription checkpoint', async () => {
    const x = setup();x.add();await x.scheduler.configure(ref(), 1, 60);
    await x.ports.updateState(current => ({ ...current, active: { ref: ref(), name: 'Actor a', automatic: true, startedAt: 1, updatedAt: 2, pages: 1 } }));
    const resumed = createSourceSubscriptionScheduler(x.ports);await resumed.recover();
    expect(x.state().active).toBeUndefined();expect(x.state().last?.outcome).toBe('interrupted');
    await resumed.tick();expect(x.calls).toHaveLength(1);
  });
  it('chooses due actors fairly and drops revoked subscriptions without scanning', async () => {
    const x = setup();x.add();x.add('b');await x.scheduler.configure(ref(), 1, 60);await x.scheduler.configure(ref('b'), 1, 60);
    await x.scheduler.tick();await x.scheduler.tick();expect(x.calls.map(call => call.ref.externalId)).toEqual(['a', 'b']);
    const a = x.subscriptions.get(actorKey(ref()))!;x.subscriptions.set(a.key, { ...a, enabled: false });x.clock(99999999);
    await x.scheduler.tick();expect(x.state().entries.some(entry => entry.ref.externalId === 'a')).toBe(false);
  });
  it('does not reschedule a new authorization using an old run completion', async () => {
    const x = setup();x.add();let release!: () => void;x.block(new Promise(resolve => { release = resolve; }));
    await x.scheduler.configure(ref(), 1, 60);const running = x.scheduler.tick();await new Promise(resolve => setTimeout(resolve, 0));
    await x.scheduler.configure(ref(), 1, 720);const due = x.state().entries[0].nextCheckAt;
    release();await running;expect(x.state().entries[0].intervalMinutes).toBe(720);expect(x.state().entries[0].nextCheckAt).toBe(due);
  });
  it('does not let a manual completion reschedule authorization created while it was running', async () => {
    const x = setup();x.add();let release!: () => void;x.block(new Promise(resolve => { release = resolve; }));
    const run = x.scheduler.run(ref(), 1, false);await vi.waitFor(() => expect(x.calls).toHaveLength(1));
    await x.scheduler.configure(ref(), 1, 60);const due = x.state().entries[0].nextCheckAt;
    release();await run;expect(x.state().entries[0].nextCheckAt).toBe(due);
  });
  it('revokes automatic execution at an already persisted partial page limit without requesting a page', async () => {
    const x = setup();const sub = x.add();
    sub.scan = { runId: 'old', nextUrl: `${sub.url}/1001`, visited: Array.from({ length: 1000 }, (_, i) => `${sub.url}/${i + 1}`), pages: 1000, status: 'partial' };
    await x.scheduler.configure(ref(), 1, 60);await x.scheduler.tick();
    expect(x.calls).toHaveLength(0);expect(x.state().entries).toEqual([]);
    expect(x.state().last?.message).toContain('上限');expect(x.state().last?.outcome).toBe('error');
  });
  it('retains newly configured authorization when stale subscription validation finishes late', async () => {
    const x = setup();x.add();await x.scheduler.configure(ref(), 1, 60);
    const original = x.ports.readSubscription;
    let release!: (value: SourceSubscription | undefined) => void;
    const spy = vi.spyOn(x.ports, 'readSubscription').mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const tick = x.scheduler.tick();await vi.waitFor(() => expect(spy).toHaveBeenCalled());
    await x.scheduler.configure(ref(), 1, 360);release(undefined);await tick;
    expect(x.state().entries[0].intervalMinutes).toBe(360);expect(x.calls).toHaveLength(0);
    spy.mockImplementation(original);
  });

  it('backs off when the saved subscription cannot be read before opening a page', async () => {
    const x = setup();x.add();await x.scheduler.configure(ref(), 1, 60);
    vi.spyOn(x.ports, 'readSubscription').mockRejectedValueOnce(new Error('private storage detail'));
    await x.scheduler.tick();expect(x.calls).toEqual([]);expect(x.state().entries[0].nextCheckAt).toBe(1300000);
    expect(x.state().last?.outcome).toBe('error');expect(x.state().last?.message).not.toContain('private');
  });

  it('keeps the interval when the thousandth page completes the scan', async () => {
    const x = setup();const sub = x.add();await x.scheduler.configure(ref(), 1, 60);
    vi.spyOn(x.ports, 'scan').mockImplementationOnce(async (_ref, _revision, _restart, options) => {
      const result: SourceSubscription = { ...sub, scan: { runId: 'complete', visited: Array.from({ length: 1000 }, (_, i) => `${sub.url}/${i + 1}`), pages: 1000, status: 'complete' } };
      await options.onProgress(result);return { subscription: result, notice: '本次检查完成' };
    });
    await x.scheduler.tick();expect(x.state().entries[0].nextCheckAt).toBe(4600000);
    expect(x.state().last).toMatchObject({ outcome: 'complete', pages: 1000 });
  });

  it('writes scan results and failures to the log center', async () => {
    logCenterMock.recordLogCenter.mockClear();
    const x = setup();
    x.add();
    await x.scheduler.configure(ref(), 1, 60);
    await x.scheduler.tick();
    expect(logCenterMock.recordLogCenter).toHaveBeenCalledWith(
      'INFO',
      '[BG] 来源订阅检查完成',
      expect.objectContaining({ automatic: true }),
    );

    logCenterMock.recordLogCenter.mockClear();
    x.clock(1060000);
    x.fail(true);
    await x.scheduler.tick();
    expect(logCenterMock.recordLogCenter).toHaveBeenCalledWith(
      'WARN',
      '[BG] 来源订阅检查失败',
      expect.objectContaining({ automatic: true, error: 'private provider exception' }),
    );
  });

});
