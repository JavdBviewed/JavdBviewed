import { describe, expect, it, vi } from 'vitest';
import {
  DRIVE115_GATE_AUTH_REFRESH_MIN_INTERVAL_MS,
  DRIVE115_GATE_PROBE_LEASE_TTL_MS,
  isCloudSyncableDrive115AccountKey,
  type Drive115GateConfigInput,
  type Drive115GateState,
  type Drive115GateStatusView,
} from './gateModel';
import {
  DRIVE115_GATE_STORAGE_KEY,
  createInMemoryDrive115GateStorageArea,
  createLocalGateStore,
  type Drive115GateStorageArea,
} from './localGateStore';
import { createDrive115GateService, type Drive115GateService } from './backgroundGateService';
import type {
  Drive115GateCloudPort,
  Drive115GateMergeResponse,
  Drive115GateReportResponse,
  Drive115GateReserveDecision,
  Drive115GateReserveResponse,
  Drive115GateStatusResponse,
} from './gateProtocol';

const MIN = 60_000;
const HOUR = 60 * MIN;
const BASE_NOW = Date.UTC(2027, 0, 1, 10, 0, 0);
const ACCOUNT_A = '100197303:111';
const ACCOUNT_B = '100197303:222';
const PLACEHOLDER = '100197303:unknown';

interface HarnessOptions {
  storageArea?: ReturnType<typeof createInMemoryDrive115GateStorageArea>;
  /** 显式注入 store 用的 storage 区域（可包装失败）；不传时用 storageArea/内存区域 */
  area?: Drive115GateStorageArea;
  config?: Drive115GateConfigInput;
  cloud?: Drive115GateCloudPort | null;
  start?: number;
}

function createHarness(options: HarnessOptions = {}) {
  let now = options.start ?? BASE_NOW;
  const memory = options.storageArea ?? createInMemoryDrive115GateStorageArea();
  const store = createLocalGateStore({ storageArea: options.area ?? memory, now: () => now });
  const logs: Array<{ level: string; message: string; data?: Record<string, unknown> }> = [];
  const service = createDrive115GateService({
    store,
    now: () => now,
    config: options.config,
    cloud: options.cloud ?? null,
    log: (level, message, data) => logs.push({ level, message, data }),
  });
  return {
    service,
    memory,
    store,
    logs,
    setNow(value: number) { now = value; },
    advance(ms: number) { now += ms; },
    getNow() { return now; },
  };
}

function createToggleArea() {
  const memory = createInMemoryDrive115GateStorageArea();
  let failGet = false;
  let failSet = false;
  const area: Drive115GateStorageArea = {
    async get(keys: string[]) {
      if (failGet) throw new Error('storage unavailable');
      return memory.get(keys);
    },
    async set(items: Record<string, unknown>) {
      if (failSet) throw new Error('QUOTA_BYTES quota exceeded');
      return memory.set(items);
    },
  };
  return {
    area,
    memory,
    setFailGet(value: boolean) { failGet = value; },
    setFailSet(value: boolean) { failSet = value; },
  };
}

function decisionOf(response: Drive115GateReserveResponse): Drive115GateReserveDecision {
  if (!response.success) throw new Error(`reserve 失败：${response.error}`);
  return response.decision;
}

function leaseOf(response: Drive115GateReserveResponse): string {
  const decision = decisionOf(response);
  if (!decision.leaseId) throw new Error('预期应发放 leaseId');
  return decision.leaseId;
}

function reportDecisionOf(response: Drive115GateReportResponse) {
  if (!response.success) throw new Error(`report 失败：${response.error}`);
  return response.decision;
}

function statusOf(response: Drive115GateStatusResponse): Drive115GateStatusView {
  if (!response.success) throw new Error(`status 失败：${response.error}`);
  return response.status;
}

function mergeStatusOf(response: Drive115GateMergeResponse): Drive115GateStatusView {
  if (!response.success) throw new Error(`merge 失败：${response.error}`);
  return response.status;
}

async function setupAccountCooldown(
  service: Drive115GateService,
  accountKey: string,
  bucket = 'file-ops',
  now = BASE_NOW,
): Promise<{ leaseId: string; cooldownUntil: number }> {
  const reserved = await service.reserve({ accountKey, bucket });
  const leaseId = leaseOf(reserved);
  const reported = await service.report({ accountKey, bucket, leaseId, ok: false, code: 770004 });
  const decision = reportDecisionOf(reported);
  return { leaseId, cooldownUntil: decision.status.cooldownUntil };
}

