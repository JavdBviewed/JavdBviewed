/**
 * @file gateIndex.test.ts
 * @description 115 v2 客户端直连请求的请求闸门接入（H-03/H-04/H-05/H-06/H-07/H-08/H-09/H-10/H-11/H-13/H-14/H-15）
 * @module features/drive115/v2
 *
 * 直连 = 不经后台代理的 fetch；每个物理请求各自 reserve → fetch → report。
 * 代理路径由 backgroundProxy 统一 reserve/report，调用方不得重复计数。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../utils/storage', () => ({
  getSettings: async () => ({ drive115: { v2ClientId: 'app-test', v2UserInfo: { user_id: '42' } } }),
  saveSettings: async () => undefined,
  getValue: async () => undefined,
}));
vi.mock('./logs', () => ({ addLogV2: vi.fn(async () => undefined) }));
vi.mock('./tokenRefreshEvents', () => ({
  emitDrive115TokenRefreshEvent: vi.fn(),
  DRIVE115_TOKEN_REFRESH_EVENT: 'drive115:tokenRefresh',
  DRIVE115_TOKEN_REFRESH_RUNTIME_MESSAGE: 'drive115.token_refresh_status',
}));

import { getDrive115V2Service } from './index';
import {
  createDrive115AllowAllGateClientForTests,
  setDrive115V2GateClientForTests,
} from './backgroundProxy';
import { getDrive115GateService, resetDrive115GateServiceForTests } from '../gate/backgroundGateService';
import { createInMemoryDrive115GateStorageArea, createLocalGateStore } from '../gate/localGateStore';
import {
  DRIVE115_GATE_COOLDOWN_BASE_MS,
  type Drive115GateClient,
  type Drive115GateReportInput,
  type Drive115GateReserveInput,
} from '../gate/gateProtocol';

const ACCOUNT_KEY = 'app-test:42';
const COOLDOWN_UNTIL = 987654321;

type Service = ReturnType<typeof getDrive115V2Service>;
type Invoker = (service: Service) => Promise<any>;

interface RecordingGate {
  client: Drive115GateClient;
  reserves: Drive115GateReserveInput[];
  reports: Drive115GateReportInput[];
}

type DecideResult = {
  allowed: boolean;
  reason?: string;
  retryAt?: number;
  cooldownUntil?: number;
  cooldownStreak?: number;
};

function createRecordingGate(decide?: (input: Drive115GateReserveInput) => DecideResult): RecordingGate {
  const reserves: Drive115GateReserveInput[] = [];
  const reports: Drive115GateReportInput[] = [];
  let seq = 0;
  const client: Drive115GateClient = {
    async reserve(input) {
      reserves.push(input);
      const base = { now: Date.now(), accountKey: input.accountKey || 'test:test', bucket: input.bucket };
      const decision: DecideResult = decide ? decide(input) : { allowed: true };
      return {
        success: true,
        decision: {
          allowed: decision.allowed,
          reason: decision.reason || (decision.allowed ? 'allowed' : '770004-cooldown'),
          retryAt: decision.retryAt || 0,
          ...base,
          leaseId: decision.allowed ? `lease-${++seq}` : undefined,
          nextAllowedAt: decision.allowed ? Date.now() + 500 : 0,
          cooldownUntil: decision.cooldownUntil || 0,
          cooldownStreak: decision.cooldownStreak || 0,
          probe: false,
          source: 'local' as const,
        },
      };
    },
    async report(input) {
      reports.push(input);
      const isAccountLimit = input.kind === 'account-limit';
      return {
        success: true,
        decision: {
          accepted: true,
          applied: true,
          idempotent: false,
          outcomeKind: input.kind || (input.ok ? 'success' : 'transient'),
          now: Date.now(),
          accountKey: input.accountKey || 'test:test',
          bucket: input.bucket,
          status: {
            accountKey: input.accountKey || 'test:test',
            cooldownUntil: isAccountLimit ? COOLDOWN_UNTIL : 0,
            cooldownStreak: isAccountLimit ? 1 : 0,
          } as any,
          source: 'local' as const,
        },
      };
    },
    async status() {
      return { success: true, status: { cooldownUntil: 0, cooldownStreak: 0 } as any };
    },
    async merge() {
      return { success: true, status: { cooldownUntil: 0, cooldownStreak: 0 } as any };
    },
  };
  return { client, reserves, reports };
}

function jsonResponse(body: any, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'ERR',
    json: async () => body,
  };
}

function successBodyFor(url: string): any {
  if (url.includes('/open/refreshToken')) {
    return { state: true, data: { access_token: 'new-at', refresh_token: 'new-rt', expires_in: 3600 } };
  }
  if (url.includes('/open/ufile/downurl') || url.includes('/open/video/play')) {
    return { state: true, data: { '1': { url: { url: 'https://dl.example/v.mp4' } } } };
  }
  if (url.includes('/open/user/info')) return { state: true, data: { user_id: '42', name: 'n' } };
  if (url.includes('/open/offline/get_task_list')) return { state: true, data: { tasks: [] } };
  if (url.includes('/open/ufile/search')) return { state: true, count: 0, data: [] };
  if (url.includes('/open/ufile/files')) return { state: true, count: 0, data: [], path: [] };
  if (url.includes('/open/offline/add_task_urls')) return { state: true, data: [] };
  if (url.includes('/open/offline/get_quota_info')) return { state: true, data: { list: [] } };
  return { state: true };
}

function stubFetch(handler?: (url: string, init?: any) => any) {
  const fetchMock = vi.fn(async (url: any, init?: any) => {
    const body = handler ? handler(String(url), init) : successBodyFor(String(url));
    if (body && typeof body === 'object' && body.__response) return body.response;
    return jsonResponse(body);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function service(): Service {
  return getDrive115V2Service();
}

const METHOD_CASES: Array<[string, string, Invoker]> = [
  ['getQuotaInfo', 'download-playback', (svc) => svc.getQuotaInfo({ accessToken: 'tok' })],
  ['fetchUserInfo', 'account-meta', (svc) => svc.fetchUserInfo('tok')],
  ['searchFiles', 'file-ops', (svc) => svc.searchFiles({ accessToken: 'tok', search_value: 'x', limit: 10, offset: 0 })],
  ['listFiles(default)', 'file-ops', (svc) => svc.listFiles({ accessToken: 'tok' })],
  ['listFiles(media-scan)', 'media-scan', (svc) => svc.listFiles({ accessToken: 'tok', gateBucket: 'media-scan' })],
  ['getTaskList', 'download-playback', (svc) => svc.getTaskList({ accessToken: 'tok' })],
  ['deleteTask', 'download-playback', (svc) => svc.deleteTask({ accessToken: 'tok', info_hash: 'h' })],
  ['clearTasks', 'download-playback', (svc) => svc.clearTasks({ accessToken: 'tok', flag: 1 })],
  ['addTaskUrls', 'download-playback', (svc) => svc.addTaskUrls({ accessToken: 'tok', urls: 'magnet:?xt=1' })],
  ['deleteFiles', 'file-ops', (svc) => svc.deleteFiles({ accessToken: 'tok', fileIds: ['1'] })],
  ['getVideoPlayInfo', 'download-playback', (svc) => svc.getVideoPlayInfo({ accessToken: 'tok', pickCode: 'pc' })],
  ['getFileDownloadUrl', 'download-playback', (svc) => svc.getFileDownloadUrl({ accessToken: 'tok', pickCode: 'pc' })],
  ['refreshToken', 'auth-refresh', (svc) => svc.refreshToken('rt', { source: 'manual' })],
];

let nowMs = 1_800_000_000_000;

function setupRealGate(now: () => number = () => nowMs): void {
  const storageArea = createInMemoryDrive115GateStorageArea();
  const store = createLocalGateStore({ storageArea });
  resetDrive115GateServiceForTests({ store, now });
}

async function triggerAccountCooldown(): Promise<void> {
  const gate = getDrive115GateService();
  const reserved = await gate.reserve({ accountKey: ACCOUNT_KEY, bucket: 'file-ops' });
  expect(reserved.success).toBe(true);
  if (reserved.success) {
    await gate.report({
      accountKey: ACCOUNT_KEY,
      bucket: 'file-ops',
      leaseId: reserved.decision.leaseId as string,
      ok: false,
      code: 770004,
      kind: 'account-limit',
    });
  }
}

beforeEach(() => {
  nowMs = 1_800_000_000_000;
  vi.stubGlobal('chrome', undefined);
  setDrive115V2GateClientForTests(createDrive115AllowAllGateClientForTests());
});

afterEach(() => {
  setDrive115V2GateClientForTests(null);
  resetDrive115GateServiceForTests();
  vi.unstubAllGlobals();
});

describe('直连方法 bucket 映射（H-05/H-06/H-07）', () => {
  it.each(METHOD_CASES)('%s → %s（单次 reserve/report）', async (_name, bucket, invoke) => {
    const gate = createRecordingGate();
    setDrive115V2GateClientForTests(gate.client);
    stubFetch();

    const result = await invoke(service());

    expect(result.success).toBe(true);
    expect(gate.reserves).toHaveLength(1);
    expect(gate.reserves[0].bucket).toBe(bucket);
    expect(gate.reports).toHaveLength(1);
    expect(gate.reports[0].leaseId).toBe('lease-1');
    expect(gate.reports[0].bucket).toBe(bucket);
  });
});

describe('直连方法 770004 响应变体（H-08）', () => {
  const variants: Array<[string, any]> = [
    ['state:false + code:770004', { state: false, code: 770004, message: 'limit' }],
    ['state:0 + code:"770004"', { state: 0, code: '770004' }],
    ['state:"0" + errNo:"770004"', { state: '0', errNo: '770004' }],
  ];

  it.each(METHOD_CASES)('%s 各类 770004 → 失败+账号冷却，不出假成功、不重试', async (_name, _bucket, invoke) => {
    for (const [variantName, body] of variants) {
      const gate = createRecordingGate();
      setDrive115V2GateClientForTests(gate.client);
      const fetchMock = stubFetch(() => body);

      const result = await invoke(service());

      expect(result.success, variantName).toBe(false);
      expect(result.gateBlocked, variantName).toBe(true);
      expect(result.code, variantName).toBe('770004-cooldown');
      expect(result.reason, variantName).toBe('770004-cooldown');
      expect(result.retryAt, variantName).toBe(COOLDOWN_UNTIL);
      expect(fetchMock, variantName).toHaveBeenCalledTimes(1);
      expect(gate.reserves, variantName).toHaveLength(1);
      expect(gate.reports, variantName).toHaveLength(1);
      expect(gate.reports[0].kind, variantName).toBe('account-limit');
    }
  });
});

describe('直连参数校验在 reserve 之前（H-13）', () => {
  const invalidCases: Array<[string, Invoker]> = [
    ['getQuotaInfo 缺 token', (svc) => svc.getQuotaInfo({ accessToken: '' })],
    ['fetchUserInfo 缺 token', (svc) => svc.fetchUserInfo('')],
    ['searchFiles 缺 token', (svc) => svc.searchFiles({ accessToken: '', search_value: 'x', limit: 10, offset: 0 })],
    ['listFiles 缺 token', (svc) => svc.listFiles({ accessToken: '' })],
    ['getTaskList 缺 token', (svc) => svc.getTaskList({ accessToken: '' })],
    ['deleteTask 缺 hash', (svc) => svc.deleteTask({ accessToken: 'tok', info_hash: '' })],
    ['clearTasks 缺 token', (svc) => svc.clearTasks({ accessToken: '' })],
    ['addTaskUrls 缺 urls', (svc) => svc.addTaskUrls({ accessToken: 'tok', urls: '' })],
    ['deleteFiles 缺 fileIds', (svc) => svc.deleteFiles({ accessToken: 'tok', fileIds: [] })],
    ['getVideoPlayInfo 缺 pickCode', (svc) => svc.getVideoPlayInfo({ accessToken: 'tok', pickCode: '' })],
    ['getFileDownloadUrl 缺 pickCode', (svc) => svc.getFileDownloadUrl({ accessToken: 'tok', pickCode: '' })],
    ['refreshToken 缺 rt', (svc) => svc.refreshToken('')],
  ];

  it.each(invalidCases)('%s → 不 reserve、不耗配额', async (_name, invoke) => {
    const gate = createRecordingGate();
    setDrive115V2GateClientForTests(gate.client);
    const fetchMock = stubFetch();

    const result = await invoke(service());

    expect(result.success).toBe(false);
    expect(gate.reserves).toHaveLength(0);
    expect(gate.reports).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('异常响应形态（H-14）', () => {
  it('非 JSON 响应 → 失败且按 transient 回报，不误判 770004、不返回假成功', async () => {
    const gate = createRecordingGate();
    setDrive115V2GateClientForTests(gate.client);
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => {
        throw new Error('Bad JSON');
      },
    }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await service().getQuotaInfo({ accessToken: 'tok' });

    expect(result.success).toBe(false);
    expect(result.gateBlocked).toBeUndefined();
    expect(gate.reports).toHaveLength(1);
    expect(gate.reports[0].kind).toBe('transient');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('数组 body → 按无效响应处理，不发假成功', async () => {
    const gate = createRecordingGate();
    setDrive115V2GateClientForTests(gate.client);
    stubFetch(() => []);

    const result = await service().listFiles({ accessToken: 'tok' });

    expect(result.success).toBe(false);
    expect(gate.reports[0].kind).toBe('transient');
  });
});

describe('后台内部上下文使用同一闸门单例（H-15）', () => {
  it('skipBackgroundProxy 时不发 self-message，直接走后台单例并计数', async () => {
    setupRealGate();
    setDrive115V2GateClientForTests(null);
    const sendMessage = vi.fn();
    vi.stubGlobal('chrome', { runtime: { id: 'ext', sendMessage } });
    const fetchMock = stubFetch();

    const result = await service().listFiles({ accessToken: 'tok', skipBackgroundProxy: true });

    expect(result.success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sendMessage).not.toHaveBeenCalled();
    const status = await getDrive115GateService().status({ accountKey: ACCOUNT_KEY });
    expect(status.success).toBe(true);
    if (status.success) {
      expect(status.status.buckets['file-ops'].dayUsed).toBe(1);
    }
  });
});

describe('账号冷却期间零 HTTP（H-09/H-10/H-11）', () => {
  it('770004 冷却期内：任务/删除/取流/下载地址/离线任务均不发请求', async () => {
    setupRealGate();
    setDrive115V2GateClientForTests(null);
    await triggerAccountCooldown();
    const fetchMock = stubFetch();
    const svc = service();
    const expectedRetryAt = nowMs + DRIVE115_GATE_COOLDOWN_BASE_MS;

    const calls: Array<[string, Promise<any>]> = [
      ['getTaskList', svc.getTaskList({ accessToken: 'tok' })],
      ['deleteFiles', svc.deleteFiles({ accessToken: 'tok', fileIds: ['1'] })],
      ['getVideoPlayInfo', svc.getVideoPlayInfo({ accessToken: 'tok', pickCode: 'pc' })],
      ['getFileDownloadUrl', svc.getFileDownloadUrl({ accessToken: 'tok', pickCode: 'pc' })],
      ['addTaskUrls', svc.addTaskUrls({ accessToken: 'tok', urls: 'magnet:?xt=1' })],
      ['deleteTask', svc.deleteTask({ accessToken: 'tok', info_hash: 'h' })],
      ['clearTasks', svc.clearTasks({ accessToken: 'tok', flag: 1 })],
      ['searchFiles', svc.searchFiles({ accessToken: 'tok', search_value: 'x', limit: 10, offset: 0 })],
      ['getQuotaInfo', svc.getQuotaInfo({ accessToken: 'tok' })],
    ];

    for (const [name, pending] of calls) {
      const result = await pending;
      expect(result.success, name).toBe(false);
      expect(result.gateBlocked, name).toBe(true);
      expect(result.reason, name).toBe('770004-cooldown');
      expect(result.retryAt, name).toBe(expectedRetryAt);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('冷却到期后探测成功，调用恢复', async () => {
    setupRealGate();
    setDrive115V2GateClientForTests(null);
    await triggerAccountCooldown();
    nowMs += DRIVE115_GATE_COOLDOWN_BASE_MS;
    const fetchMock = stubFetch();

    const result = await service().getTaskList({ accessToken: 'tok' });

    expect(result.success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('auth-refresh 桶最小间隔（H-06）', () => {
  it('60 秒内第二次 refreshToken 被拒绝，只发 1 次 HTTP', async () => {
    setupRealGate();
    setDrive115V2GateClientForTests(null);
    const fetchMock = stubFetch();
    const svc = service();

    const first = await svc.refreshToken('rt', { source: 'manual' });
    const second = await svc.refreshToken('rt', { source: 'manual' });

    expect(first.success).toBe(true);
    expect(second.success).toBe(false);
    expect(second.gateBlocked).toBe(true);
    expect(second.reason).toBe('request-spacing');
    expect(second.retryAt).toBe(nowMs + 60000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('代理路径不重复计数与回退规则（H-03/H-04）', () => {
  it('listFiles 代理路径：调用方不 reserve，payload 带 gateBucket，无 gate 消息', async () => {
    const gate = createRecordingGate();
    setDrive115V2GateClientForTests(gate.client);
    const fetchMock = stubFetch();
    const sent: any[] = [];
    const sendMessage = vi.fn((message: any, callback: (response: any) => void) => {
      sent.push(message);
      if (message?.type === 'drive115.list_files_v2') {
        callback({ success: true, raw: { state: true, count: 0, data: [], path: [] } });
        return;
      }
      callback(undefined);
    });
    vi.stubGlobal('chrome', { runtime: { id: 'ext', sendMessage } });

    const result = await service().listFiles({ accessToken: 'tok', gateBucket: 'media-scan' });

    expect(result.success).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(gate.reserves).toHaveLength(0);
    expect(gate.reports).toHaveLength(0);
    const proxyMessage = sent.find((message) => message?.type === 'drive115.list_files_v2');
    expect(proxyMessage.payload.gateBucket).toBe('media-scan');
    expect(sent.some((message) => String(message?.type || '').startsWith('DRIVE115_GATE_'))).toBe(false);
  });

  it('代理返回 gate 拒绝 → 停止回退，不发直连 HTTP', async () => {
    const gate = createRecordingGate();
    setDrive115V2GateClientForTests(gate.client);
    const fetchMock = stubFetch();
    const sendMessage = vi.fn((_message: any, callback: (response: any) => void) => {
      callback({
        success: false,
        gateBlocked: true,
        message: '115 账号访问达到上限（770004），已暂停请求，请稍后重试',
        reason: '770004-cooldown',
        retryAt: 555,
        code: '770004-cooldown',
      });
    });
    vi.stubGlobal('chrome', { runtime: { id: 'ext', sendMessage } });

    const result = await service().getQuotaInfo({ accessToken: 'tok' });

    expect(result.success).toBe(false);
    expect(result.gateBlocked).toBe(true);
    expect(result.reason).toBe('770004-cooldown');
    expect(result.retryAt).toBe(555);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(gate.reserves).toHaveLength(0);
  });

  it('listFiles 代理返回 gate 拒绝 → 不回退直连', async () => {
    const gate = createRecordingGate();
    setDrive115V2GateClientForTests(gate.client);
    const fetchMock = stubFetch();
    const sendMessage = vi.fn((_message: any, callback: (response: any) => void) => {
      callback({ success: false, gateBlocked: true, reason: '770004-cooldown', retryAt: 777, code: '770004-cooldown', message: '冷却中' });
    });
    vi.stubGlobal('chrome', { runtime: { id: 'ext', sendMessage } });

    const result = await service().listFiles({ accessToken: 'tok' });

    expect(result.gateBlocked).toBe(true);
    expect(result.retryAt).toBe(777);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('代理非闸门失败（无 raw）→ 回退直连并按新物理请求重新 reserve', async () => {
    const gate = createRecordingGate();
    setDrive115V2GateClientForTests(gate.client);
    const fetchMock = stubFetch();
    const sendMessage = vi.fn((message: any, callback: (response: any) => void) => {
      if (String(message?.type || '').startsWith('DRIVE115_GATE_')) {
        callback(undefined);
        return;
      }
      callback({ success: false, message: '后台不可用' });
    });
    vi.stubGlobal('chrome', { runtime: { id: 'ext', sendMessage } });

    const result = await service().getQuotaInfo({ accessToken: 'tok' });

    expect(result.success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(gate.reserves).toHaveLength(1);
    expect(gate.reserves[0].bucket).toBe('download-playback');
    expect(gate.reports).toHaveLength(1);
    // 调用方只对回退后的直连请求计数一次（代理那次由代理负责，不在此处重复）
    expect(sendMessage).toHaveBeenCalled();
  });

  it('代理业务失败（有 raw）不回退，不产生第二次请求', async () => {
    const gate = createRecordingGate();
    setDrive115V2GateClientForTests(gate.client);
    const fetchMock = stubFetch();
    const sendMessage = vi.fn((_message: any, callback: (response: any) => void) => {
      callback({ success: false, message: 'access_token 无效', raw: { state: false, code: 40140125 } });
    });
    vi.stubGlobal('chrome', { runtime: { id: 'ext', sendMessage } });

    const result = await service().getQuotaInfo({ accessToken: 'tok' });

    expect(result.success).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(gate.reserves).toHaveLength(0);
  });
});
