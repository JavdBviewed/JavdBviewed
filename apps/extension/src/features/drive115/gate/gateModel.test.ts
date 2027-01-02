import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DRIVE115_GATE_BUCKET_CONFIGS,
  DRIVE115_GATE_AUTH_REFRESH_UNLIMITED_BUDGET,
  DRIVE115_GATE_COOLDOWN_BASE_MS,
  DRIVE115_GATE_PROBE_LEASE_TTL_MS,
  classifyDrive115Response,
  createEmptyGateState,
  finishDrive115Gate,
  isCloudSyncableDrive115AccountKey,
  isValidDrive115AccountKey,
  mergeDrive115GateState,
  parseDrive115AccountKey,
  projectDrive115GateStatus,
  resolveDrive115AccountKey,
  resolveDrive115AccountKeyFromSettings,
  resolveDrive115AppId,
  resolveDrive115GateConfig,
  resolveDrive115GateReportOutcome,
  resolveDrive115Uid,
  reserveDrive115Gate,
  sanitizeDrive115GateMergeSnapshot,
  utcDayKey,
  type Drive115GateConfigInput,
  type Drive115GateReserveResult,
  type Drive115GateState,
} from './gateModel';

const MIN = 60_000;
const HOUR = 60 * MIN;
const BASE_NOW = Date.UTC(2027, 0, 1, 10, 0, 0); // 2027-01-01T10:00:00Z（北京时间 18:00）
const ACCOUNT = '100197303:12345';

function empty(): Drive115GateState {
  return createEmptyGateState(ACCOUNT);
}

function reserve(state: Drive115GateState, bucket: string, now: number, config?: Drive115GateConfigInput): Drive115GateReserveResult {
  return reserveDrive115Gate(state, { accountKey: state.accountKey, bucket }, now, config);
}

function mustLease(result: { leaseId?: string }): string {
  if (!result.leaseId) throw new Error('测试预期应发放 leaseId');
  return result.leaseId;
}

function report770004(state: Drive115GateState, bucket: string, leaseId: string, now: number): Drive115GateState {
  const result = finishDrive115Gate(state, { accountKey: state.accountKey, bucket, leaseId, ok: false, code: 770004 }, now);
  expect(result.accepted).toBe(true);
  return result.state;
}

/** 构造「首次 770004 后冷却已到期」的状态，并返回冷却到期时刻 */
function cooledState(now = BASE_NOW, bucket = 'file-ops'): { state: Drive115GateState; expiry: number } {
  const first = reserve(empty(), bucket, now);
  const state = report770004(first.state, bucket, mustLease(first), now + 1000);
  return { state, expiry: state.cooldownUntil };
}