describe('后台单例 reserve/report 持久化与串行化（G-02/G-03/G-04）', () => {
  it('G-02 reserve/report 写入 gate storage key；模拟 Service Worker 重启后状态保留', async () => {
    const harness = createHarness();
    const reserved = await harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'file-ops' });
    expect(decisionOf(reserved).allowed).toBe(true);
    expect(decisionOf(reserved).source).toBe('local');

    const blob = harness.memory.readStorage()[DRIVE115_GATE_STORAGE_KEY] as {
      accounts: Record<string, Drive115GateState>;
    };
    expect(blob.accounts[ACCOUNT_A].buckets['file-ops'].dayUsed).toBe(1);
    // 只写闸门键
    expect(Object.keys(harness.memory.readStorage())).toEqual([DRIVE115_GATE_STORAGE_KEY]);

    // 770004 后重启（新 store/service 读同一 storage）
    const leaseId = leaseOf(reserved);
    await harness.service.report({ accountKey: ACCOUNT_A, bucket: 'file-ops', leaseId, ok: false, code: 770004 });
    const restarted = createHarness({ storageArea: harness.memory, start: BASE_NOW + 2000 });
    const afterRestart = await restarted.service.reserve({ accountKey: ACCOUNT_A, bucket: 'media-scan' });
    const decision = decisionOf(afterRestart);
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toBe('770004-cooldown');
    expect(decision.retryAt).toBeGreaterThan(BASE_NOW + 2000);
  });

  it('G-03 多上下文并发 reserve 经后台串行化：同桶一个通过、另一个按 spacing 拒绝', async () => {
    const harness = createHarness();
    const responses = await Promise.all([
      harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'file-ops', client: 'dashboard' }),
      harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'file-ops', client: 'content-script' }),
      harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'file-ops', client: 'other-tab' }),
    ]);
    const decisions = responses.map(decisionOf);
    expect(decisions.filter((item) => item.allowed)).toHaveLength(1);
    const denied = decisions.filter((item) => !item.allowed);
    expect(denied).toHaveLength(2);
    for (const item of denied) {
      expect(item.reason).toBe('request-spacing');
      expect(item.retryAt).toBe(BASE_NOW + 500);
    }
    const status = statusOf(await harness.service.status({ accountKey: ACCOUNT_A }));
    expect(status.buckets['file-ops'].dayUsed).toBe(1);
  });

  it('G-03 不同桶并发互不阻塞；同账号共享冷却', async () => {
    const harness = createHarness();
    const responses = await Promise.all([
      harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'file-ops' }),
      harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'media-scan' }),
      harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'download-playback' }),
    ]);
    for (const response of responses) {
      expect(decisionOf(response).allowed).toBe(true);
    }
  });

  it('G-04 一个上下文收到 770004 后本地账号冷却立即写入，其它桶后续请求零放行', async () => {
    const harness = createHarness();
    const reserved = await harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'file-ops' });
    const leaseId = leaseOf(reserved);
    const reported = reportDecisionOf(
      await harness.service.report({ accountKey: ACCOUNT_A, bucket: 'file-ops', leaseId, ok: false, code: '770004' }),
    );
    expect(reported.outcomeKind).toBe('account-limit');
    expect(reported.status.cooldownUntil).toBe(BASE_NOW + 1 * HOUR);
    expect(reported.status.cooldownStreak).toBe(1);
    expect(reported.status.cooldownReason).toBe('770004');
    expect(reported.status.isCoolingDown).toBe(true);

    harness.advance(1000);
    for (const bucket of ['file-ops', 'media-scan', 'download-playback', 'upload', 'account-meta', 'auth-refresh']) {
      const response = decisionOf(await harness.service.reserve({ accountKey: ACCOUNT_A, bucket }));
      expect(response.allowed).toBe(false);
      expect(response.reason).toBe('770004-cooldown');
      expect(response.retryAt).toBe(BASE_NOW + 1 * HOUR);
    }
  });
});

