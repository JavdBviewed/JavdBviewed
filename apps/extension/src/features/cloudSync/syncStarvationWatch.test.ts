import { describe, expect, it, vi } from 'vitest';
import {
  STARVATION_ROUNDS_THRESHOLD,
  cursorsAdvanced,
  isStarving,
  noteSyncRound,
  observeSyncRound,
  resetStarvationWatch,
  loadStarvationSnapshot,
} from './syncStarvationWatch';

const store = new Map<string, unknown>();
vi.stubGlobal('chrome', {
  storage: {
    local: {
      get: (keys: string[], cb: (r: Record<string, unknown>) => void) => {
        const out: Record<string, unknown> = {};
        for (const k of keys) if (store.has(k)) out[k] = store.get(k);
        cb(out);
      },
      set: (obj: Record<string, unknown>, cb: () => void) => {
        for (const [k, v] of Object.entries(obj)) store.set(k, JSON.parse(JSON.stringify(v)));
        cb();
      },
      remove: (keys: string[], cb: () => void) => {
        for (const k of keys) store.delete(k);
        cb();
      },
    },
  },
});

describe('cursorsAdvanced', () => {
  it('值变化或新增类型都算推进', () => {
    expect(cursorsAdvanced({ video: "5" }, { video: "6" })).toBe(true);
    expect(cursorsAdvanced({}, { video: "0" })).toBe(true);
    expect(cursorsAdvanced({ video: "5" }, { video: "5" })).toBe(false);
  });
});

describe('observeSyncRound', () => {
  const base = { cursors: { video: "100" }, pendingCount: 0, now: 1000 };
  it('有下载即清零计数', () => {
    const prev = { cursors: { video: "100" }, stalledRounds: 5, markedAt: 0, rounds: 5 };
    const next = observeSyncRound(prev, { ...base, downloaded: 3 });
    expect(next.stalledRounds).toBe(0);
  });
  it('上行积压不算停摆', () => {
    const prev = { cursors: { video: "100" }, stalledRounds: 5, markedAt: 0, rounds: 5 };
    const next = observeSyncRound(prev, { ...base, downloaded: 0, pendingCount: 2 });
    expect(next.stalledRounds).toBe(0);
  });
  it('零下载且游标不动累计到阈值才报警', () => {
    let snap = { cursors: { video: "100" }, stalledRounds: 0, markedAt: 0, rounds: 0 };
    for (let i = 0; i < STARVATION_ROUNDS_THRESHOLD - 1; i += 1) {
      snap = observeSyncRound(snap, { ...base, downloaded: 0 });
      expect(isStarving(snap)).toBe(false);
    }
    snap = observeSyncRound(snap, { ...base, downloaded: 0, now: 2222 });
    expect(isStarving(snap)).toBe(true);
    expect(snap.markedAt).toBe(2222);
  });
});

describe('noteSyncRound 持久化', () => {
  it('越线后返回快照，复位后重新计数', async () => {
    await resetStarvationWatch();
    const obs = { cursors: { video: "7" }, downloaded: 0, pendingCount: 0, now: 5000 };
    let tripped: unknown = null;
    // 首轮游标从空到有值算一次推进（看护只在"完全不动"时计数），故多跑一轮
    for (let i = 0; i < STARVATION_ROUNDS_THRESHOLD + 1; i += 1) {
      tripped = await noteSyncRound(obs);
    }
    expect(tripped).not.toBeNull();
    expect((await loadStarvationSnapshot()).stalledRounds).toBe(STARVATION_ROUNDS_THRESHOLD);
    await resetStarvationWatch();
    expect((await loadStarvationSnapshot()).stalledRounds).toBe(0);
    expect(isStarving(await loadStarvationSnapshot())).toBe(false);
  });
  it('脏数据快照按空处理', async () => {
    store.set('cloud_sync_starvation_watch_v1', { cursors: 'oops', stalledRounds: -3, markedAt: 'x' });
    store.set('junk2', 1);
    const snap = await loadStarvationSnapshot();
    expect(snap).toEqual({ cursors: {}, stalledRounds: 0, markedAt: 0, rounds: 0 });
  });
});
