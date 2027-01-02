/**
 * @file gateProxy.test.ts
 * @description 115 v2 后台代理的请求闸门接入（H-03/H-05/H-07/H-08/H-12 相关）
 * @module features/drive115/v2
 *
 * 覆盖：代理每次物理请求单次 reserve/report、bucket 映射、770004（数字/字符串/state 假值）
 * 冷却与多端点停止、40140117/429 分类、非 JSON、reserve 拒绝零 HTTP、登录三端点例外、参数缺失不耗配额。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDrive115AllowAllGateClientForTests,
  installDrive115V2Proxy,
  setDrive115V2GateClientForTests,
} from './backgroundProxy';
import type {
  Drive115GateClient,
  Drive115GateReportInput,
  Drive115GateReserveInput,
} from '../gate/gateProtocol';

vi.mock('../../../utils/storage', () => ({
  getSettings: async () => ({ drive115: { v2ClientId: 'app-test', v2UserInfo: { user_id: '42' } } }),
  saveSettings: async () => undefined,
  getValue: async () => undefined,
}));
vi.mock('./logs', () => ({ addLogV2: vi.fn(async () => undefined) }));

const COOLDOWN_UNTIL = 987654321;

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

interface ProxyListener {
  (message: any, sender: any, sendResponse: (response: any) => void): boolean | void;
}

let listener: ProxyListener | undefined;

function jsonResponse(body: any, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'ERR',
    json: async () => body,
  };
}

function stubFetch(body: any, status = 200) {
  const fetchMock = vi.fn(async () => jsonResponse(body, status));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function callProxy(message: any): Promise<any> {
  expect(listener).toBeDefined();
  return new Promise<any>((resolve) => {
    const keepAlive = listener?.(message, {}, resolve);
    expect(keepAlive).toBe(true);
  });
}

beforeEach(() => {
  listener = undefined;
  vi.stubGlobal('chrome', {
    runtime: {
      onMessage: {
        addListener: (fn: ProxyListener) => {
          listener = fn;
        },
      },
    },
  });
  setDrive115V2GateClientForTests(createDrive115AllowAllGateClientForTests());
  installDrive115V2Proxy();
});

afterEach(() => {
  setDrive115V2GateClientForTests(null);
  delete (globalThis as any).__drive115_v2_proxy_flag;
  vi.unstubAllGlobals();
});

const VIDEO_SUCCESS_BODY = {
  state: true,
  data: { 2323423573680609857: { url: { url: 'https://download.example/video.mp4?token=secret' } } },
};

const BUCKET_MAPPING: Array<[string, any, string, any]> = [
  ['add_task_urls_v2', { type: 'drive115.add_task_urls_v2', payload: { accessToken: 'tok', urls: 'magnet:?xt=1' } }, 'download-playback', { state: true, data: [] }],
  ['get_quota_info_v2', { type: 'drive115.get_quota_info_v2', payload: { accessToken: 'tok' } }, 'download-playback', { state: true, data: {} }],
  ['delete_files_v2', { type: 'drive115.delete_files_v2', payload: { accessToken: 'tok', fileIds: ['1'] } }, 'file-ops', { state: true }],
  ['refresh_token_v2', { type: 'drive115.refresh_token_v2', payload: { refreshToken: 'rt' } }, 'auth-refresh', { state: true, data: { access_token: 'a' } }],
  ['video_play_v2', { type: 'drive115.video_play_v2', payload: { accessToken: 'tok', pickCode: 'pc' } }, 'download-playback', VIDEO_SUCCESS_BODY],
  ['list_files_v2(default)', { type: 'drive115.list_files_v2', payload: { accessToken: 'tok', query: {} } }, 'file-ops', { state: true, data: [], path: [] }],
  ['list_files_v2(media-scan)', { type: 'drive115.list_files_v2', payload: { accessToken: 'tok', query: {}, gateBucket: 'media-scan' } }, 'media-scan', { state: true, data: [], path: [] }],
  ['list_files_v2(invalid gateBucket)', { type: 'drive115.list_files_v2', payload: { accessToken: 'tok', query: {}, gateBucket: 'bogus' } }, 'file-ops', { state: true, data: [], path: [] }],
  ['del_task_v2', { type: 'drive115.del_task_v2', payload: { accessToken: 'tok', info_hash: 'h' } }, 'download-playback', { state: true }],
  ['clear_task_v2', { type: 'drive115.clear_task_v2', payload: { accessToken: 'tok', flag: 1 } }, 'download-playback', { state: true }],
];

describe('后台代理 bucket 映射与单次计数（H-03/H-05/H-07）', () => {
  it.each(BUCKET_MAPPING)('%s（reserve/report 各 1 次、HTTP 1 次）', async (_name, message, bucket, body) => {
    const gate = createRecordingGate();
    setDrive115V2GateClientForTests(gate.client);
    const fetchMock = stubFetch(body);

    const response = await callProxy(message);

    expect(response.success).toBe(true);
    expect(gate.reserves).toHaveLength(1);
    expect(gate.reserves[0].bucket).toBe(bucket);
    expect(gate.reports).toHaveLength(1);
    expect(gate.reports[0].leaseId).toBe('lease-1');
    expect(gate.reports[0].bucket).toBe(bucket);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('后台代理响应分类（H-08/H-14）', () => {
  const variants: Array<[string, any]> = [
    ['state:false + code:770004', { state: false, code: 770004, message: 'limit' }],
    ['state:0 + code:"770004"', { state: 0, code: '770004' }],
    ['state:"0" + errNo:"770004"', { state: '0', errNo: '770004' }],
  ];

  it.each(variants)('list_files_v2 返回 770004（%s）→ 账号冷却、不返回成功、不再发请求', async (_name, body) => {
    const gate = createRecordingGate();
    setDrive115V2GateClientForTests(gate.client);
    const fetchMock = stubFetch(body);

    const response = await callProxy({ type: 'drive115.list_files_v2', payload: { accessToken: 'tok', query: {} } });

    expect(response.success).toBe(false);
    expect(response.gateBlocked).toBe(true);
    expect(response.code).toBe('770004-cooldown');
    expect(response.reason).toBe('770004-cooldown');
    expect(response.retryAt).toBe(COOLDOWN_UNTIL);
    expect(gate.reserves).toHaveLength(1);
    expect(gate.reports).toHaveLength(1);
    expect(gate.reports[0].kind).toBe('account-limit');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('refresh_token_v2 返回 40140117 → auth-refresh 桶限流分类，不标账号冷却', async () => {
    const gate = createRecordingGate();
    setDrive115V2GateClientForTests(gate.client);
    const fetchMock = stubFetch({ state: false, code: '40140117' });

    const response = await callProxy({ type: 'drive115.refresh_token_v2', payload: { refreshToken: 'rt' } });

    expect(response.success).toBe(false);
    expect(response.gateBlocked).toBeUndefined();
    expect(gate.reserves[0].bucket).toBe('auth-refresh');
    expect(gate.reports[0].kind).toBe('auth-refresh-throttle');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('get_quota_info_v2 HTTP 429 → rate-limited 桶退避分类', async () => {
    const gate = createRecordingGate();
    setDrive115V2GateClientForTests(gate.client);
    const fetchMock = vi.fn(async () => jsonResponse({ state: false, code: 429 }, 429));
    vi.stubGlobal('fetch', fetchMock);

    const response = await callProxy({ type: 'drive115.get_quota_info_v2', payload: { accessToken: 'tok' } });

    expect(response.success).toBe(false);
    expect(response.gateBlocked).toBeUndefined();
    expect(gate.reports[0].kind).toBe('rate-limited');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('非 JSON 响应不误判 770004，也不返回假成功', async () => {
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

    const response = await callProxy({ type: 'drive115.get_quota_info_v2', payload: { accessToken: 'tok' } });

    expect(response.success).toBe(false);
    expect(response.gateBlocked).toBeUndefined();
    expect(gate.reports[0].kind).toBe('transient');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('多端点/重试各自计数且 770004 后停止（H-04/H-08）', () => {
  it('video_play_v2 首端点 770004 → 后续端点不再请求（HTTP 恰 1 次）', async () => {
    const gate = createRecordingGate();
    setDrive115V2GateClientForTests(gate.client);
    const fetchMock = stubFetch({ state: false, code: 770004 });

    const response = await callProxy({ type: 'drive115.video_play_v2', payload: { accessToken: 'tok', pickCode: 'pc' } });

    expect(response.success).toBe(false);
    expect(response.gateBlocked).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(gate.reserves).toHaveLength(1);
    expect(gate.reports).toHaveLength(1);
  });

  it('delete_files_v2 首端点 770004 → 第二端点不再请求（HTTP 恰 1 次）', async () => {
    const gate = createRecordingGate();
    setDrive115V2GateClientForTests(gate.client);
    const fetchMock = stubFetch({ state: false, code: '770004' });

    const response = await callProxy({ type: 'drive115.delete_files_v2', payload: { accessToken: 'tok', fileIds: ['1'] } });

    expect(response.success).toBe(false);
    expect(response.gateBlocked).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(gate.reserves).toHaveLength(1);
    expect(gate.reports).toHaveLength(1);
  });

  it('video_play_v2 非 770004 失败回退下一端点时，每个物理请求各自 reserve/report', async () => {
    const gate = createRecordingGate();
    setDrive115V2GateClientForTests(gate.client);
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('/open/ufile/downurl')) return jsonResponse({ state: false, message: 'biz-A' });
      return jsonResponse({ state: true, data: { '1': { url: { url: 'https://dl.example/v.mp4' } } } });
    });
    vi.stubGlobal('fetch', fetchMock);

    const response = await callProxy({ type: 'drive115.video_play_v2', payload: { accessToken: 'tok', pickCode: 'pc' } });

    expect(response.success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(gate.reserves).toHaveLength(2);
    expect(gate.reports).toHaveLength(2);
    expect(gate.reports.map((r) => r.leaseId)).toEqual(['lease-1', 'lease-2']);
  });
});

describe('reserve 拒绝时不发 HTTP（H-04/H-13）', () => {
  it('reserve 被 770004 冷却拒绝 → 零 HTTP，响应含 reason/retryAt/code', async () => {
    const gate = createRecordingGate(() => ({
      allowed: false,
      reason: '770004-cooldown',
      retryAt: 424242,
      cooldownUntil: 424242,
      cooldownStreak: 2,
    }));
    setDrive115V2GateClientForTests(gate.client);
    const fetchMock = stubFetch({ state: true, data: [], path: [] });

    const response = await callProxy({ type: 'drive115.list_files_v2', payload: { accessToken: 'tok', query: {} } });

    expect(response).toMatchObject({
      success: false,
      gateBlocked: true,
      reason: '770004-cooldown',
      retryAt: 424242,
      code: '770004-cooldown',
    });
    expect(response.message).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(gate.reports).toHaveLength(0);
  });

  it('reserve 被 request-spacing 拒绝 → code 为原因，零 HTTP', async () => {
    const gate = createRecordingGate(() => ({ allowed: false, reason: 'request-spacing', retryAt: 111 }));
    setDrive115V2GateClientForTests(gate.client);
    const fetchMock = stubFetch({ state: true });

    const response = await callProxy({ type: 'drive115.get_quota_info_v2', payload: { accessToken: 'tok' } });

    expect(response).toMatchObject({ success: false, gateBlocked: true, reason: 'request-spacing', retryAt: 111, code: 'request-spacing' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['add_task_urls_v2 缺 urls', { type: 'drive115.add_task_urls_v2', payload: { accessToken: 'tok', urls: '' } }],
    ['list_files_v2 缺 token', { type: 'drive115.list_files_v2', payload: { query: {} } }],
    ['refresh_token_v2 缺 rt', { type: 'drive115.refresh_token_v2', payload: { refreshToken: '' } }],
    ['delete_files_v2 缺 fileIds', { type: 'drive115.delete_files_v2', payload: { accessToken: 'tok', fileIds: [] } }],
    ['video_play_v2 缺 pickCode', { type: 'drive115.video_play_v2', payload: { accessToken: 'tok', pickCode: '' } }],
    ['get_quota_info_v2 缺 token', { type: 'drive115.get_quota_info_v2', payload: {} }],
    ['del_task_v2 缺 hash', { type: 'drive115.del_task_v2', payload: { accessToken: 'tok', info_hash: '' } }],
    ['clear_task_v2 缺 token', { type: 'drive115.clear_task_v2', payload: {} }],
  ])('%s → 在 reserve 之前返回，不耗配额', async (_name, message) => {
    const gate = createRecordingGate();
    setDrive115V2GateClientForTests(gate.client);
    const fetchMock = stubFetch({ state: true });

    const response = await callProxy(message);

    expect(response.success).toBe(false);
    expect(gate.reserves).toHaveLength(0);
    expect(gate.reports).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('登录三端点不接数据桶（H-12 例外）', () => {
  it.each([
    ['auth_device_code_v2', { type: 'drive115.auth_device_code_v2', payload: { clientId: 'c', codeChallenge: 'ch' } }, { state: true, data: { uid: 'u' } }],
    ['poll_auth_status_v2', { type: 'drive115.poll_auth_status_v2', payload: { uid: 'u', time: 't', sign: 's' } }, { state: 1 }],
    ['exchange_device_code_v2', { type: 'drive115.exchange_device_code_v2', payload: { uid: 'u', codeVerifier: 'v' } }, { state: true, data: { access_token: 'a' } }],
  ])('%s 不 reserve/report，保持既有请求', async (_name, message, body) => {
    const gate = createRecordingGate(() => ({ allowed: false, reason: '770004-cooldown', retryAt: 1 }));
    setDrive115V2GateClientForTests(gate.client);
    const fetchMock = stubFetch(body);

    const response = await callProxy(message);

    expect(response.success).toBe(true);
    expect(gate.reserves).toHaveLength(0);
    expect(gate.reports).toHaveLength(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