describe('半开探测与冷却恢复（G-05）', () => {
  it('冷却到期跨上下文只发一个探测；成功清零，之后恢复正常', async () => {
    const harness = createHarness();
    const { cooldownUntil } = await setupAccountCooldown(harness.service, ACCOUNT_A);
    harness.setNow(cooldownUntil);
    const responses = await Promise.all([
      harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'file-ops' }),
      harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'file-ops' }),
      harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'media-scan' }),
    ]);
    const decisions = responses.map(decisionOf);
    const allowedProbes = decisions.filter((item) => item.allowed);
    expect(allowedProbes).toHaveLength(1);
    expect(allowedProbes[0].probe).toBe(true);
    const probeLeaseId = allowedProbes[0].leaseId;
    if (!probeLeaseId) throw new Error('探测许可缺少 leaseId');
    for (const item of decisions.filter((entry) => !entry.allowed)) {
      expect(item.reason).toBe('probe-in-flight');
    }
    const probeBucket = allowedProbes[0].bucket;

    const cleared = reportDecisionOf(
      await harness.service.report({ accountKey: ACCOUNT_A, bucket: probeBucket, leaseId: probeLeaseId, ok: true }),
    );
    expect(cleared.status.cooldownUntil).toBe(0);
    expect(cleared.status.cooldownStreak).toBe(0);
    expect(cleared.status.cooldownReason).toBe('');
    // 成功后再请求不再是 probe，且可以正常放行（等待桶间隔）
    harness.advance(5000);
    const normal = decisionOf(await harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'media-scan' }));
    expect(normal.allowed).toBe(true);
    expect(normal.probe).toBe(false);
  });

  it('G-05 探测再次 770004：延长冷却、streak 递增，不解除', async () => {
    const harness = createHarness();
    const { cooldownUntil } = await setupAccountCooldown(harness.service, ACCOUNT_A);
    harness.setNow(cooldownUntil);
    const probe = decisionOf(await harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'media-scan' }));
    expect(probe.allowed).toBe(true);
    expect(probe.probe).toBe(true);
    const probeLeaseId = probe.leaseId;
    if (!probeLeaseId) throw new Error('探测许可缺少 leaseId');
    const extended = reportDecisionOf(
      await harness.service.report({
        accountKey: ACCOUNT_A,
        bucket: 'media-scan',
        leaseId: probeLeaseId,
        ok: false,
        code: 770004,
      }),
    );
    expect(extended.status.cooldownStreak).toBe(2);
    expect(extended.status.cooldownUntil).toBe(cooldownUntil + 2 * HOUR);
    const blocked = decisionOf(await harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'file-ops' }));
    expect(blocked.allowed).toBe(false);
    expect(blocked.reason).toBe('770004-cooldown');
  });

  it('G-05 探测遇到 5xx/网络：维持冷却，探测租约 TTL 前不放行；TTL 后可再探测一个', async () => {
    const harness = createHarness();
    const { cooldownUntil } = await setupAccountCooldown(harness.service, ACCOUNT_A);
    harness.setNow(cooldownUntil);
    const probe = decisionOf(await harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'media-scan' }));
    const probeLeaseId = probe.leaseId;
    if (!probeLeaseId) throw new Error('探测许可缺少 leaseId');
    harness.advance(1000);
    const failed = reportDecisionOf(
      await harness.service.report({
        accountKey: ACCOUNT_A,
        bucket: 'media-scan',
        leaseId: probeLeaseId,
        ok: false,
        httpStatus: 503,
      }),
    );
    expect(failed.status.isCoolingDown).toBe(false);
    expect(failed.status.isHalfOpen).toBe(true);
    expect(failed.status.cooldownUntil).toBe(cooldownUntil);
    expect(failed.status.cooldownStreak).toBe(1);
    expect(failed.status.probeInFlightUntil).toBe(cooldownUntil + DRIVE115_GATE_PROBE_LEASE_TTL_MS);

    const duringTtl = decisionOf(await harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'file-ops' }));
    expect(duringTtl.allowed).toBe(false);
    expect(duringTtl.reason).toBe('probe-in-flight');

    harness.setNow(cooldownUntil + DRIVE115_GATE_PROBE_LEASE_TTL_MS);
    const nextProbe = decisionOf(await harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'file-ops' }));
    expect(nextProbe.allowed).toBe(true);
    expect(nextProbe.probe).toBe(true);
  });
});

describe('40140117 / 429 / 5xx 与账号冷却的边界（G-06/G-07）', () => {
  it('G-06 40140117 只收紧 auth-refresh 桶，不设/不清/不延长账号冷却', async () => {
    const harness = createHarness();
    const authReserved = await harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'auth-refresh' });
    const authLease = leaseOf(authReserved);
    const reported = reportDecisionOf(
      await harness.service.report({
        accountKey: ACCOUNT_A,
        bucket: 'auth-refresh',
        leaseId: authLease,
        ok: false,
        code: '40140117',
      }),
    );
    expect(reported.outcomeKind).toBe('auth-refresh-throttle');
    expect(reported.status.cooldownUntil).toBe(0);
    expect(reported.status.cooldownStreak).toBe(0);
    expect(reported.status.buckets['auth-refresh'].lastCode).toBe('40140117');
    expect(reported.status.buckets['auth-refresh'].nextAllowedAt).toBe(
      BASE_NOW + DRIVE115_GATE_AUTH_REFRESH_MIN_INTERVAL_MS,
    );
    // 数据桶不受影响
    const other = decisionOf(await harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'file-ops' }));
    expect(other.allowed).toBe(true);
    // auth-refresh 60 秒内不重复
    const authAgain = decisionOf(await harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'auth-refresh' }));
    expect(authAgain.allowed).toBe(false);
    expect(authAgain.reason).toBe('request-spacing');
  });

  it('G-06 已有 770004 冷却时 40140117 不改变 cooldown 字段', async () => {
    const harness = createHarness();
    const authReserved = await harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'auth-refresh' });
    const authLease = leaseOf(authReserved);
    const fileReserved = await harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'file-ops' });
    const fileLease = leaseOf(fileReserved);
    const cooled = reportDecisionOf(
      await harness.service.report({ accountKey: ACCOUNT_A, bucket: 'file-ops', leaseId: fileLease, ok: false, code: 770004 }),
    );
    const before = {
      cooldownUntil: cooled.status.cooldownUntil,
      cooldownStreak: cooled.status.cooldownStreak,
      cooldownReason: cooled.status.cooldownReason,
    };
    harness.advance(1000);
    const throttled = reportDecisionOf(
      await harness.service.report({
        accountKey: ACCOUNT_A,
        bucket: 'auth-refresh',
        leaseId: authLease,
        ok: false,
        code: 40140117,
      }),
    );
    expect(throttled.status.cooldownUntil).toBe(before.cooldownUntil);
    expect(throttled.status.cooldownStreak).toBe(before.cooldownStreak);
    expect(throttled.status.cooldownReason).toBe(before.cooldownReason);
  });

  it('G-07 429/5xx 只做桶退避，不清账号冷却也不影响其它桶', async () => {
    const harness = createHarness();
    const reserved = await harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'file-ops' });
    const reported = reportDecisionOf(
      await harness.service.report({
        accountKey: ACCOUNT_A,
        bucket: 'file-ops',
        leaseId: leaseOf(reserved),
        ok: false,
        httpStatus: 429,
      }),
    );
    expect(reported.outcomeKind).toBe('rate-limited');
    expect(reported.status.cooldownUntil).toBe(0);
    expect(reported.status.buckets['file-ops'].failures).toBe(1);
    expect(reported.status.buckets['file-ops'].retryAt).toBe(BASE_NOW + 60_000);
    const other = decisionOf(await harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'media-scan' }));
    expect(other.allowed).toBe(true);
    const backedOff = decisionOf(await harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'file-ops' }));
    expect(backedOff.allowed).toBe(false);
    expect(backedOff.reason).toBe('bucket-backoff');

    // 5xx 同理
    const mediaLease = leaseOf(await harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'download-playback' }));
    const serverError = reportDecisionOf(
      await harness.service.report({
        accountKey: ACCOUNT_A,
        bucket: 'download-playback',
        leaseId: mediaLease,
        ok: false,
        httpStatus: 500,
      }),
    );
    expect(serverError.outcomeKind).toBe('transient');
    expect(serverError.status.cooldownUntil).toBe(0);
    expect(serverError.status.buckets['download-playback'].failures).toBe(1);
    expect(serverError.status.buckets['download-playback'].retryAt).toBe(BASE_NOW + 30_000);
  });
});