describe('A 组共享状态机（TS）', () => {
  it('A-01 无冷却、桶可用：reserve 通过，dayUsed+1，nextAllowedAt = now + minIntervalMs', () => {
    const result = reserve(empty(), 'media-scan', BASE_NOW);
    expect(result.allowed).toBe(true);
    expect(result.reason).toBe('allowed');
    expect(result.probe).toBe(false);
    expect(result.leaseId).toBeTruthy();
    const bucket = result.state.buckets['media-scan'];
    expect(bucket.dayUsed).toBe(1);
    expect(bucket.day).toBe('2027-01-01');
    expect(bucket.minIntervalMs).toBe(5000);
    expect(bucket.dayBudget).toBe(2000);
    expect(bucket.nextAllowedAt).toBe(BASE_NOW + 5000);
    expect(result.nextAllowedAt).toBe(BASE_NOW + 5000);
  });

  it('A-02 请求间隔未到：拒绝 request-spacing，retryAt = nextAllowedAt，dayUsed 不增加', () => {
    const first = reserve(empty(), 'file-ops', BASE_NOW);
    const second = reserve(first.state, 'file-ops', BASE_NOW + 499);
    expect(second.allowed).toBe(false);
    expect(second.reason).toBe('request-spacing');
    expect(second.retryAt).toBe(BASE_NOW + 500);
    expect(second.state).toBe(first.state);
    expect(second.state.buckets['file-ops'].dayUsed).toBe(1);
    const third = reserve(first.state, 'file-ops', BASE_NOW + 500);
    expect(third.allowed).toBe(true);
    expect(third.state.buckets['file-ops'].dayUsed).toBe(2);
  });

  it('A-03 日预算用尽：拒绝 daily-budget，retryAt 为次日 UTC 00:00', () => {
    const config: Drive115GateConfigInput = { buckets: { 'file-ops': { minIntervalMs: 500, dayBudget: 1 } } };
    const first = reserve(empty(), 'file-ops', BASE_NOW, config);
    const denied = reserve(first.state, 'file-ops', BASE_NOW + 1000, config);
    expect(denied.allowed).toBe(false);
    expect(denied.reason).toBe('daily-budget');
    expect(denied.retryAt).toBe(Date.UTC(2027, 0, 2, 0, 0, 0));
    expect(denied.state.buckets['file-ops'].dayUsed).toBe(1);
  });

  it('A-04 UTC 跨日（北京时间 08:00 边界）：dayUsed 清零，新日期可继续', () => {
    const config: Drive115GateConfigInput = { buckets: { 'file-ops': { minIntervalMs: 250, dayBudget: 1 } } };
    const beforeMidnight = Date.UTC(2027, 0, 1, 23, 59, 59);
    const first = reserve(empty(), 'file-ops', beforeMidnight, config);
    const denied = reserve(first.state, 'file-ops', beforeMidnight + 500, config);
    expect(denied.allowed).toBe(false);
    expect(denied.reason).toBe('daily-budget');
    // UTC 00:00 == 北京时间 08:00
    const atMidnight = Date.UTC(2027, 0, 2, 0, 0, 0);
    const nextDay = reserve(denied.state, 'file-ops', atMidnight, config);
    expect(nextDay.allowed).toBe(true);
    expect(nextDay.state.buckets['file-ops'].day).toBe('2027-01-02');
    expect(nextDay.state.buckets['file-ops'].dayUsed).toBe(1);
  });

  it('A-05 cooldownUntil > now：任意桶拒绝 770004-cooldown，retryAt = cooldownUntil', () => {
    const { state } = cooledState();
    const denied = reserve(state, 'media-scan', BASE_NOW + 2000);
    expect(denied.allowed).toBe(false);
    expect(denied.reason).toBe('770004-cooldown');
    expect(denied.retryAt).toBe(state.cooldownUntil);
    expect(denied.state).toBe(state);
  });

  it('A-06 首次 770004：冷却 60 分钟、streak=1、原因 770004、所有桶共享', () => {
    const first = reserve(empty(), 'file-ops', BASE_NOW);
    const finished = finishDrive115Gate(
      first.state,
      { accountKey: ACCOUNT, bucket: 'file-ops', leaseId: mustLease(first), ok: false, code: 770004 },
      BASE_NOW + 1000,
    );
    expect(finished.accepted).toBe(true);
    expect(finished.applied).toBe(true);
    expect(finished.outcome.kind).toBe('account-limit');
    expect(finished.state.cooldownUntil).toBe(BASE_NOW + 1000 + DRIVE115_GATE_COOLDOWN_BASE_MS);
    expect(finished.state.cooldownStreak).toBe(1);
    expect(finished.state.cooldownReason).toBe('770004');
    expect(finished.state.buckets['file-ops'].retryAt).toBe(finished.state.cooldownUntil);
    const other = reserve(finished.state, 'media-scan', BASE_NOW + 2000);
    expect(other.reason).toBe('770004-cooldown');
  });

  it('A-07 连续 770004：60→120→240…分钟递增，达到 24h 上限后不再增大', () => {
    const expectedDurations = [HOUR, 2 * HOUR, 4 * HOUR, 8 * HOUR, 16 * HOUR, 24 * HOUR, 24 * HOUR];
    let state = empty();
    let now = BASE_NOW;
    for (let i = 0; i < expectedDurations.length; i += 1) {
      const res = reserve(state, 'file-ops', now);
      expect(res.allowed).toBe(true);
      expect(res.probe).toBe(i > 0);
      const updated = report770004(res.state, 'file-ops', mustLease(res), now + 1);
      expect(updated.cooldownStreak).toBe(i + 1);
      expect(updated.cooldownUntil).toBe(now + 1 + expectedDurations[i]);
      expect(updated.cooldownUntil - (now + 1)).toBeLessThanOrEqual(24 * HOUR);
      state = updated;
      now = state.cooldownUntil; // 到期时刻允许半开探测
    }
  });

  it('A-08 冷却到期半开探测：只允许一个 probe reserve，第二个与其它桶都被拒绝', () => {
    const { state, expiry } = cooledState();
    const probe = reserve(state, 'file-ops', expiry);
    expect(probe.allowed).toBe(true);
    expect(probe.probe).toBe(true);
    expect(probe.state.probeInFlightUntil).toBe(expiry + DRIVE115_GATE_PROBE_LEASE_TTL_MS);

    const second = reserve(probe.state, 'file-ops', expiry + 1);
    expect(second.allowed).toBe(false);
    expect(second.reason).toBe('probe-in-flight');
    expect(second.retryAt).toBe(expiry + DRIVE115_GATE_PROBE_LEASE_TTL_MS);

    const otherBucket = reserve(probe.state, 'media-scan', expiry + 1);
    expect(otherBucket.allowed).toBe(false);
    expect(otherBucket.reason).toBe('probe-in-flight');
  });

  it('A-09 探测成功：清 cooldownUntil/cooldownStreak/原因，桶恢复正常', () => {
    const { state, expiry } = cooledState();
    const probe = reserve(state, 'file-ops', expiry);
    const success = finishDrive115Gate(
      probe.state,
      { accountKey: ACCOUNT, bucket: 'file-ops', leaseId: mustLease(probe), ok: true },
      expiry + 10,
    );
    expect(success.applied).toBe(true);
    expect(success.state.cooldownUntil).toBe(0);
    expect(success.state.cooldownStreak).toBe(0);
    expect(success.state.cooldownReason).toBe('');
    expect(success.state.probeInFlightUntil).toBe(0);
    const next = reserve(success.state, 'file-ops', expiry + 510);
    expect(next.allowed).toBe(true);
    expect(next.probe).toBe(false);
  });

  it('A-10 探测再次 770004：延长冷却、streak 递增，不解除', () => {
    const { state, expiry } = cooledState();
    const probe = reserve(state, 'file-ops', expiry);
    const again = finishDrive115Gate(
      probe.state,
      { accountKey: ACCOUNT, bucket: 'file-ops', leaseId: mustLease(probe), ok: false, code: '770004' },
      expiry + 10,
    );
    expect(again.state.cooldownStreak).toBe(2);
    expect(again.state.cooldownUntil).toBe(expiry + 10 + 2 * HOUR);
    expect(again.state.cooldownReason).toBe('770004');
    expect(reserve(again.state, 'media-scan', expiry + 20).reason).toBe('770004-cooldown');
  });

  it('A-11 探测遇到网络/5xx：维持冷却，探测租约期间不放行批量请求', () => {
    const { state, expiry } = cooledState();
    const probe = reserve(state, 'file-ops', expiry);
    const failed = finishDrive115Gate(
      probe.state,
      { accountKey: ACCOUNT, bucket: 'file-ops', leaseId: mustLease(probe), ok: false, httpStatus: 503 },
      expiry + 1000,
    );
    expect(failed.applied).toBe(true);
    expect(failed.state.cooldownUntil).toBe(expiry);
    expect(failed.state.cooldownStreak).toBe(1);
    expect(failed.state.cooldownReason).toBe('770004');
    expect(failed.state.probeInFlightUntil).toBe(expiry + DRIVE115_GATE_PROBE_LEASE_TTL_MS);
    const duringTtl = reserve(failed.state, 'file-ops', expiry + 1500);
    expect(duringTtl.allowed).toBe(false);
    expect(duringTtl.reason).toBe('probe-in-flight');
    // TTL 到期后重新只允许一个探测
    const nextProbe = reserve(failed.state, 'file-ops', expiry + DRIVE115_GATE_PROBE_LEASE_TTL_MS);
    expect(nextProbe.allowed).toBe(true);
    expect(nextProbe.probe).toBe(true);
  });

  it('A-12 探测租约过期（未 report）：TTL 后重新允许一个探测，旧 lease 回报被拒', () => {
    const { state, expiry } = cooledState();
    const probe = reserve(state, 'file-ops', expiry);
    const late = finishDrive115Gate(
      probe.state,
      { accountKey: ACCOUNT, bucket: 'file-ops', leaseId: mustLease(probe), ok: true },
      expiry + DRIVE115_GATE_PROBE_LEASE_TTL_MS + 1,
    );
    expect(late.accepted).toBe(false);
    expect(late.reason).toBe('lease-expired');
    expect(late.state).toBe(probe.state);
    const fresh = reserve(probe.state, 'file-ops', expiry + DRIVE115_GATE_PROBE_LEASE_TTL_MS);
    expect(fresh.allowed).toBe(true);
    expect(fresh.probe).toBe(true);
  });

  it('A-13 同一 leaseId 重复 report：幂等，不重复累加失败/冷却', () => {
    const first = reserve(empty(), 'file-ops', BASE_NOW);
    const leaseId = mustLease(first);
    const once = finishDrive115Gate(first.state, { accountKey: ACCOUNT, bucket: 'file-ops', leaseId, ok: false, code: 770004 }, BASE_NOW + 100);
    const twice = finishDrive115Gate(once.state, { accountKey: ACCOUNT, bucket: 'file-ops', leaseId, ok: false, code: 770004 }, BASE_NOW + 200);
    expect(twice.accepted).toBe(true);
    expect(twice.applied).toBe(false);
    expect(twice.idempotent).toBe(true);
    expect(twice.state).toBe(once.state);
    expect(twice.state.cooldownStreak).toBe(1);
    expect(twice.state.buckets['file-ops'].failures).toBe(1);

    // 成功回报重复也不重复清/改
    const okFirst = reserve(empty(), 'file-ops', BASE_NOW);
    const okOnce = finishDrive115Gate(okFirst.state, { accountKey: ACCOUNT, bucket: 'file-ops', leaseId: mustLease(okFirst), ok: true }, BASE_NOW + 100);
    const okTwice = finishDrive115Gate(okOnce.state, { accountKey: ACCOUNT, bucket: 'file-ops', leaseId: mustLease(okFirst), ok: true }, BASE_NOW + 200);
    expect(okTwice.idempotent).toBe(true);
    expect(okTwice.applied).toBe(false);
    expect(okTwice.state).toBe(okOnce.state);
  });

  it('A-14 过期/不存在/伪造/桶不匹配的 lease report：拒绝且不改状态', () => {
    const first = reserve(empty(), 'file-ops', BASE_NOW);
    const state = first.state;
    const leaseId = mustLease(first);

    const forged = finishDrive115Gate(state, { accountKey: ACCOUNT, bucket: 'file-ops', leaseId: 'gl-forged', ok: true }, BASE_NOW + 100);
    expect(forged.accepted).toBe(false);
    expect(forged.reason).toBe('invalid-lease');
    expect(forged.state).toBe(state);

    const wrongBucket = finishDrive115Gate(state, { accountKey: ACCOUNT, bucket: 'media-scan', leaseId, ok: true }, BASE_NOW + 100);
    expect(wrongBucket.accepted).toBe(false);
    expect(wrongBucket.reason).toBe('bucket-mismatch');
    expect(wrongBucket.state).toBe(state);

    const expired = finishDrive115Gate(state, { accountKey: ACCOUNT, bucket: 'file-ops', leaseId, ok: true }, BASE_NOW + 30 * MIN + 1);
    expect(expired.accepted).toBe(false);
    expect(expired.reason).toBe('lease-expired');
    expect(expired.state).toBe(state);
  });

  it('A-15 429/HTTP 429：进入该桶 failures/retryAt 退避，不设账号冷却；成功清零桶失败', () => {
    const first = reserve(empty(), 'file-ops', BASE_NOW);
    const finished = finishDrive115Gate(
      first.state,
      { accountKey: ACCOUNT, bucket: 'file-ops', leaseId: mustLease(first), ok: false, httpStatus: 429 },
      BASE_NOW + 100,
    );
    expect(finished.outcome.kind).toBe('rate-limited');
    expect(finished.state.cooldownUntil).toBe(0);
    expect(finished.state.cooldownStreak).toBe(0);
    const bucket = finished.state.buckets['file-ops'];
    expect(bucket.failures).toBe(1);
    expect(bucket.lastCode).toBe('429');
    expect(bucket.retryAt).toBe(BASE_NOW + 100 + 60_000);

    const denied = reserve(finished.state, 'file-ops', BASE_NOW + 200);
    expect(denied.allowed).toBe(false);
    expect(denied.reason).toBe('bucket-backoff');
    expect(denied.retryAt).toBe(bucket.retryAt);

    // 边界：now == retryAt 放行
    const again = reserve(finished.state, 'file-ops', bucket.retryAt);
    expect(again.allowed).toBe(true);
    const cleared = finishDrive115Gate(
      again.state,
      { accountKey: ACCOUNT, bucket: 'file-ops', leaseId: mustLease(again), ok: true },
      bucket.retryAt + 1,
    );
    expect(cleared.state.buckets['file-ops'].failures).toBe(0);
    expect(cleared.state.buckets['file-ops'].retryAt).toBe(0);
    expect(cleared.state.buckets['file-ops'].lastCode).toBe('');
    expect(cleared.state.cooldownUntil).toBe(0);
  });

  it('A-16 40140117：仅 auth-refresh 桶 60s 单飞，不清零、不延长 770004 冷却', () => {
    const authRes = reserve(empty(), 'auth-refresh', BASE_NOW);
    // 同授权 60s 内再次 refresh 被拒绝（单飞最小间隔）
    const spacing = reserve(authRes.state, 'auth-refresh', BASE_NOW + 1000);
    expect(spacing.allowed).toBe(false);
    expect(spacing.reason).toBe('request-spacing');
    expect(spacing.retryAt).toBe(BASE_NOW + 60_000);

    const throttled = finishDrive115Gate(
      authRes.state,
      { accountKey: ACCOUNT, bucket: 'auth-refresh', leaseId: mustLease(authRes), ok: false, code: '40140117' },
      BASE_NOW + 1000,
    );
    expect(throttled.outcome.kind).toBe('auth-refresh-throttle');
    expect(throttled.state.cooldownUntil).toBe(0);
    expect(throttled.state.cooldownStreak).toBe(0);
    expect(throttled.state.cooldownReason).toBe('');
    const authBucket = throttled.state.buckets['auth-refresh'];
    expect(authBucket.lastCode).toBe('40140117');
    expect(authBucket.failures).toBe(1);
    expect(authBucket.nextAllowedAt).toBe(BASE_NOW + 1000 + 60_000);
    // 其它数据桶不受影响
    expect(reserve(throttled.state, 'file-ops', BASE_NOW + 1000).allowed).toBe(true);

    // 已有 770004 冷却时：40140117 不清零也不延长
    const authRes2 = reserve(empty(), 'auth-refresh', BASE_NOW);
    const fileRes = reserve(authRes2.state, 'file-ops', BASE_NOW);
    const cooled = report770004(fileRes.state, 'file-ops', mustLease(fileRes), BASE_NOW + 10);
    const before = { cooldownUntil: cooled.cooldownUntil, cooldownStreak: cooled.cooldownStreak, cooldownReason: cooled.cooldownReason };
    const throttled2 = finishDrive115Gate(
      cooled,
      { accountKey: ACCOUNT, bucket: 'auth-refresh', leaseId: mustLease(authRes2), ok: false, code: '40140117' },
      BASE_NOW + 20,
    );
    expect(throttled2.accepted).toBe(true);
    expect(throttled2.state.cooldownUntil).toBe(before.cooldownUntil);
    expect(throttled2.state.cooldownStreak).toBe(before.cooldownStreak);
    expect(throttled2.state.cooldownReason).toBe(before.cooldownReason);
    expect(throttled2.state.buckets['auth-refresh'].nextAllowedAt).toBe(BASE_NOW + 20 + 60_000);
  });

  it('A-17 5xx/超时/普通业务错误：不改账号冷却，仅桶失败退避', () => {
    const first = reserve(empty(), 'file-ops', BASE_NOW);
    const serverError = finishDrive115Gate(
      first.state,
      { accountKey: ACCOUNT, bucket: 'file-ops', leaseId: mustLease(first), ok: false, httpStatus: 500 },
      BASE_NOW + 100,
    );
    expect(serverError.outcome.kind).toBe('transient');
    expect(serverError.state.cooldownUntil).toBe(0);
    expect(serverError.state.buckets['file-ops'].failures).toBe(1);
    expect(serverError.state.buckets['file-ops'].retryAt).toBe(BASE_NOW + 100 + 30_000);
    expect(serverError.state.buckets['file-ops'].lastCode).toBe('http-500');
    // 其它桶不受影响
    expect(reserve(serverError.state, 'media-scan', BASE_NOW + 100).allowed).toBe(true);

    // 网络错误（无 HTTP 状态、无业务码）
    const second = reserve(empty(), 'file-ops', BASE_NOW);
    const networkError = finishDrive115Gate(
      second.state,
      { accountKey: ACCOUNT, bucket: 'file-ops', leaseId: mustLease(second), ok: false },
      BASE_NOW + 100,
    );
    expect(networkError.state.cooldownUntil).toBe(0);
    expect(networkError.state.buckets['file-ops'].failures).toBe(1);
    expect(networkError.state.buckets['file-ops'].lastCode).toBe('network');
    expect(networkError.state.buckets['file-ops'].retryAt).toBeGreaterThan(BASE_NOW + 100);
  });

  it('A-18 多桶隔离：桶预算互不占用，账号冷却共享', () => {
    const fileRes = reserve(empty(), 'file-ops', BASE_NOW);
    const mediaRes = reserve(fileRes.state, 'media-scan', BASE_NOW);
    expect(mediaRes.allowed).toBe(true);
    expect(mediaRes.state.buckets['file-ops'].dayUsed).toBe(1);
    expect(mediaRes.state.buckets['media-scan'].dayUsed).toBe(1);
    expect(mediaRes.state.buckets['file-ops'].nextAllowedAt).toBe(BASE_NOW + 500);
    expect(mediaRes.state.buckets['media-scan'].nextAllowedAt).toBe(BASE_NOW + 5000);

    const cooled = report770004(mediaRes.state, 'file-ops', mustLease(fileRes), BASE_NOW + 10);
    expect(reserve(cooled, 'media-scan', BASE_NOW + 20).reason).toBe('770004-cooldown');
    expect(reserve(cooled, 'download-playback', BASE_NOW + 20).reason).toBe('770004-cooldown');
  });

  it('A-19 多账号隔离：账号 A 的状态与预算不影响账号 B', () => {
    const stateA = createEmptyGateState('100197303:111');
    const stateB = createEmptyGateState('100197303:222');
    const resA = reserve(stateA, 'file-ops', BASE_NOW);
    const resB = reserve(stateB, 'file-ops', BASE_NOW);
    expect(resA.allowed).toBe(true);
    expect(resB.allowed).toBe(true);
    // 用别的账号键调用会被状态机拒绝（状态与键不匹配）
    const mismatch = reserveDrive115Gate(resA.state, { accountKey: '100197303:222', bucket: 'file-ops' }, BASE_NOW);
    expect(mismatch.allowed).toBe(false);
    expect(mismatch.reason).toBe('invalid-account');
    // A 冷却不影响 B
    const cooledA = report770004(resA.state, 'file-ops', mustLease(resA), BASE_NOW + 10);
    const resB2 = reserve(stateB, 'file-ops', BASE_NOW + 1000);
    expect(resB2.allowed).toBe(true);
    expect(cooledA.accountKey).toBe('100197303:111');
  });

  it('A-20 同 uid 不同 appId：按 accountKey = appId:uid 独立', () => {
    const infoA = resolveDrive115AccountKey({ v2ClientId: 'appA', v2UserInfo: { user_id: 42 } });
    const infoB = resolveDrive115AccountKey({ v2ClientId: 'appB', v2UserInfo: { user_id: 42 } });
    expect(infoA.accountKey).toBe('appA:42');
    expect(infoB.accountKey).toBe('appB:42');
    expect(infoA.accountKey).not.toBe(infoB.accountKey);
    const stateA = createEmptyGateState(infoA.accountKey);
    const stateB = createEmptyGateState(infoB.accountKey);
    const resA = reserve(stateA, 'file-ops', BASE_NOW);
    const cooledA = report770004(resA.state, 'file-ops', mustLease(resA), BASE_NOW + 10);
    expect(reserve(cooledA, 'file-ops', BASE_NOW + 20).reason).toBe('770004-cooldown');
    expect(reserve(stateB, 'file-ops', BASE_NOW + 20).allowed).toBe(true);
  });

  it('A-21 同时命中冷却中与预算耗尽：优先返回冷却原因，其他状态不变', () => {
    const config: Drive115GateConfigInput = { buckets: { 'file-ops': { minIntervalMs: 250, dayBudget: 1 } } };
    const first = reserve(empty(), 'file-ops', BASE_NOW, config);
    const cooled = report770004(first.state, 'file-ops', mustLease(first), BASE_NOW + 100);
    expect(cooled.buckets['file-ops'].dayUsed).toBe(1);
    const denied = reserve(cooled, 'file-ops', BASE_NOW + 1000, config);
    expect(denied.allowed).toBe(false);
    expect(denied.reason).toBe('770004-cooldown');
    expect(denied.retryAt).toBe(cooled.cooldownUntil);
    expect(denied.state).toBe(cooled);
  });

  it('A-22 边界时刻：now == cooldownUntil / nextAllowedAt / probeInFlightUntil 的结果固定', () => {
    // nextAllowedAt 边界：等于时放行
    const first = reserve(empty(), 'file-ops', BASE_NOW);
    expect(reserve(first.state, 'file-ops', BASE_NOW + 500).allowed).toBe(true);
    // cooldownUntil 边界：等于时进入半开并允许唯一探测
    const { state, expiry } = cooledState();
    const probe = reserve(state, 'file-ops', expiry);
    expect(probe.allowed).toBe(true);
    expect(probe.probe).toBe(true);
    // probeInFlightUntil 边界：等于时允许新的探测
    const afterTtl = reserve(probe.state, 'file-ops', expiry + DRIVE115_GATE_PROBE_LEASE_TTL_MS);
    // 旧探测未回报 → 半开仍为真；等于 TTL 边界允许新探测
    expect(afterTtl.allowed).toBe(true);
    expect(afterTtl.probe).toBe(true);
  });

  it('A-23 Merge 保守合并：取更严格值，不能缩短冷却', () => {
    const today = utcDayKey(BASE_NOW);
    const local: Drive115GateState = {
      ...createEmptyGateState(ACCOUNT),
      cooldownUntil: BASE_NOW + 10 * HOUR,
      cooldownStreak: 2,
      cooldownReason: '770004',
      probeInFlightUntil: BASE_NOW + 5 * MIN,
      updatedAt: BASE_NOW,
      buckets: {
        'file-ops': {
          day: today,
          dayUsed: 1,
          dayBudget: 5,
          minIntervalMs: 500,
          nextAllowedAt: BASE_NOW + 200,
          retryAt: BASE_NOW + 100,
          failures: 1,
          lastCode: '429',
          updatedAt: BASE_NOW,
        },
      },
    };

    expect(mergeDrive115GateState(local, null, BASE_NOW)).toBeNull();
    expect(mergeDrive115GateState(local, 'bad' as never, BASE_NOW)).toBeNull();

    // 更短的冷却不会把本地改短
    const shorter = mergeDrive115GateState(local, {
      cooldownUntil: BASE_NOW + 5 * HOUR,
      cooldownStreak: 1,
      cooldownReason: '770004',
    }, BASE_NOW);
    expect(shorter).not.toBeNull();
    if (!shorter) return;
    expect(shorter.cooldownUntil).toBe(BASE_NOW + 10 * HOUR);
    expect(shorter.cooldownStreak).toBe(2);
    expect(shorter.cooldownReason).toBe('770004');

    // 更长的冷却生效
    const longer = mergeDrive115GateState(local, {
      cooldownUntil: BASE_NOW + 20 * HOUR,
      cooldownStreak: 3,
      cooldownReason: '770004',
      probeInFlightUntil: BASE_NOW + 8 * MIN,
      buckets: {
        'file-ops': {
          day: today,
          dayUsed: 3,
          dayBudget: 4,
          minIntervalMs: 1000,
          nextAllowedAt: BASE_NOW + 150,
          retryAt: BASE_NOW + 300,
          failures: 2,
          lastCode: 'http-500',
          updatedAt: BASE_NOW + 50,
        },
      },
    }, BASE_NOW);
    expect(longer).not.toBeNull();
    if (!longer) return;
    expect(longer.cooldownUntil).toBe(BASE_NOW + 20 * HOUR);
    expect(longer.cooldownStreak).toBe(3);
    expect(longer.probeInFlightUntil).toBe(BASE_NOW + 8 * MIN);
    const bucket = longer.buckets['file-ops'];
    expect(bucket.dayUsed).toBe(3);
    expect(bucket.dayBudget).toBe(4);
    expect(bucket.minIntervalMs).toBe(1000);
    expect(bucket.nextAllowedAt).toBe(BASE_NOW + 200);
    expect(bucket.retryAt).toBe(BASE_NOW + 300);
    expect(bucket.failures).toBe(2);
    expect(bucket.lastCode).toBe('http-500');

    // 跨日旧 dayUsed 不参与合并
    const staleDay = mergeDrive115GateState(local, {
      buckets: {
        'file-ops': { day: '2026-12-31', dayUsed: 100, dayBudget: 100 },
      },
    }, BASE_NOW);
    expect(staleDay).not.toBeNull();
    if (!staleDay) return;
    expect(staleDay.buckets['file-ops'].dayUsed).toBe(1);
    expect(staleDay.buckets['file-ops'].dayBudget).toBe(5);
    // 本地冷却仍不被缩短
    expect(staleDay.cooldownUntil).toBe(BASE_NOW + 10 * HOUR);
  });

  it('A-24 非法配置（间隔/预算越界）被钳位，不能无限放行；配置切换在下次 reserve 生效', () => {
    const badConfig: Drive115GateConfigInput = {
      buckets: {
        'file-ops': { minIntervalMs: -1, dayBudget: 0 },
        'media-scan': { minIntervalMs: 1, dayBudget: Number.NaN },
      },
      cooldownBaseMs: 1,
      cooldownMaxMs: 1,
      cooldownMultiplier: 1,
    };
    const resolved = resolveDrive115GateConfig(badConfig);
    expect(resolved.cooldownBaseMs).toBe(DRIVE115_GATE_COOLDOWN_BASE_MS);
    expect(resolved.cooldownMaxMs).toBe(DRIVE115_GATE_COOLDOWN_BASE_MS);
    expect(resolved.cooldownMultiplier).toBe(2);
    expect(resolved.buckets['file-ops'].minIntervalMs).toBe(250);
    expect(resolved.buckets['file-ops'].dayBudget).toBe(1);
    expect(resolved.buckets['media-scan'].minIntervalMs).toBe(5000);
    expect(resolved.buckets['media-scan'].dayBudget).toBe(2000);
    expect(resolved.buckets['auth-refresh'].dayBudget).toBe(DRIVE115_GATE_AUTH_REFRESH_UNLIMITED_BUDGET);
    expect(resolved.buckets['auth-refresh'].minIntervalMs).toBe(60_000);

    const first = reserve(empty(), 'file-ops', BASE_NOW, badConfig);
    expect(first.allowed).toBe(true);
    expect(first.state.buckets['file-ops'].minIntervalMs).toBe(250);
    expect(first.state.buckets['file-ops'].dayBudget).toBe(1);
    const blocked = reserve(first.state, 'file-ops', BASE_NOW + 250, badConfig);
    expect(blocked.allowed).toBe(false);
    expect(blocked.reason).toBe('daily-budget');

    // 运行中收紧预算：下次 reserve 使用最新配置，已发生的 dayUsed 保留
    const lenient: Drive115GateConfigInput = { buckets: { 'file-ops': { minIntervalMs: 500, dayBudget: 5 } } };
    const started = reserve(empty(), 'file-ops', BASE_NOW, lenient);
    const tightened: Drive115GateConfigInput = { buckets: { 'file-ops': { minIntervalMs: 500, dayBudget: 1 } } };
    const denied = reserve(started.state, 'file-ops', BASE_NOW + 1000, tightened);
    expect(denied.allowed).toBe(false);
    expect(denied.reason).toBe('daily-budget');
    expect(denied.state.buckets['file-ops'].dayUsed).toBe(1);
    // 调大预算不解除冷却
    const cooled = report770004(started.state, 'file-ops', mustLease(started), BASE_NOW + 10);
    const loosened: Drive115GateConfigInput = { buckets: { 'file-ops': { minIntervalMs: 500, dayBudget: 100000 } } };
    expect(reserve(cooled, 'file-ops', BASE_NOW + 20, loosened).reason).toBe('770004-cooldown');
  });

  it('A-25 非法/空 accountKey、uid=0：拒绝且不写脏状态；取不到 uid 用本地占位键', () => {
    const invalidKeys = ['', 'abc', ':123', 'app:', 'app:0', '0:123', 'app:uid:extra', 'app :123', 'app: 123'];
    for (const key of invalidKeys) {
      expect(isValidDrive115AccountKey(key)).toBe(false);
      expect(parseDrive115AccountKey(key)).toBeNull();
    }
    const state = empty();
    for (const key of ['', 'app:0', 'app:uid:extra', '100197303:12345']) {
      const res = reserveDrive115Gate(state, { accountKey: key, bucket: 'file-ops' }, BASE_NOW);
      if (key === ACCOUNT) {
        // 与传入 state 的 accountKey 一致 → 放行
        expect(res.allowed).toBe(true);
      } else {
        expect(res.allowed).toBe(false);
        expect(res.reason).toBe('invalid-account');
        expect(res.state).toBe(state);
      }
    }
    const mismatch = reserveDrive115Gate(state, { accountKey: '100197303:99999', bucket: 'file-ops' }, BASE_NOW);
    expect(mismatch.allowed).toBe(false);
    expect(mismatch.reason).toBe('invalid-account');
    expect(mismatch.state).toBe(state);
    const badBucket = reserveDrive115Gate(state, { accountKey: ACCOUNT, bucket: 'unknown-bucket' }, BASE_NOW);
    expect(badBucket.allowed).toBe(false);
    expect(badBucket.reason).toBe('invalid-bucket');
    expect(badBucket.state).toBe(state);

    // uid 取不到 / uid=0 → 本地占位键（仍启用本地闸门），但不参与 Cloud 同步
    const placeholder = resolveDrive115AccountKey({ v2UserInfo: { user_id: 0 } });
    expect(placeholder).toEqual({
      accountKey: '100197303:unknown',
      appId: '100197303',
      uid: 'unknown',
      isPlaceholder: true,
    });
    expect(isValidDrive115AccountKey(placeholder.accountKey)).toBe(true);
    expect(isCloudSyncableDrive115AccountKey(placeholder.accountKey)).toBe(false);
    const placeholderRes = reserve(createEmptyGateState(placeholder.accountKey), 'file-ops', BASE_NOW);
    expect(placeholderRes.allowed).toBe(true);
  });

  it('A-26 Status 投影：字段完整（冷却、原因、桶余量、now），不含 lease/token/原始 body', () => {
    const first = reserve(empty(), 'file-ops', BASE_NOW);
    const cooled = report770004(first.state, 'file-ops', mustLease(first), BASE_NOW + 1000);
    const now = BASE_NOW + 2000;
    const view = projectDrive115GateStatus(cooled, now);
    expect(view.accountKey).toBe(ACCOUNT);
    expect(view.cooldownUntil).toBe(cooled.cooldownUntil);
    expect(view.cooldownStreak).toBe(1);
    expect(view.cooldownReason).toBe('770004');
    expect(view.cooldownRemainingMs).toBe(cooled.cooldownUntil - now);
    expect(view.isCoolingDown).toBe(true);
    expect(view.now).toBe(now);
    expect(view.buckets['file-ops'].dayRemaining).toBe(1999);
    expect(view.buckets['media-scan'].dayBudget).toBe(DEFAULT_DRIVE115_GATE_BUCKET_CONFIGS['media-scan'].dayBudget);
    expect(view.buckets['auth-refresh'].dayBudget).toBe(DRIVE115_GATE_AUTH_REFRESH_UNLIMITED_BUDGET);
    expect(JSON.stringify(view)).not.toContain('gl-');
    expect(JSON.stringify(view)).not.toContain('leases');
    expect(JSON.stringify(view)).not.toContain('accessToken');
  });
});

