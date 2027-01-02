import { describe, expect, it } from 'vitest';
import { STORAGE_KEYS } from '../../../utils/config';
import { createEmptyGateState, type Drive115GateState } from './gateModel';
import {
  DRIVE115_GATE_STORAGE_KEY,
  DRIVE115_GATE_STORAGE_VERSION,
  createInMemoryDrive115GateStorageArea,
  createLocalGateStore,
  type Drive115GateStorageArea,
} from './localGateStore';

const ACCOUNT_A = 'appA:111';
const ACCOUNT_B = 'appB:222';
const NOW = Date.UTC(2027, 0, 1, 10, 0, 0);

function stateFor(accountKey: string, cooldownUntil = 0): Drive115GateState {
  return {
    ...createEmptyGateState(accountKey),
    cooldownUntil,
    cooldownStreak: cooldownUntil > 0 ? 1 : 0,
    cooldownReason: cooldownUntil > 0 ? '770004' : '',
    updatedAt: NOW,
  };
}

function createToggleArea(initial: Record<string, unknown> = {}) {
  const memory = createInMemoryDrive115GateStorageArea(initial);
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
    failGet(value: boolean) { failGet = value; },
    failSet(value: boolean) { failSet = value; },
  };
}

describe('localGateStore（G-02/G-10/A-19/A-25）', () => {
  it('storage key 来自 utils/config 且与 settings 键独立', () => {
    expect(DRIVE115_GATE_STORAGE_KEY).toBe(STORAGE_KEYS.DRIVE115_ACCOUNT_GATE);
    expect(DRIVE115_GATE_STORAGE_KEY).not.toBe(STORAGE_KEYS.SETTINGS);
    expect(DRIVE115_GATE_STORAGE_KEY).toBe('drive115_account_gate');
  });

  it('按 accountKey 读写，重开 store（模拟 Service Worker 重启）后状态保留', async () => {
    const memory = createInMemoryDrive115GateStorageArea();
    const store = createLocalGateStore({ storageArea: memory, now: () => NOW });
    const cooldownUntil = NOW + 60 * 60 * 1000;
    const write = await store.writeAccount(ACCOUNT_A, stateFor(ACCOUNT_A, cooldownUntil));
    expect(write.ok).toBe(true);

    // 重新创建一个 store 实例，共用同一 storage 区域
    const restarted = createLocalGateStore({ storageArea: memory, now: () => NOW + 1000 });
    const read = await restarted.readAccount(ACCOUNT_A);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.state).not.toBeNull();
    expect(read.state?.cooldownUntil).toBe(cooldownUntil);
    expect(read.state?.cooldownStreak).toBe(1);
    expect(read.state?.cooldownReason).toBe('770004');
    expect(read.state?.accountKey).toBe(ACCOUNT_A);

    // 只写闸门键，不触碰 settings 等其它键（G-13：不进设置同步）
    expect(Object.keys(memory.readStorage())).toEqual([DRIVE115_GATE_STORAGE_KEY]);
    expect(memory.readStorage()[STORAGE_KEYS.SETTINGS]).toBeUndefined();
  });

  it('不同账号独立存储；写一个账号不会丢掉另一个账号的状态', async () => {
    const memory = createInMemoryDrive115GateStorageArea();
    const store = createLocalGateStore({ storageArea: memory, now: () => NOW });
    expect((await store.writeAccount(ACCOUNT_A, stateFor(ACCOUNT_A, NOW + 3600_000))).ok).toBe(true);
    expect((await store.writeAccount(ACCOUNT_B, stateFor(ACCOUNT_B, 0))).ok).toBe(true);

    const readA = await store.readAccount(ACCOUNT_A);
    const readB = await store.readAccount(ACCOUNT_B);
    expect(readA.ok && readA.state?.cooldownUntil).toBe(NOW + 3600_000);
    expect(readB.ok && readB.state?.cooldownUntil).toBe(0);

    // 更新 A 后 B 仍在
    const updatedA = stateFor(ACCOUNT_A, NOW + 7200_000);
    expect((await store.writeAccount(ACCOUNT_A, updatedA)).ok).toBe(true);
    const readB2 = await store.readAccount(ACCOUNT_B);
    expect(readB2.ok && readB2.state?.accountKey).toBe(ACCOUNT_B);
    const all = await store.readAllAccounts();
    expect(all.ok).toBe(true);
    if (!all.ok) return;
    expect(all.states.map((item) => item.accountKey).sort()).toEqual([ACCOUNT_A, ACCOUNT_B]);
  });

  it('同 uid 不同 appId 落到不同 accountKey（A-20）', async () => {
    const memory = createInMemoryDrive115GateStorageArea();
    const store = createLocalGateStore({ storageArea: memory, now: () => NOW });
    const sameUidA = 'appA:42';
    const sameUidB = 'appB:42';
    await store.writeAccount(sameUidA, stateFor(sameUidA, NOW + 3600_000));
    await store.writeAccount(sameUidB, stateFor(sameUidB, 0));
    const readB = await store.readAccount(sameUidB);
    expect(readB.ok && readB.state?.cooldownUntil).toBe(0);
    const readA = await store.readAccount(sameUidA);
    expect(readA.ok && readA.state?.cooldownUntil).toBe(NOW + 3600_000);
  });

  it('不存在的账号返回 state:null；blob 为空时也可读', async () => {
    const store = createLocalGateStore({ storageArea: createInMemoryDrive115GateStorageArea(), now: () => NOW });
    const read = await store.readAccount(ACCOUNT_A);
    expect(read).toEqual({ ok: true, state: null });
  });

  it('非法 accountKey 拒绝读写且不写脏行（A-25）', async () => {
    const memory = createInMemoryDrive115GateStorageArea();
    const store = createLocalGateStore({ storageArea: memory, now: () => NOW });
    for (const bad of ['', 'abc', 'app:0', 'app:uid:extra', 'app :1']) {
      const read = await store.readAccount(bad);
      expect(read.ok).toBe(false);
      const write = await store.writeAccount(bad, stateFor(bad));
      expect(write.ok).toBe(false);
    }
    expect(memory.readStorage()).toEqual({});
  });

  it('写入状态与账号不一致时拒绝', async () => {
    const memory = createInMemoryDrive115GateStorageArea();
    const store = createLocalGateStore({ storageArea: memory, now: () => NOW });
    const wrong = await store.writeAccount(ACCOUNT_A, stateFor(ACCOUNT_B));
    expect(wrong.ok).toBe(false);
    expect(memory.readStorage()).toEqual({});
  });

  it('G-10 storage 读取失败：返回可读错误（fail-closed），恢复后正常', async () => {
    const toggle = createToggleArea();
    const store = createLocalGateStore({ storageArea: toggle.area, now: () => NOW });
    await store.writeAccount(ACCOUNT_A, stateFor(ACCOUNT_A));

    toggle.failGet(true);
    const failed = await store.readAccount(ACCOUNT_A);
    expect(failed.ok).toBe(false);
    if (failed.ok) return;
    expect(failed.error).toContain('读取本地 115 请求闸门状态失败');
    expect(failed.error).toContain('storage unavailable');

    toggle.failGet(false);
    const ok = await store.readAccount(ACCOUNT_A);
    expect(ok.ok).toBe(true);
    if (!ok.ok) return;
    expect(ok.state?.accountKey).toBe(ACCOUNT_A);
  });

  it('G-10 storage 写入失败：返回可读错误，不写入半截状态；恢复后正常', async () => {
    const toggle = createToggleArea();
    const store = createLocalGateStore({ storageArea: toggle.area, now: () => NOW });
    await store.writeAccount(ACCOUNT_A, stateFor(ACCOUNT_A));

    toggle.failSet(true);
    const failed = await store.writeAccount(ACCOUNT_A, stateFor(ACCOUNT_A, NOW + 3600_000));
    expect(failed.ok).toBe(false);
    if (failed.ok) return;
    expect(failed.error).toContain('写入本地 115 请求闸门状态失败');
    expect(failed.error).toContain('QUOTA_BYTES');

    // 旧状态仍原样保留（没有半写）
    toggle.failSet(false);
    const read = await store.readAccount(ACCOUNT_A);
    expect(read.ok && read.state?.cooldownUntil).toBe(0);
    expect((await store.writeAccount(ACCOUNT_A, stateFor(ACCOUNT_A, NOW + 3600_000))).ok).toBe(true);
  });

  it('存储格式损坏 / 版本过高：按读取失败处理（fail-closed），不覆盖也不放行', async () => {
    const corrupt = createInMemoryDrive115GateStorageArea({ [DRIVE115_GATE_STORAGE_KEY]: 'not-an-object' });
    const corruptStore = createLocalGateStore({ storageArea: corrupt, now: () => NOW });
    const corruptRead = await corruptStore.readAccount(ACCOUNT_A);
    expect(corruptRead.ok).toBe(false);
    const corruptWrite = await corruptStore.writeAccount(ACCOUNT_A, stateFor(ACCOUNT_A));
    expect(corruptWrite.ok).toBe(false);
    // 损坏的存储不被覆盖
    expect(corrupt.readStorage()[DRIVE115_GATE_STORAGE_KEY]).toBe('not-an-object');

    const future = createInMemoryDrive115GateStorageArea({
      [DRIVE115_GATE_STORAGE_KEY]: {
        version: DRIVE115_GATE_STORAGE_VERSION + 1,
        accounts: { [ACCOUNT_A]: stateFor(ACCOUNT_A) },
        updatedAt: NOW,
      },
    });
    const futureStore = createLocalGateStore({ storageArea: future, now: () => NOW });
    const futureRead = await futureStore.readAccount(ACCOUNT_A);
    expect(futureRead.ok).toBe(false);

    const brokenAccount = createInMemoryDrive115GateStorageArea({
      [DRIVE115_GATE_STORAGE_KEY]: {
        version: DRIVE115_GATE_STORAGE_VERSION,
        accounts: { [ACCOUNT_A]: { accountKey: ACCOUNT_A, buckets: 'bad' } },
        updatedAt: NOW,
      },
    });
    const brokenStore = createLocalGateStore({ storageArea: brokenAccount, now: () => NOW });
    const brokenRead = await brokenStore.readAccount(ACCOUNT_A);
    expect(brokenRead.ok).toBe(false);
    const brokenAll = await brokenStore.readAllAccounts();
    expect(brokenAll.ok).toBe(false);
  });

  it('读回时清洗未知字段与非法租约（不会因旧数据放行）', async () => {
    const memory = createInMemoryDrive115GateStorageArea({
      [DRIVE115_GATE_STORAGE_KEY]: {
        version: DRIVE115_GATE_STORAGE_VERSION,
        accounts: {
          [ACCOUNT_A]: {
            accountKey: ACCOUNT_A,
            cooldownUntil: NOW + 3600_000,
            cooldownStreak: 1,
            cooldownReason: '770004',
            buckets: {
              'file-ops': {
                day: '2027-01-01',
                dayUsed: 1,
                dayBudget: 10,
                minIntervalMs: 500,
                nextAllowedAt: NOW + 500,
                retryAt: 0,
                failures: 0,
                lastCode: '',
                updatedAt: NOW,
              },
              'not-a-bucket': { dayUsed: 99 },
            },
            leases: {
              forged: { bucket: 'file-ops', issuedAt: NOW, expiresAt: NOW + 1000, probe: false, finished: false, finishedAt: 0 },
              bad: 'nope',
              unknownBucket: { bucket: 'nope', issuedAt: NOW, expiresAt: NOW + 1000 },
            },
            accessToken: 'should-not-be-projected',
          },
        },
        updatedAt: NOW,
      },
    });
    const store = createLocalGateStore({ storageArea: memory, now: () => NOW });
    const read = await store.readAccount(ACCOUNT_A);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    const state = read.state;
    expect(state).not.toBeNull();
    if (!state) return;
    expect(state.cooldownUntil).toBe(NOW + 3600_000);
    expect(Object.keys(state.buckets)).toEqual(['file-ops']);
    expect(Object.keys(state.leases)).toEqual(['forged']);
    expect('accessToken' in state).toBe(false);
  });
});