describe('账号切换与占位键（G-08/G-09/G-13）', () => {
  it('G-08 账号 A 冷却不阻塞账号 B；B 不读取 A 的桶状态', async () => {
    const harness = createHarness();
    await setupAccountCooldown(harness.service, ACCOUNT_A);
    const bRes = decisionOf(await harness.service.reserve({ accountKey: ACCOUNT_B, bucket: 'file-ops' }));
    expect(bRes.allowed).toBe(true);
    const bStatus = statusOf(await harness.service.status({ accountKey: ACCOUNT_B }));
    expect(bStatus.cooldownUntil).toBe(0);
    expect(bStatus.buckets['file-ops'].dayUsed).toBe(1);
    const aStatus = statusOf(await harness.service.status({ accountKey: ACCOUNT_A }));
    expect(aStatus.cooldownUntil).toBeGreaterThan(0);
  });

  it('G-09 v2UserInfo 缺失/uid=0 的占位键：本地闸门照常生效，不参与 Cloud 同步', async () => {
    expect(isCloudSyncableDrive115AccountKey(PLACEHOLDER)).toBe(false);
    const cloudReserve = vi.fn();
    const cloud: Drive115GateCloudPort = {
      reserve: cloudReserve,
      report: vi.fn(async () => undefined),
      status: vi.fn(async () => null),
      merge: vi.fn(async () => null),
    };
    const harness = createHarness({ cloud });
    const reserved = await harness.service.reserve({ accountKey: PLACEHOLDER, bucket: 'file-ops', client: 'content' });
    const decision = decisionOf(reserved);
    expect(decision.allowed).toBe(true);
    expect(decision.source).toBe('local');
    expect(cloudReserve).not.toHaveBeenCalled();

    // 本地闸门仍生效：同桶 spacing、770004 本地冷却
    const spacing = decisionOf(await harness.service.reserve({ accountKey: PLACEHOLDER, bucket: 'file-ops' }));
    expect(spacing.allowed).toBe(false);
    expect(spacing.reason).toBe('request-spacing');
    const reported = reportDecisionOf(
      await harness.service.report({
        accountKey: PLACEHOLDER,
        bucket: 'file-ops',
        leaseId: leaseOf(reserved),
        ok: false,
        code: 770004,
      }),
    );
    expect(reported.status.cooldownUntil).toBeGreaterThan(0);
    expect(reported.source).toBe('local');
  });

  it('G-13 闸门状态只写 gate storage key，不混入 settings 或其它账号', async () => {
    const harness = createHarness();
    await harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'file-ops' });
    await harness.service.reserve({ accountKey: ACCOUNT_B, bucket: 'media-scan' });
    const storage = harness.memory.readStorage();
    expect(Object.keys(storage)).toEqual([DRIVE115_GATE_STORAGE_KEY]);
    const blob = storage[DRIVE115_GATE_STORAGE_KEY] as { accounts: Record<string, Drive115GateState> };
    expect(Object.keys(blob.accounts).sort()).toEqual([ACCOUNT_A, ACCOUNT_B]);
  });
});

