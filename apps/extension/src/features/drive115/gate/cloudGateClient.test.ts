/**
 * @file cloudGateClient.test.ts
 * @description I 组：扩展 Cloud 闸门客户端（reserve/report/status/merge、回退、缓存、服务器时间、outbox、与后台服务联合）
 *              全部使用假 API/内存 outbox，不依赖真实 Cloud。
 * @module features/drive115/gate
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SyncHttpError } from '@javdb/sync-client';
import {
  createDrive115GateCloudClient,
  type Drive115GateCloudApi,
  type Drive115GateCloudOutboxStorage,
} from './cloudGateClient';
import { createDrive115GateService } from './backgroundGateService';
import {
  createInMemoryDrive115GateStorageArea,
  createLocalGateStore,
} from './localGateStore';

const ACCOUNT = 'appA:42';
const PLACEHOLDER_ACCOUNT = 'appA:unknown';

function createClock(start = 1_000_000): {
  now: () => number;
  advance: (ms: number) => void;
} {
  let current = start;
  return {
    now: () => current,
    advance: (ms: number) => {
      current += ms;
    },
  };
}

function createOutboxStorage(): Drive115GateCloudOutboxStorage & { raw: () => unknown } {
  let value: unknown = null;
  return {
    async read(): Promise<unknown> {
      return value;
    },
    async write(next: unknown): Promise<void> {
      value = next;
    },
    raw: () => value,
  };
}

function createFakeApi(): {
  api: Drive115GateCloudApi;
  reserve: ReturnType<typeof vi.fn<Drive115GateCloudApi['drive115GateReserve']>>;
  report: ReturnType<typeof vi.fn<Drive115GateCloudApi['drive115GateReport']>>;
  status: ReturnType<typeof vi.fn<Drive115GateCloudApi['drive115GateStatus']>>;
  merge: ReturnType<typeof vi.fn<Drive115GateCloudApi['drive115GateMerge']>>;
} {
  const reserve = vi.fn<Drive115GateCloudApi['drive115GateReserve']>();
  const report = vi.fn<Drive115GateCloudApi['drive115GateReport']>();
  const status = vi.fn<Drive115GateCloudApi['drive115GateStatus']>();
  const merge = vi.fn<Drive115GateCloudApi['drive115GateMerge']>();
  return {
    api: {
      drive115GateReserve: reserve,
      drive115GateReport: report,
      drive115GateStatus: status,
      drive115GateMerge: merge,
    },
    reserve,
    report,
    status,
    merge,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('I 组：Cloud 闸门客户端 reserve/report', () => {
  it('I-01 reserve 成功：请求体按契约发送，决策字段映射到本地时钟域', async () => {
    const clock = createClock(1_000_000);
    const { api, reserve } = createFakeApi();
    reserve.mockResolvedValue({
      allowed: true,
      reason: 'allowed',
      leaseId: 'cloud-lease-1',
      nextAllowedAt: 1_100_000,
      now: 1_000_000,
    });
    const client = createDrive115GateCloudClient({
      api,
      now: clock.now,
      outboxStorage: createOutboxStorage(),
    });

    const decision = await client.reserve({
      accountKey: ACCOUNT,
      bucket: 'file-ops',
      client: 'dashboard 页面',
    });

    expect(reserve).toHaveBeenCalledTimes(1);
    const [body] = reserve.mock.calls[0];
    expect(body).toMatchObject({ accountKey: ACCOUNT, bucket: 'file-ops' });
    // C4 只接受 [A-Za-z0-9-_.:] 的 client 标识
    expect(typeof body.client).toBe('string');
    expect(body.client).toMatch(/^[A-Za-z0-9\-_.:]+$/);
    expect(decision).toEqual({
      allowed: true,
      reason: 'allowed',
      leaseId: 'cloud-lease-1',
      nextAllowedAt: 1_100_000,
      now: 1_000_000,
    });
  });

  it('I-02 Cloud 冷却拒绝：reason/retryAt/cooldownUntil/streak 透传并回写本地时钟域', async () => {
    const clock = createClock(2_000_000);
    const { api, reserve } = createFakeApi();
    // 服务器时钟比本地快 1,000,000ms：冷却 60 分钟 → 本地应仍是 60 分钟后
    reserve.mockResolvedValue({
      allowed: false,
      reason: '770004-cooldown',
      retryAt: 6_600_000,
      cooldownUntil: 6_600_000,
      cooldownStreak: 2,
      now: 3_000_000,
    });
    const client = createDrive115GateCloudClient({
      api,
      now: clock.now,
      outboxStorage: createOutboxStorage(),
    });

    const decision = await client.reserve({ accountKey: ACCOUNT, bucket: 'media-scan' });

    expect(decision).not.toBeNull();
    expect(decision?.allowed).toBe(false);
    expect(decision?.reason).toBe('770004-cooldown');
    expect(decision?.cooldownUntil).toBe(2_000_000 + 3_600_000);
    expect(decision?.retryAt).toBe(2_000_000 + 3_600_000);
    expect(decision?.cooldownStreak).toBe(2);
    expect(decision?.now).toBe(2_000_000);
    expect(client.getLastServerSkewMs()).toBe(1_000_000);
  });

  it('I-05 旧版 Cloud 404：返回 null 回退本地，缓存窗口内不再发请求', async () => {
    const clock = createClock(1_000_000);
    const { api, reserve } = createFakeApi();
    reserve.mockRejectedValueOnce(new SyncHttpError(404, 'not found'));
    reserve.mockResolvedValueOnce({ allowed: true, now: 1_000_000 });
    const client = createDrive115GateCloudClient({
      api,
      now: clock.now,
      outboxStorage: createOutboxStorage(),
    });

    await expect(client.reserve({ accountKey: ACCOUNT, bucket: 'file-ops' })).resolves.toBeNull();
    await expect(client.reserve({ accountKey: ACCOUNT, bucket: 'file-ops' })).resolves.toBeNull();
    expect(reserve).toHaveBeenCalledTimes(1);

    // 5 分钟缓存过后重新尝试（Cloud 升级后自动恢复）
    clock.advance(5 * 60 * 1000 + 1);
    const recovered = await client.reserve({ accountKey: ACCOUNT, bucket: 'file-ops' });
    expect(recovered?.allowed).toBe(true);
    expect(reserve).toHaveBeenCalledTimes(2);
  });

  it('I-05/I-06 401/403：返回 null 回退本地，不重试风暴（60 秒缓存）', async () => {
    for (const statusCode of [401, 403]) {
      const clock = createClock(1_000_000);
      const { api, reserve } = createFakeApi();
      reserve.mockRejectedValueOnce(new SyncHttpError(statusCode, 'denied'));
      reserve.mockResolvedValueOnce({ allowed: true, now: 1_000_000 });
      const client = createDrive115GateCloudClient({
        api,
        now: clock.now,
        outboxStorage: createOutboxStorage(),
      });

      await expect(client.reserve({ accountKey: ACCOUNT, bucket: 'file-ops' })).resolves.toBeNull();
      await expect(client.reserve({ accountKey: ACCOUNT, bucket: 'file-ops' })).resolves.toBeNull();
      expect(reserve).toHaveBeenCalledTimes(1);

      clock.advance(60 * 1000 + 1);
      const recovered = await client.reserve({ accountKey: ACCOUNT, bucket: 'file-ops' });
      expect(recovered?.allowed).toBe(true);
      expect(reserve).toHaveBeenCalledTimes(2);
    }
  });

  it('I-04 网络错误/5xx：返回 null 回退本地，短缓存后重试', async () => {
    const clock = createClock(1_000_000);
    const { api, reserve } = createFakeApi();
    reserve.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    reserve.mockRejectedValueOnce(new SyncHttpError(503, 'unavailable'));
    reserve.mockResolvedValueOnce({ allowed: true, now: 1_000_000 });
    const client = createDrive115GateCloudClient({
      api,
      now: clock.now,
      outboxStorage: createOutboxStorage(),
    });

    await expect(client.reserve({ accountKey: ACCOUNT, bucket: 'file-ops' })).resolves.toBeNull();
    await expect(client.reserve({ accountKey: ACCOUNT, bucket: 'file-ops' })).resolves.toBeNull();
    expect(reserve).toHaveBeenCalledTimes(1);

    clock.advance(5 * 1000 + 1);
    await expect(client.reserve({ accountKey: ACCOUNT, bucket: 'file-ops' })).resolves.toBeNull();
    expect(reserve).toHaveBeenCalledTimes(2);

    clock.advance(5 * 1000 + 1);
    const recovered = await client.reserve({ accountKey: ACCOUNT, bucket: 'file-ops' });
    expect(recovered?.allowed).toBe(true);
    expect(reserve).toHaveBeenCalledTimes(3);
  });

  it('I-04 超时：默认短超时返回 null（即使 transport 忽略 AbortSignal）', async () => {
    vi.useFakeTimers();
    const clock = createClock(1_000_000);
    const { api, reserve } = createFakeApi();
    reserve.mockImplementation(() => new Promise<never>(() => undefined));
    const client = createDrive115GateCloudClient({
      api,
      now: clock.now,
      timeoutMs: 1500,
      outboxStorage: createOutboxStorage(),
    });

    const pending = client.reserve({ accountKey: ACCOUNT, bucket: 'file-ops' });
    const raced = Promise.race([
      pending.then(() => 'settled'),
      Promise.resolve('pending'),
    ]);
    await expect(raced).resolves.toBe('pending');

    await vi.advanceTimersByTimeAsync(1500);
    await expect(pending).resolves.toBeNull();
  });

  it('占位账号（appId:unknown）不参与 Cloud 同步，不发任何请求', async () => {
    const clock = createClock(1_000_000);
    const { api, reserve, status, merge } = createFakeApi();
    const client = createDrive115GateCloudClient({
      api,
      now: clock.now,
      outboxStorage: createOutboxStorage(),
    });

    await expect(client.reserve({ accountKey: PLACEHOLDER_ACCOUNT, bucket: 'media-scan' })).resolves.toBeNull();
    await expect(client.status({ accountKey: PLACEHOLDER_ACCOUNT })).resolves.toBeNull();
    await expect(
      client.merge({ accountKey: PLACEHOLDER_ACCOUNT, state: { cooldownUntil: 2_000_000 } }),
    ).resolves.toBeNull();
    expect(reserve).not.toHaveBeenCalled();
    expect(status).not.toHaveBeenCalled();
    expect(merge).not.toHaveBeenCalled();
  });

  it('report：code 统一发数字字符串，不带 kind/client；成功不写 outbox', async () => {
    const clock = createClock(1_000_000);
    const { api, report } = createFakeApi();
    report.mockResolvedValue({ applied: true, now: 1_000_000 });
    const outbox = createOutboxStorage();
    const client = createDrive115GateCloudClient({
      api,
      now: clock.now,
      outboxStorage: outbox,
    });

    await client.report({
      accountKey: ACCOUNT,
      bucket: 'file-ops',
      leaseId: 'lease-1',
      ok: false,
      httpStatus: 200,
      code: 770004,
      kind: 'account-limit',
      client: 'background',
    });

    expect(report).toHaveBeenCalledTimes(1);
    expect(report.mock.calls[0][0]).toEqual({
      accountKey: ACCOUNT,
      bucket: 'file-ops',
      leaseId: 'lease-1',
      ok: false,
      httpStatus: 200,
      code: '770004',
    });
    expect(await client.getOutboxSize()).toBe(0);
    expect(await client.flushOutbox()).toBe(0);
  });

  it('report 5xx：失败进 outbox，flushOutbox 补报成功后清空（同一 lease 去重）', async () => {
    const clock = createClock(1_000_000);
    const { api, report } = createFakeApi();
    report.mockRejectedValueOnce(new SyncHttpError(503, 'unavailable'));
    report.mockResolvedValueOnce({ applied: true, now: 1_000_000 });
    const outbox = createOutboxStorage();
    const client = createDrive115GateCloudClient({
      api,
      now: clock.now,
      outboxStorage: outbox,
    });

    await expect(
      client.report({
        accountKey: ACCOUNT,
        bucket: 'file-ops',
        leaseId: 'lease-outbox-1',
        ok: false,
        code: '770004',
      }),
    ).rejects.toThrow();
    expect(await client.getOutboxSize()).toBe(1);

    // 同租约失败重复入队只保留一条
    await expect(
      client.report({
        accountKey: ACCOUNT,
        bucket: 'file-ops',
        leaseId: 'lease-outbox-1',
        ok: false,
        code: '770004',
      }),
    ).rejects.toThrow();
    expect(await client.getOutboxSize()).toBe(1);

    clock.advance(6 * 1000);
    const sent = await client.flushOutbox();
    expect(sent).toBe(1);
    expect(await client.getOutboxSize()).toBe(0);
    expect(report.mock.calls[report.mock.calls.length - 1][0]).toEqual({
      accountKey: ACCOUNT,
      bucket: 'file-ops',
      leaseId: 'lease-outbox-1',
      ok: false,
      code: '770004',
    });
  });

  it('report 404/409/410：不写 outbox，且不把 Cloud 闸门标记为整体不可用', async () => {
    const clock = createClock(1_000_000);
    const { api, report, reserve } = createFakeApi();
    report.mockRejectedValueOnce(new SyncHttpError(404, 'lease not found'));
    report.mockRejectedValueOnce(new SyncHttpError(409, 'bucket mismatch'));
    report.mockRejectedValueOnce(new SyncHttpError(410, 'lease expired'));
    reserve.mockResolvedValue({ allowed: true, now: 1_000_000 });
    const client = createDrive115GateCloudClient({
      api,
      now: clock.now,
      outboxStorage: createOutboxStorage(),
    });

    for (const leaseId of ['lease-404', 'lease-409', 'lease-410']) {
      await expect(
        client.report({ accountKey: ACCOUNT, bucket: 'file-ops', leaseId, ok: true }),
      ).rejects.toThrow();
    }
    expect(await client.getOutboxSize()).toBe(0);
    // report 404 不应把 reserve 一起挡掉（与旧版 Cloud 的整体 404 区分）
    const decision = await client.reserve({ accountKey: ACCOUNT, bucket: 'file-ops' });
    expect(decision?.allowed).toBe(true);
    expect(reserve).toHaveBeenCalledTimes(1);
  });
});

describe('I 组：Cloud 状态/合并与服务器时钟', () => {
  it('I-08 status：用响应 now/cooldownRemainingMs 换算剩余时间，本地时钟偏差不缩短冷却', async () => {
    const clock = createClock(5_000_000);
    const { api, status } = createFakeApi();
    status.mockResolvedValue({
      accountKey: ACCOUNT,
      now: 7_000_000,
      cooldownUntil: 10_600_000,
      cooldownRemainingMs: 3_600_000,
      cooldownStreak: 1,
      cooldownReason: '770004',
      probeInFlightUntil: 0,
      buckets: {
        'media-scan': {
          bucket: 'media-scan',
          nextAllowedAt: 7_500_000,
          day: '2026-01-02',
          dayUsed: 3,
          dayBudget: 2000,
          remaining: 1997,
          minIntervalMs: 5000,
          failures: 0,
          retryAt: 0,
          lastCode: '',
          updatedAt: 7_000_001,
        },
      },
      updatedAt: 7_000_001,
    });
    const client = createDrive115GateCloudClient({
      api,
      now: clock.now,
      outboxStorage: createOutboxStorage(),
    });

    const snapshot = await client.status({ accountKey: ACCOUNT });

    expect(snapshot).not.toBeNull();
    expect(snapshot?.now).toBe(5_000_000);
    // 服务器剩余 60 分钟 → 本地仍是 60 分钟后（本地时钟比服务器慢 2,000,000ms）
    expect(snapshot?.cooldownUntil).toBe(5_000_000 + 3_600_000);
    expect(snapshot?.cooldownStreak).toBe(1);
    expect(snapshot?.cooldownReason).toBe('770004');
    expect(snapshot?.buckets?.['media-scan']).toMatchObject({
      nextAllowedAt: 5_500_000,
      day: '2026-01-02',
      dayUsed: 3,
      dayBudget: 2000,
      minIntervalMs: 5000,
      failures: 0,
      updatedAt: 5_000_001,
    });
    expect(snapshot?.probeInFlightUntil).toBe(0);
  });

  it('I-07 merge：本地冷却/桶退避换算到服务器时钟域并按 Cloud 校验范围收紧', async () => {
    const base = Date.UTC(2026, 0, 2, 0, 0, 0);
    const clock = createClock(base);
    const { api, status, merge } = createFakeApi();
    status.mockResolvedValue({
      accountKey: ACCOUNT,
      now: base + 2_000_000,
      cooldownUntil: 0,
      cooldownStreak: 0,
      buckets: {},
      updatedAt: base + 2_000_000,
    });
    merge.mockResolvedValue({
      accountKey: ACCOUNT,
      now: base + 2_000_000,
      cooldownUntil: base + 5_600_000,
      cooldownRemainingMs: 3_600_000,
      cooldownStreak: 2,
      cooldownReason: '770004',
      buckets: {},
      updatedAt: base + 2_000_000,
    });
    const client = createDrive115GateCloudClient({
      api,
      now: clock.now,
      outboxStorage: createOutboxStorage(),
    });

    // 先拉一次状态，拿到服务器时钟偏移（+2,000,000ms）
    await client.status({ accountKey: ACCOUNT });

    const snapshot = await client.merge({
      accountKey: ACCOUNT,
      state: {
        cooldownUntil: base + 3_600_000,
        cooldownStreak: 2,
        cooldownReason: '770004',
        buckets: {
          'media-scan': {
            retryAt: base + 400_000,
            nextAllowedAt: base + 100_000,
            day: '2026-01-02',
            dayUsed: 4,
            dayBudget: 2000,
            minIntervalMs: 500,
            failures: 3,
          },
        },
      },
    });

    expect(merge).toHaveBeenCalledTimes(1);
    const [body] = merge.mock.calls[0];
    expect(body.accountKey).toBe(ACCOUNT);
    expect(body.state).toEqual({
      cooldownUntil: base + 5_600_000,
      cooldownStreak: 2,
      cooldownReason: '770004',
      buckets: {
        'media-scan': {
          retryAt: base + 2_400_000,
          nextAllowedAt: base + 2_100_000,
          day: '2026-01-02',
          dayUsed: 4,
          dayBudget: 2000,
          minIntervalMs: 1000,
          failures: 3,
        },
      },
    });
    // 不回传 probe/leases 字段（C4 严格解码会拒绝）
    expect(JSON.stringify(body)).not.toContain('probeInFlightUntil');
    expect(JSON.stringify(body)).not.toContain('leases');
    // 响应状态换算回本地时钟域
    expect(snapshot?.cooldownUntil).toBe(base + 3_600_000);
    expect(snapshot?.cooldownStreak).toBe(2);
    expect(snapshot?.cooldownReason).toBe('770004');
  });

  it('status/merge 响应包裹在 status/data 下也能解析；空/错误响应返回 null 不抛错', async () => {
    const clock = createClock(1_000_000);
    const { api, status } = createFakeApi();
    status.mockResolvedValueOnce({
      status: {
        accountKey: ACCOUNT,
        now: 1_000_000,
        cooldownUntil: 0,
        cooldownStreak: 0,
        buckets: {},
        updatedAt: 1_000_000,
      },
    } as never);
    status.mockResolvedValueOnce({ message: 'unexpected' } as never);
    const client = createDrive115GateCloudClient({
      api,
      now: clock.now,
      outboxStorage: createOutboxStorage(),
    });

    const wrapped = await client.status({ accountKey: ACCOUNT });
    expect(wrapped?.now).toBe(1_000_000);
    expect(wrapped?.cooldownUntil).toBe(0);
    await expect(client.status({ accountKey: ACCOUNT })).resolves.toBeNull();
  });
});

describe('I 组：与后台闸门服务联合（假 API + 内存本地 store）', () => {
  function createHarness(clock: ReturnType<typeof createClock>) {
    const fake = createFakeApi();
    const outbox = createOutboxStorage();
    const client = createDrive115GateCloudClient({
      api: fake.api,
      now: clock.now,
      outboxStorage: outbox,
    });
    const storageArea = createInMemoryDrive115GateStorageArea();
    const store = createLocalGateStore({ storageArea, now: clock.now });
    const service = createDrive115GateService({ store, cloud: client, now: clock.now });
    return { ...fake, outbox, client, store, service };
  }

  it('I-01 已连 Cloud：Cloud 授予许可 → 请求 → report 同时更新 Cloud 与本地', async () => {
    const clock = createClock(1_000_000);
    const harness = createHarness(clock);
    harness.reserve.mockResolvedValue({
      allowed: true,
      leaseId: 'cloud-lease-1',
      nextAllowedAt: 1_000_500,
      now: 1_000_000,
    });
    harness.report.mockResolvedValue({ applied: true, now: 1_000_000 });

    const reserved = await harness.service.reserve({ accountKey: ACCOUNT, bucket: 'file-ops' });
    expect(reserved.success).toBe(true);
    if (reserved.success) {
      expect(reserved.decision.allowed).toBe(true);
      expect(reserved.decision.source).toBe('cloud');
      expect(reserved.decision.leaseId).toBe('cloud-lease-1');
    }

    const reported = await harness.service.report({
      accountKey: ACCOUNT,
      bucket: 'file-ops',
      leaseId: 'cloud-lease-1',
      ok: true,
      httpStatus: 200,
    });
    expect(reported.success).toBe(true);
    if (reported.success) {
      expect(reported.decision.source).toBe('local+cloud');
    }
    expect(harness.report).toHaveBeenCalledTimes(1);
    expect(harness.report.mock.calls[0][0]).toMatchObject({
      accountKey: ACCOUNT,
      bucket: 'file-ops',
      leaseId: 'cloud-lease-1',
      ok: true,
      httpStatus: 200,
    });

    const status = await harness.service.status({ accountKey: ACCOUNT });
    expect(status.success).toBe(true);
    if (status.success) {
      expect(status.status.buckets['file-ops']?.dayUsed).toBe(1);
      expect(status.status.buckets['file-ops']?.failures).toBe(0);
    }
  });

  it('I-03 收到 770004 → 上报 Cloud（leaseId+code）并写本地账号冷却；后续请求被拒', async () => {
    const clock = createClock(1_000_000);
    const harness = createHarness(clock);
    harness.reserve.mockResolvedValue({
      allowed: true,
      leaseId: 'cloud-lease-770004',
      nextAllowedAt: 1_000_500,
      now: 1_000_000,
    });
    harness.report.mockResolvedValue({ applied: true, now: 1_000_000 });

    const reserved = await harness.service.reserve({ accountKey: ACCOUNT, bucket: 'media-scan' });
    expect(reserved.success && reserved.decision.allowed).toBe(true);
    const reported = await harness.service.report({
      accountKey: ACCOUNT,
      bucket: 'media-scan',
      leaseId: 'cloud-lease-770004',
      ok: false,
      httpStatus: 200,
      code: '770004',
    });
    expect(reported.success).toBe(true);
    expect(harness.report).toHaveBeenCalledTimes(1);
    expect(harness.report.mock.calls[0][0]).toMatchObject({
      leaseId: 'cloud-lease-770004',
      ok: false,
      code: '770004',
    });

    // Cloud 下一次返回拒绝（模拟 Cloud 已记冷却）；本地也已落冷却
    harness.reserve.mockResolvedValue({
      allowed: false,
      reason: '770004-cooldown',
      retryAt: 1_000_000 + 3_600_000,
      cooldownUntil: 1_000_000 + 3_600_000,
      cooldownStreak: 1,
      now: 1_000_000,
    });
    const denied = await harness.service.reserve({ accountKey: ACCOUNT, bucket: 'file-ops' });
    expect(denied.success).toBe(true);
    if (denied.success) {
      expect(denied.decision.allowed).toBe(false);
      expect(denied.decision.reason).toBe('770004-cooldown');
    }
  });

  it('I-04 Cloud 不可达：回退本地闸门放行，不阻断用户', async () => {
    const clock = createClock(1_000_000);
    const harness = createHarness(clock);
    harness.reserve.mockRejectedValue(new TypeError('Failed to fetch'));

    const reserved = await harness.service.reserve({ accountKey: ACCOUNT, bucket: 'file-ops' });
    expect(reserved.success).toBe(true);
    if (reserved.success) {
      expect(reserved.decision.allowed).toBe(true);
      expect(reserved.decision.source).toBe('local');
    }
    const reported = await harness.service.report({
      accountKey: ACCOUNT,
      bucket: 'file-ops',
      leaseId: reserved.success ? reserved.decision.leaseId ?? '' : '',
      ok: true,
      httpStatus: 200,
    });
    // 本地许可只更新本地，不打 Cloud
    expect(reported.success).toBe(true);
    expect(harness.report).not.toHaveBeenCalled();
  });

  it('I-07 合并冲突：本地更长的 770004 冷却不被 Cloud 较短冷却缩短', async () => {
    const clock = createClock(1_000_000);
    const harness = createHarness(clock);
    // 先离线（Cloud 不可达）拿到本地许可并命中 770004 → 本地冷却 60 分钟
    harness.reserve.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const reserved = await harness.service.reserve({ accountKey: ACCOUNT, bucket: 'media-scan' });
    expect(reserved.success && reserved.decision.allowed).toBe(true);
    const leaseId = reserved.success ? reserved.decision.leaseId ?? '' : '';
    const reported = await harness.service.report({
      accountKey: ACCOUNT,
      bucket: 'media-scan',
      leaseId,
      ok: false,
      httpStatus: 200,
      code: '770004',
    });
    expect(reported.success).toBe(true);
    if (reported.success) {
      expect(reported.decision.status.cooldownRemainingMs).toBeGreaterThanOrEqual(3_599_000);
    }

    // Cloud 恢复，但它的冷却只有 10 分钟（比本地短）
    harness.status.mockResolvedValue({
      accountKey: ACCOUNT,
      now: 1_000_000,
      cooldownUntil: 1_000_000 + 600_000,
      cooldownRemainingMs: 600_000,
      cooldownStreak: 1,
      cooldownReason: '770004',
      buckets: {
        'media-scan': {
          bucket: 'media-scan',
          nextAllowedAt: 0,
          day: '2026-01-02',
          dayUsed: 0,
          dayBudget: 2000,
          remaining: 2000,
          minIntervalMs: 5000,
          failures: 0,
          retryAt: 0,
          updatedAt: 1_000_000,
        },
      },
      updatedAt: 1_000_000,
    });
    const status = await harness.service.status({ accountKey: ACCOUNT });
    expect(status.success).toBe(true);
    if (status.success) {
      expect(status.status.cooldownRemainingMs).toBeGreaterThanOrEqual(3_599_000);
      expect(status.status.cooldownUntil).toBe(1_000_000 + 3_600_000);
    }
  });

  it('I-08 服务器时钟偏移：后台服务决策与状态剩余时间按响应 now 计算，不提前解除冷却', async () => {
    const clock = createClock(1_000_000);
    const harness = createHarness(clock);
    // 服务器时钟比本地快 2,000,000ms；冷却 60 分钟后
    harness.reserve.mockResolvedValue({
      allowed: false,
      reason: '770004-cooldown',
      retryAt: 6_600_000,
      cooldownUntil: 6_600_000,
      cooldownStreak: 1,
      now: 3_000_000,
    });

    const reserved = await harness.service.reserve({ accountKey: ACCOUNT, bucket: 'media-scan' });
    expect(reserved.success).toBe(true);
    if (reserved.success) {
      expect(reserved.decision.allowed).toBe(false);
      expect(reserved.decision.retryAt).toBe(1_000_000 + 3_600_000);
      expect(reserved.decision.cooldownUntil).toBe(1_000_000 + 3_600_000);
    }

    harness.status.mockResolvedValue({
      accountKey: ACCOUNT,
      now: 3_000_000,
      cooldownUntil: 6_600_000,
      cooldownRemainingMs: 3_600_000,
      cooldownStreak: 1,
      cooldownReason: '770004',
      buckets: {},
      updatedAt: 3_000_000,
    });
    const status = await harness.service.status({ accountKey: ACCOUNT });
    expect(status.success).toBe(true);
    if (status.success) {
      expect(status.status.cooldownRemainingMs).toBe(3_600_000);
      expect(status.status.cooldownUntil).toBe(1_000_000 + 3_600_000);
    }
  });

  it('C4 额外桶级拒绝原因（rate-limited/provider-failure/auth-refresh-throttle）：回写本地退避，Cloud 离线时仍拒绝', async () => {
    const cases: Array<{ reason: string; bucket: 'file-ops' | 'download-playback' | 'auth-refresh' }> = [
      { reason: 'rate-limited', bucket: 'download-playback' },
      { reason: 'provider-failure', bucket: 'file-ops' },
      { reason: 'auth-refresh-throttle', bucket: 'auth-refresh' },
    ];
    for (const item of cases) {
      const clock = createClock(1_000_000);
      const harness = createHarness(clock);
      harness.reserve.mockResolvedValueOnce({
        allowed: false,
        reason: item.reason,
        retryAt: 1_000_000 + 600_000,
        nextAllowedAt: 1_000_000 + 300_000,
        now: 1_000_000,
      });

      const denied = await harness.service.reserve({ accountKey: ACCOUNT, bucket: item.bucket });
      expect(denied.success && denied.decision.allowed).toBe(false);
      if (denied.success) {
        expect(denied.decision.reason).toBe(item.reason);
        expect(denied.decision.retryAt).toBe(1_000_000 + 600_000);
      }

      // Cloud 随后不可达：本地已保留桶退避，不得放行
      harness.reserve.mockRejectedValue(new TypeError('Failed to fetch'));
      const after = await harness.service.reserve({ accountKey: ACCOUNT, bucket: item.bucket });
      expect(after.success).toBe(true);
      if (after.success) {
        expect(after.decision.allowed).toBe(false);
        expect(after.decision.source).toBe('local');
        expect(after.decision.retryAt).toBe(1_000_000 + 600_000);
      }
    }
  });
});