describe('账号键与配置解析', () => {
  it('appId 规则：v2ClientId 优先，其次 openlist_scan / 兜底 100197303', () => {
    expect(resolveDrive115AppId({ v2ClientId: '  my-app ', v2AuthMode: 'self_app' })).toBe('my-app');
    expect(resolveDrive115AppId({ v2ClientId: '', v2AuthMode: 'openlist_scan' })).toBe('100197303');
    expect(resolveDrive115AppId({ v2AuthMode: 'self_app' })).toBe('100197303');
    expect(resolveDrive115AppId({ v2ClientId: '  ', v2AuthMode: 'openlist_manual' })).toBe('100197303');
    expect(resolveDrive115AppId(undefined)).toBe('100197303');
  });

  it('uid 规则：user_id → uid → id 优先，空串/0 跳过', () => {
    expect(resolveDrive115Uid({ user_id: 456, uid: 123, id: 789 })).toBe('456');
    expect(resolveDrive115Uid({ user_id: ' 456 ', uid: 123 })).toBe('456');
    expect(resolveDrive115Uid({ user_id: '', uid: 123 })).toBe('123');
    expect(resolveDrive115Uid({ user_id: '0', id: 789 })).toBe('789');
    expect(resolveDrive115Uid({ user_id: 0, uid: 0, id: 0 })).toBe('');
    expect(resolveDrive115Uid({})).toBe('');
    expect(resolveDrive115Uid(undefined)).toBe('');
  });

  it('从完整 settings 解析账号键；占位键不参与 Cloud 同步', () => {
    const fromSettings = resolveDrive115AccountKeyFromSettings({
      drive115: { v2ClientId: 'appA', v2UserInfo: { user_id: 42 } },
    });
    expect(fromSettings.accountKey).toBe('appA:42');
    expect(fromSettings.isPlaceholder).toBe(false);
    expect(isCloudSyncableDrive115AccountKey(fromSettings.accountKey)).toBe(true);
    const noUser = resolveDrive115AccountKeyFromSettings({ drive115: { v2ClientId: 'appA' } });
    expect(noUser.accountKey).toBe('appA:unknown');
    expect(noUser.isPlaceholder).toBe(true);
    expect(resolveDrive115AccountKeyFromSettings(undefined).accountKey).toBe('100197303:unknown');
    expect(parseDrive115AccountKey('appA:42')).toEqual({
      accountKey: 'appA:42',
      appId: 'appA',
      uid: '42',
      isPlaceholder: false,
    });
  });
});