describe('fail-closed 与租约回收（G-10/G-11/G-12）', () => {
  it('G-10 读取 storage 失败：reserve 返回可读错误且绝不放行；恢复后正常', async () => {
    const toggle = createToggleArea();
    const harness = createHarness({ area: toggle.area, storageArea: toggle.memory });
    toggle.setFailGet(true);
    const denied = await harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'file-ops' });
    expect(denied.success).toBe(false);
    if (denied.success) return;
    expect(denied.error).toContain('读取本地 115 请求闸门状态失败');
    expect(denied.reason).toBe('storage-error');
    expect('decision' in denied).toBe(false);

    toggle.setFailGet(false);
    const allowed = decisionOf(await harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'file-ops' }));
    expect(allowed.allowed).toBe(true);
  });

  it('G-10 写入 storage 失败：reserve 不放行（fail-closed）；恢复后正常', async () => {
    const toggle = createToggleArea();
    const harness = createHarness({ area: toggle.area, storageArea: toggle.memory });
    toggle.setFailSet(true);
    const denied = await harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'file-ops' });
    expect(denied.success).toBe(false);
    if (denied.success) return;
    expect(denied.error).toContain('写入本地 115 请求闸门状态失败');
    expect(denied.reason).toBe('storage-error');

    // 失败时状态未落盘：恢复后第一次请求仍可放行
    toggle.setFailSet(false);
    const allowed = decisionOf(await harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'file-ops' }));
    expect(allowed.allowed).toBe(true);
  });

  it('G-11 reserve 后进程被杀未 report：租约 TTL 后恢复；已用预算不重复扣；重复 report 幂等', async () => {
    const harness = createHarness();
    const first = await harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'file-ops' });
    const firstLease = leaseOf(first);
    harness.advance(30 * MIN + 1);
    const second = decisionOf(await harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'file-ops' }));
    expect(second.allowed).toBe(true);
    // 已用预算只计两次（未回报的第一次 + 第二次），不会因租约过期重复扣
    let status = statusOf(await harness.service.status({ accountKey: ACCOUNT_A }));
    expect(status.buckets['file-ops'].dayUsed).toBe(2);

    // 过期许可回报被拒绝且状态不变
    const late = await harness.service.report({ accountKey: ACCOUNT_A, bucket: 'file-ops', leaseId: firstLease, ok: true });
    expect(late.success).toBe(false);
    if (late.success) return;
    expect(late.reason).toBe('lease-expired');
    status = statusOf(await harness.service.status({ accountKey: ACCOUNT_A }));
    expect(status.buckets['file-ops'].dayUsed).toBe(2);

    // 有效许可重复回报：第二次幂等
    const secondLease = second.leaseId;
    if (!secondLease) throw new Error('第二个许可缺少 leaseId');
    const okFirst = reportDecisionOf(await harness.service.report({ accountKey: ACCOUNT_A, bucket: 'file-ops', leaseId: secondLease, ok: true }));
    expect(okFirst.applied).toBe(true);
    const okDup = reportDecisionOf(await harness.service.report({ accountKey: ACCOUNT_A, bucket: 'file-ops', leaseId: secondLease, ok: true }));
    expect(okDup.idempotent).toBe(true);
    expect(okDup.applied).toBe(false);
  });

  it('G-11 探测许可租约 TTL 后可恢复（跨 Service Worker 重启：新 service 读同一 storage）', async () => {
    const harness = createHarness();
    const { cooldownUntil } = await setupAccountCooldown(harness.service, ACCOUNT_A);
    harness.setNow(cooldownUntil);
    const probe = decisionOf(await harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'media-scan' }));
    expect(probe.allowed).toBe(true);
    expect(probe.probe).toBe(true);
    // 模拟 SW 重启：新 service 读同一 storage
    const restarted = createHarness({ storageArea: harness.memory, start: cooldownUntil + DRIVE115_GATE_PROBE_LEASE_TTL_MS + 1 });
    const freshProbe = decisionOf(await restarted.service.reserve({ accountKey: ACCOUNT_A, bucket: 'media-scan' }));
    expect(freshProbe.allowed).toBe(true);
    expect(freshProbe.probe).toBe(true);
  });

  it('G-12 STATUS 返回冷却原因、剩余秒数与桶余量；非法/缺失账号给出可读错误', async () => {
    const harness = createHarness();
    const { cooldownUntil } = await setupAccountCooldown(harness.service, ACCOUNT_A);
    harness.setNow(BASE_NOW + 10 * MIN);
    const status = statusOf(await harness.service.status({ accountKey: ACCOUNT_A }));
    expect(status.cooldownUntil).toBe(cooldownUntil);
    expect(status.cooldownReason).toBe('770004');
    expect(status.cooldownRemainingMs).toBe(cooldownUntil - (BASE_NOW + 10 * MIN));
    expect(status.cooldownRemainingMs).toBeGreaterThan(0);
    expect(status.buckets['file-ops'].dayUsed).toBe(1);
    expect(status.buckets['file-ops'].dayRemaining).toBe(1999);

    // 空账号（合法键但从未请求）：返回空态，不写脏行
    const emptyStatus = statusOf(await harness.service.status({ accountKey: ACCOUNT_B }));
    expect(emptyStatus.cooldownUntil).toBe(0);
    expect(emptyStatus.buckets['file-ops'].dayUsed).toBe(0);
    const storageBefore = JSON.stringify(harness.memory.readStorage());
    const missing = await harness.service.status({});
    expect(missing.success).toBe(false);
    const invalid = await harness.service.status({ accountKey: 'app:0' });
    expect(invalid.success).toBe(false);
    expect(JSON.stringify(harness.memory.readStorage())).toBe(storageBefore);
  });

  it('reserve/report 参数校验：缺账号、非法桶、非法 lease/结果标识直接拒绝', async () => {
    const harness = createHarness();
    for (const input of [
      { accountKey: '', bucket: 'file-ops' },
      { accountKey: 'app:0', bucket: 'file-ops' },
      { accountKey: ACCOUNT_A, bucket: 'nope' },
    ]) {
      const res = await harness.service.reserve(input);
      expect(res.success).toBe(false);
    }
    const reserved = await harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'file-ops' });
    const leaseId = leaseOf(reserved);
    expect((await harness.service.report({ accountKey: ACCOUNT_A, bucket: 'file-ops', leaseId: '', ok: true })).success).toBe(false);
    expect((await harness.service.report({ accountKey: ACCOUNT_A, bucket: 'file-ops', leaseId, ok: 'yes' as unknown as boolean })).success).toBe(false);
    expect((await harness.service.report({ accountKey: ACCOUNT_A, bucket: 'nope', leaseId, ok: true })).success).toBe(false);
    expect((await harness.service.report({ accountKey: ACCOUNT_A, bucket: 'file-ops', leaseId, ok: true, code: 'abc' })).success).toBe(false);
    expect((await harness.service.report({ accountKey: ACCOUNT_A, bucket: 'file-ops', leaseId, ok: true, kind: 'bogus' as never })).success).toBe(false);
  });
});

describe('可选 Cloud 端口（E4 注入接口）', () => {
  function fakeCloud(overrides: Partial<Drive115GateCloudPort> = {}): Drive115GateCloudPort {
    return {
      reserve: vi.fn(async () => null),
      report: vi.fn(async () => undefined),
      status: vi.fn(async () => null),
      merge: vi.fn(async () => null),
      ...overrides,
    };
  }

  it('Cloud 允许：返回 Cloud leaseId，本地镜像许可也消耗；report 同步 Cloud 与本地', async () => {
    const cloudReserve = vi.fn(async (): Promise<Drive115GateReserveDecision> => ({
      allowed: true,
      reason: 'allowed',
      leaseId: 'cloud-lease-1',
      retryAt: 0,
      nextAllowedAt: BASE_NOW + 500,
      cooldownUntil: 0,
      cooldownStreak: 0,
      now: BASE_NOW,
    }));
    const cloudReport = vi.fn(async () => undefined);
    const cloud = fakeCloud({ reserve: cloudReserve, report: cloudReport });
    const harness = createHarness({ cloud });

    const reserved = decisionOf(await harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'file-ops', client: 'dashboard' }));
    expect(reserved.allowed).toBe(true);
    expect(reserved.source).toBe('cloud');
    expect(reserved.leaseId).toBe('cloud-lease-1');
    expect(cloudReserve).toHaveBeenCalledWith({ accountKey: ACCOUNT_A, bucket: 'file-ops', client: 'dashboard' });
    const localStatus = statusOf(await harness.service.status({ accountKey: ACCOUNT_A }));
    expect(localStatus.buckets['file-ops'].dayUsed).toBe(1);

    const reported = reportDecisionOf(
      await harness.service.report({ accountKey: ACCOUNT_A, bucket: 'file-ops', leaseId: 'cloud-lease-1', ok: false, code: 770004 }),
    );
    expect(reported.source).toBe('local+cloud');
    expect(reported.outcomeKind).toBe('account-limit');
    expect(reported.status.cooldownUntil).toBe(BASE_NOW + 1 * HOUR);
    expect(cloudReport).toHaveBeenCalledTimes(1);
    expect(cloudReport).toHaveBeenCalledWith(expect.objectContaining({
      accountKey: ACCOUNT_A,
      bucket: 'file-ops',
      leaseId: 'cloud-lease-1',
      ok: false,
      code: '770004',
    }));

    // 重复 report 同一个 Cloud lease：幂等，不再打 Cloud
    const duplicate = reportDecisionOf(
      await harness.service.report({ accountKey: ACCOUNT_A, bucket: 'file-ops', leaseId: 'cloud-lease-1', ok: false, code: 770004 }),
    );
    expect(duplicate.idempotent).toBe(true);
    expect(duplicate.applied).toBe(false);
    expect(cloudReport).toHaveBeenCalledTimes(1);

    // 本地账号冷却已生效：Cloud 不可达时回退本地也被拒（冷却不丢）
    cloudReserve.mockRejectedValueOnce(new Error('cloud timeout'));
    const fallback = decisionOf(await harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'media-scan' }));
    expect(fallback.allowed).toBe(false);
    expect(fallback.reason).toBe('770004-cooldown');
  });

  it('Cloud 不可达/返回 null：回退本地闸门，不阻断用户', async () => {
    const cloudReserve = vi.fn(async () => null);
    const cloud = fakeCloud({ reserve: cloudReserve });
    const harness = createHarness({ cloud });
    const reserved = decisionOf(await harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'file-ops' }));
    expect(reserved.allowed).toBe(true);
    expect(reserved.source).toBe('local');
    expect(cloudReserve).toHaveBeenCalledTimes(1);

    cloudReserve.mockRejectedValueOnce(new Error('network down'));
    harness.advance(1000);
    const fallback = decisionOf(await harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'media-scan' }));
    expect(fallback.allowed).toBe(true);
    expect(fallback.source).toBe('local');
    expect(harness.logs.some((entry) => entry.message.includes('回退本地闸门'))).toBe(true);
  });

  it('Cloud 拒绝 770004 冷却：本地合并冷却并拒绝；恢复后 Cloud 不可达仍遵守本地冷却', async () => {
    const cloudReserve = vi.fn(async (): Promise<Drive115GateReserveDecision> => ({
      allowed: false,
      reason: '770004-cooldown',
      retryAt: BASE_NOW + 2 * HOUR,
      cooldownUntil: BASE_NOW + 2 * HOUR,
      cooldownStreak: 2,
      cooldownReason: '770004',
      now: BASE_NOW,
    }));
    const cloud = fakeCloud({ reserve: cloudReserve });
    const harness = createHarness({ cloud });
    const denied = decisionOf(await harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'file-ops' }));
    expect(denied.allowed).toBe(false);
    expect(denied.reason).toBe('770004-cooldown');
    expect(denied.source).toBe('cloud');
    expect(denied.retryAt).toBe(BASE_NOW + 2 * HOUR);
    expect(denied.cooldownUntil).toBe(BASE_NOW + 2 * HOUR);
    expect(denied.cooldownStreak).toBe(2);

    cloudReserve.mockRejectedValueOnce(new Error('cloud lost'));
    const local = decisionOf(await harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'media-scan' }));
    expect(local.allowed).toBe(false);
    expect(local.reason).toBe('770004-cooldown');
    expect(local.retryAt).toBe(BASE_NOW + 2 * HOUR);
  });

  it('Cloud 允许但本地更严格（本地冷却/桶预算）时本地拒绝，Cloud 决策不让本地放行', async () => {
    const harness = createHarness();
    await setupAccountCooldown(harness.service, ACCOUNT_A);
    const cloudReserve = vi.fn(async (): Promise<Drive115GateReserveDecision> => ({
      allowed: true,
      reason: 'allowed',
      leaseId: 'cloud-lease-lax',
      retryAt: 0,
      cooldownUntil: 0,
      cooldownStreak: 0,
      now: BASE_NOW,
    }));
    harness.service.setCloudPort(fakeCloud({ reserve: cloudReserve }));
    harness.advance(1000);
    const result = decisionOf(await harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'file-ops' }));
    expect(result.allowed).toBe(false);
    expect(result.reason).toBe('770004-cooldown');
    expect(result.source).toBe('local');
  });

  it('Cloud report 失败：本地状态仍更新，返回结果不报错；status 合并 Cloud 冷却并回写本地', async () => {
    const cloudReport = vi.fn(async () => { throw new Error('report timeout'); });
    const cloudStatus = vi.fn(async () => ({
      cooldownUntil: BASE_NOW + 5 * HOUR,
      cooldownStreak: 3,
      cooldownReason: '770004',
      buckets: { 'file-ops': { retryAt: BASE_NOW + 5 * HOUR, dayUsed: 4, dayBudget: 50 } },
      now: BASE_NOW,
    }));
    const cloudReserve = vi.fn(async (): Promise<Drive115GateReserveDecision> => ({
      allowed: true, reason: 'allowed', leaseId: 'cloud-lease-2', retryAt: 0, cooldownUntil: 0, cooldownStreak: 0, now: BASE_NOW,
    }));
    const cloud = fakeCloud({ reserve: cloudReserve, report: cloudReport, status: cloudStatus });
    const harness = createHarness({ cloud });
    const reserved = decisionOf(await harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'file-ops' }));
    expect(reserved.allowed).toBe(true);
    const reported = reportDecisionOf(
      await harness.service.report({ accountKey: ACCOUNT_A, bucket: 'file-ops', leaseId: 'cloud-lease-2', ok: true }),
    );
    expect(reported.outcomeKind).toBe('success');
    expect(reported.applied).toBe(true);
    expect(cloudReport).toHaveBeenCalledTimes(1);
    expect(harness.logs.some((entry) => entry.message.includes('Cloud 回报失败'))).toBe(true);

    const status = statusOf(await harness.service.status({ accountKey: ACCOUNT_A }));
    expect(status.cooldownUntil).toBe(BASE_NOW + 5 * HOUR);
    expect(status.cooldownStreak).toBe(3);
    expect(status.buckets['file-ops'].dayUsed).toBe(4);
    expect(status.buckets['file-ops'].dayBudget).toBe(50);
    // Cloud 状态已保守合并回本地存储
    const stored = harness.memory.readStorage()[DRIVE115_GATE_STORAGE_KEY] as { accounts: Record<string, Drive115GateState> };
    expect(stored.accounts[ACCOUNT_A].cooldownUntil).toBe(BASE_NOW + 5 * HOUR);
    expect(stored.accounts[ACCOUNT_A].buckets['file-ops'].dayUsed).toBe(4);

    // 之后 Cloud 不可达，本地仍保持 Cloud 的冷却
    cloudStatus.mockRejectedValueOnce(new Error('down'));
    const localOnly = statusOf(await harness.service.status({ accountKey: ACCOUNT_A }));
    expect(localOnly.cooldownUntil).toBe(BASE_NOW + 5 * HOUR);
  });

  it('merge 消息：本地保守合并 + 已连 Cloud 时把合并结果推给 Cloud', async () => {
    const cloudMerge = vi.fn(async () => null);
    const cloudStatus = vi.fn(async () => null);
    const cloud = fakeCloud({ merge: cloudMerge, status: cloudStatus });
    const harness = createHarness({ cloud });
    await setupAccountCooldown(harness.service, ACCOUNT_A);
    const localStatus = statusOf(await harness.service.status({ accountKey: ACCOUNT_A }));
    const localCooldown = localStatus.cooldownUntil;

    cloudStatus.mockClear();
    const incoming = {
      cooldownUntil: BASE_NOW + 3 * HOUR,
      cooldownStreak: 2,
      cooldownReason: '770004',
      buckets: { 'file-ops': { retryAt: BASE_NOW + 3 * HOUR, dayUsed: 5, dayBudget: 10 } },
    };
    const merged = mergeStatusOf(await harness.service.merge({ accountKey: ACCOUNT_A, state: incoming, client: 'dashboard' }));
    expect(merged.cooldownUntil).toBe(BASE_NOW + 3 * HOUR);
    expect(merged.cooldownStreak).toBe(2);
    expect(merged.buckets['file-ops'].dayUsed).toBe(5);
    expect(merged.buckets['file-ops'].dayBudget).toBe(10);
    expect(cloudStatus).not.toHaveBeenCalled();
    expect(cloudMerge).toHaveBeenCalledTimes(1);
    const mergeArg = cloudMerge.mock.calls[0]?.[0] as { accountKey: string; state: { cooldownUntil?: number } } | undefined;
    expect(mergeArg?.accountKey).toBe(ACCOUNT_A);
    expect(mergeArg?.state.cooldownUntil).toBe(BASE_NOW + 3 * HOUR);

    // 不允许缩短本地冷却
    const shorter = mergeStatusOf(await harness.service.merge({
      accountKey: ACCOUNT_A,
      state: { cooldownUntil: BASE_NOW + 1 * HOUR, cooldownStreak: 1 },
    }));
    expect(shorter.cooldownUntil).toBe(BASE_NOW + 3 * HOUR);
    expect(shorter.cooldownStreak).toBe(2);
    expect(shorter.cooldownUntil).toBeGreaterThan(localCooldown);

    // 非法快照被拒
    expect((await harness.service.merge({ accountKey: ACCOUNT_A, state: 'bad' as never })).success).toBe(false);
    expect((await harness.service.merge({ accountKey: 'app:0', state: incoming })).success).toBe(false);
  });

  it('Cloud 许可在本地镜像租约过期后仍可直接回报 Cloud，不阻塞', async () => {
    const cloudReport = vi.fn(async () => undefined);
    const cloudReserve = vi.fn(async (): Promise<Drive115GateReserveDecision> => ({
      allowed: true, reason: 'allowed', leaseId: 'cloud-lease-exp', retryAt: 0, cooldownUntil: 0, cooldownStreak: 0, now: BASE_NOW,
    }));
    const cloud = fakeCloud({ reserve: cloudReserve, report: cloudReport });
    const harness = createHarness({ cloud });
    const reserved = decisionOf(await harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'file-ops' }));
    expect(reserved.leaseId).toBe('cloud-lease-exp');
    harness.advance(30 * MIN + 1);
    const reported = reportDecisionOf(
      await harness.service.report({ accountKey: ACCOUNT_A, bucket: 'file-ops', leaseId: 'cloud-lease-exp', ok: true }),
    );
    expect(reported.accepted).toBe(true);
    expect(reported.applied).toBe(false);
    expect(reported.source).toBe('cloud');
    expect(cloudReport).toHaveBeenCalledTimes(1);
  });

  it('SW 重启丢失内存映射后：Cloud 许可报告仍回退回报 Cloud', async () => {
    const cloudReport = vi.fn(async () => undefined);
    const cloudReserve = vi.fn(async (): Promise<Drive115GateReserveDecision> => ({
      allowed: true, reason: 'allowed', leaseId: 'cloud-lease-restart', retryAt: 0, cooldownUntil: 0, cooldownStreak: 0, now: BASE_NOW,
    }));
    const cloud = fakeCloud({ reserve: cloudReserve, report: cloudReport });
    const harness = createHarness({ cloud });
    const reserved = decisionOf(await harness.service.reserve({ accountKey: ACCOUNT_A, bucket: 'file-ops' }));
    expect(reserved.leaseId).toBe('cloud-lease-restart');
    const restarted = createHarness({
      storageArea: harness.memory,
      cloud: fakeCloud({ reserve: cloudReserve, report: cloudReport }),
      start: BASE_NOW + 1000,
    });
    const reported = reportDecisionOf(
      await restarted.service.report({ accountKey: ACCOUNT_A, bucket: 'file-ops', leaseId: 'cloud-lease-restart', ok: true }),
    );
    expect(reported.accepted).toBe(true);
    expect(reported.source).toBe('cloud');
    expect(cloudReport).toHaveBeenCalledTimes(1);
  });
});