describe('响应分类（770004 / 40140117 / 429 / 5xx / 成功）', () => {
  it('770004 数字/字符串与 state 布尔/数字/字符串变体都识别为 account-limit', () => {
    const cases = [
      { httpStatus: 200, body: { state: false, code: 770004 } },
      { httpStatus: 200, body: { state: 0, code: '770004' } },
      { httpStatus: 200, body: { state: '0', code: 770004 } },
      { httpStatus: 200, body: { state: 'false', code: ' 770004 ' } },
      { httpStatus: 200, body: { state: false, errNo: 770004 } },
      { state: 0, code: '770004' },
    ];
    for (const input of cases) {
      const result = classifyDrive115Response(input);
      expect(result.kind).toBe('account-limit');
      expect(result.ok).toBe(false);
      expect(result.code).toBe('770004');
    }
  });

  it('成功形态：state true/1/"1"/缺省 + code 0，HTTP 200', () => {
    const cases = [
      { httpStatus: 200, body: { state: true, code: 0, data: { ok: 1 } } },
      { httpStatus: 200, body: { state: 1, code: 0, data: {} } },
      { httpStatus: 200, body: { state: '1', code: '0' } },
      { httpStatus: 200, body: { data: {} } },
      { ok: true },
    ];
    for (const input of cases) {
      const result = classifyDrive115Response(input);
      expect(result.kind).toBe('success');
      expect(result.ok).toBe(true);
    }
  });

  it('40140117 数字/字符串单独归类 auth-refresh-throttle', () => {
    for (const code of [40140117, '40140117']) {
      const result = classifyDrive115Response({ body: { state: false, code } });
      expect(result.kind).toBe('auth-refresh-throttle');
      expect(result.ok).toBe(false);
    }
  });

  it('429 / code 429 / "429" 归类 rate-limited 桶级限流', () => {
    expect(classifyDrive115Response({ httpStatus: 429 }).kind).toBe('rate-limited');
    expect(classifyDrive115Response({ body: { code: 429, state: false } }).kind).toBe('rate-limited');
    expect(classifyDrive115Response({ body: { code: '429' } }).kind).toBe('rate-limited');
  });

  it('5xx / 网络 / 非 JSON / 非对象 body / 缺 data 不误判 770004', () => {
    expect(classifyDrive115Response({ httpStatus: 500, body: { state: false, error: 'boom' } }).kind).toBe('transient');
    expect(classifyDrive115Response({ httpStatus: 503 }).kind).toBe('transient');
    expect(classifyDrive115Response({}).kind).toBe('transient');
    expect(classifyDrive115Response({ httpStatus: 200, body: 'not-json' }).kind).toBe('transient');
    expect(classifyDrive115Response({ httpStatus: 200, body: ['x'] }).kind).toBe('transient');
    expect(classifyDrive115Response({ httpStatus: 200, body: { state: false, message: 'x' } }).kind).toBe('transient');
    expect(classifyDrive115Response({ httpStatus: 200, body: { state: false, code: 0 } }).kind).toBe('transient');
    expect(classifyDrive115Response({ httpStatus: 400, body: { state: true } }).kind).toBe('transient');
    expect(classifyDrive115Response({ httpStatus: 200, ok: false }).kind).toBe('transient');
  });

  it('report 结果分类：kind 优先，否则 ok=true→success，ok=false 按 code/httpStatus', () => {
    expect(resolveDrive115GateReportOutcome({ ok: true }).kind).toBe('success');
    expect(resolveDrive115GateReportOutcome({ ok: false, code: 770004 }).kind).toBe('account-limit');
    expect(resolveDrive115GateReportOutcome({ ok: false, code: '40140117' }).kind).toBe('auth-refresh-throttle');
    expect(resolveDrive115GateReportOutcome({ ok: false, httpStatus: 429 }).kind).toBe('rate-limited');
    expect(resolveDrive115GateReportOutcome({ ok: false, httpStatus: 503 }).kind).toBe('transient');
    expect(resolveDrive115GateReportOutcome({ ok: false, kind: 'rate-limited', code: 429 }).kind).toBe('rate-limited');
    expect(resolveDrive115GateReportOutcome({ ok: false, kind: 'account-limit', httpStatus: 200 }).kind).toBe('account-limit');
  });
});

describe('Merge 快照清洗', () => {
  it('只保留已知字段与已知桶，非法结构返回 null', () => {
    expect(sanitizeDrive115GateMergeSnapshot(null)).toBeNull();
    expect(sanitizeDrive115GateMergeSnapshot('x')).toBeNull();
    expect(sanitizeDrive115GateMergeSnapshot({ buckets: 'bad' })).toBeNull();
    const snapshot = sanitizeDrive115GateMergeSnapshot({
      cooldownUntil: 123,
      cooldownStreak: 2,
      cooldownReason: ' 770004 ',
      buckets: {
        'file-ops': { retryAt: 50, dayUsed: 2, dayBudget: -1, day: '2027-01-01', evil: true },
        'not-a-bucket': { retryAt: 1 },
      },
      extra: 'ignored',
    });
    expect(snapshot).not.toBeNull();
    if (!snapshot) return;
    expect(snapshot.cooldownUntil).toBe(123);
    expect(snapshot.cooldownStreak).toBe(2);
    expect(snapshot.cooldownReason).toBe('770004');
    expect(Object.keys(snapshot.buckets ?? {})).toEqual(['file-ops']);
    expect(snapshot.buckets?.['file-ops']).toEqual({ retryAt: 50, dayUsed: 2, day: '2027-01-01' });
    expect('extra' in snapshot).toBe(false);
  });
});
