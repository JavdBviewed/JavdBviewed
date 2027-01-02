/**
 * @file drive115Gate.ts
 * @description 115 账号请求闸门 E2E 夹具：本机假 115 服务、本机假 Cloud 闸门服务、
 *              闸门/Cloud 连接 storage 种子与读取、设置页打开辅助
 * @module tests/extension-e2e/helpers
 *
 * 边界（test-matrix.md K 组）：
 * - 假 115 只监听 127.0.0.1 的随机端口，测试不依赖真实 115 网络；
 * - 假 Cloud 只实现闸门 4 个接口（reserve/report/status/merge）的契约子集，
 *   聚焦「Cloud 冷却 → 扩展零 115 请求」「扩展 770004 → 上报/合并」链路；
 *   请求间隔/预算/鉴权等完整语义由 Cloud Go 单测（internal/httpapi/drive115_gate_test.go）覆盖；
 * - 所有时间使用本机时钟（服务与浏览器同机），测试不 sleep 分钟级时间。
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, type BrowserContext, type Page } from '@playwright/test';
import {
  extensionPageUrl,
  readExtensionId,
  suppressReleaseAnnouncementForTest,
} from '../../../scripts/extensionHarness';

export const DRIVE115_GATE_STORAGE_KEY = 'drive115_account_gate';
export const CLOUD_SETTINGS_STORAGE_KEY = 'cloud_sync_settings_v1';
export const CLOUD_SESSION_STORAGE_KEY = 'cloud_sync_session_v1';
export const DRIVE115_GATE_DEFAULT_APP_ID = '100197303';

export function drive115AccountKey(uid: string, appId: string = DRIVE115_GATE_DEFAULT_APP_ID): string {
  return `${appId}:${uid}`;
}

export interface RecordedRequest {
  method: string;
  path: string;
  search: string;
  headers: http.IncomingHttpHeaders;
  body: string;
  at: number;
}

interface FakeResponse {
  status: number;
  body: unknown;
}

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': '*',
  'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  'Content-Type': 'application/json; charset=utf-8',
};

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', () => resolve(''));
  });
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, CORS_HEADERS);
  res.end(JSON.stringify(body));
}

function listenOnLoopback(server: http.Server): Promise<string> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as AddressInfo | null;
      if (!address || typeof address === 'string') {
        reject(new Error('无法解析假服务监听端口'));
        return;
      }
      resolve(`http://127.0.0.1:${address.port}`);
    });
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections?.();
  });
}

// ---------------------------------------------------------------------------
// 假 115 服务
// ---------------------------------------------------------------------------

export interface Fake115Server {
  url: string;
  requests: RecordedRequest[];
  /** 指定路径（或全部路径）的请求数；path 为 undefined 时返回总数 */
  count(path?: string): number;
  setResponse(path: string, response: FakeResponse): void;
  close(): Promise<void>;
}

/** 启动本机假 115：按路径登记响应并记录所有请求（可断言零请求） */
export async function startFake115(initial: Record<string, FakeResponse> = {}): Promise<Fake115Server> {
  const requests: RecordedRequest[] = [];
  const routes = new Map<string, FakeResponse>(Object.entries(initial));
  routes.set('/open/user/info', routes.get('/open/user/info') ?? {
    status: 200,
    body: { state: true, code: 0, data: { user_id: '12345', user_name: 'Gate Tester' } },
  });

  const server = http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, CORS_HEADERS);
      res.end();
      return;
    }
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const body = await readBody(req);
    requests.push({
      method: req.method ?? 'GET',
      path: url.pathname,
      search: url.search,
      headers: req.headers,
      body,
      at: Date.now(),
    });
    const route = routes.get(url.pathname);
    if (!route) {
      sendJson(res, 200, { state: true, code: 0, data: {} });
      return;
    }
    sendJson(res, route.status, route.body);
  });

  const url = await listenOnLoopback(server);
  return {
    url,
    requests,
    count(path?: string): number {
      return path === undefined ? requests.length : requests.filter((item) => item.path === path).length;
    },
    setResponse(path: string, response: FakeResponse): void {
      routes.set(path, response);
    },
    close: () => closeServer(server),
  };
}

// ---------------------------------------------------------------------------
// 假 Cloud 闸门服务
// ---------------------------------------------------------------------------

interface FakeCloudLease {
  accountKey: string;
  bucket: string;
}

export interface FakeCloudGateServer {
  url: string;
  requests: RecordedRequest[];
  /** 当前 Cloud 权威冷却（Unix 毫秒） */
  cooldownUntil: number;
  cooldownStreak: number;
  cooldownReason: string;
  count(pathSuffix: string): number;
  setCooldown(untilMs: number, streak?: number): void;
  close(): Promise<void>;
}

export interface FakeCloudGateOptions {
  /** 初始冷却时长（毫秒）；不传表示无冷却 */
  initialCooldownMs?: number;
  /** report 770004 时写入的冷却时长；默认 60 分钟 */
  reportCooldownMs?: number;
}

function utcDayKey(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

/** 启动本机假 Cloud 闸门（reserve/report/status/merge 契约子集） */
export async function startFakeCloudGate(options: FakeCloudGateOptions = {}): Promise<FakeCloudGateServer> {
  const requests: RecordedRequest[] = [];
  const leases = new Map<string, FakeCloudLease>();
  const reportCooldownMs = options.reportCooldownMs ?? 60 * 60 * 1000;
  let leaseSequence = 0;
  const state: { cooldownUntil: number; cooldownStreak: number; cooldownReason: string; updatedAt: number } = {
    cooldownUntil: options.initialCooldownMs ? Date.now() + options.initialCooldownMs : 0,
    cooldownStreak: options.initialCooldownMs ? 1 : 0,
    cooldownReason: options.initialCooldownMs ? '770004' : '',
    updatedAt: Date.now(),
  };

  function bucketStatus(bucket: string, nowMs: number) {
    return {
      bucket,
      nextAllowedAt: 0,
      day: utcDayKey(nowMs),
      dayUsed: 0,
      dayBudget: 2000,
      remaining: 2000,
      minIntervalMs: 5000,
      failures: 0,
      retryAt: 0,
      lastCode: '',
      updatedAt: nowMs,
    };
  }

  function snapshot(accountKey: string | null) {
    const nowMs = Date.now();
    return {
      accountKey: accountKey ?? '',
      now: nowMs,
      cooldownUntil: state.cooldownUntil,
      cooldownRemainingMs: Math.max(0, state.cooldownUntil - nowMs),
      cooldownStreak: state.cooldownStreak,
      cooldownReason: state.cooldownReason,
      probeInFlightUntil: 0,
      buckets: {
        'media-scan': bucketStatus('media-scan', nowMs),
        'file-ops': bucketStatus('file-ops', nowMs),
        'download-playback': bucketStatus('download-playback', nowMs),
        upload: bucketStatus('upload', nowMs),
        'account-meta': bucketStatus('account-meta', nowMs),
        'auth-refresh': bucketStatus('auth-refresh', nowMs),
      },
      updatedAt: state.updatedAt,
    };
  }

  function normalizeCode(value: unknown): string {
    if (typeof value === 'number' && Number.isFinite(value)) return String(Math.trunc(value));
    if (typeof value === 'string' && /^\d+$/.test(value.trim())) return String(Number(value.trim()));
    return '';
  }

  const server = http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, CORS_HEADERS);
      res.end();
      return;
    }
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const rawBody = await readBody(req);
    requests.push({
      method: req.method ?? 'GET',
      path: url.pathname,
      search: url.search,
      headers: req.headers,
      body: rawBody,
      at: Date.now(),
    });
    let body: Record<string, any> = {};
    if (rawBody) {
      try {
        body = JSON.parse(rawBody) as Record<string, any>;
      } catch {
        body = {};
      }
    }
    const nowMs = Date.now();

    if (url.pathname === '/v1/drive115/gate/reserve' && req.method === 'POST') {
      const accountKey = String(body.accountKey ?? '');
      const bucket = String(body.bucket ?? '');
      if (state.cooldownUntil > nowMs) {
        sendJson(res, 200, {
          allowed: false,
          reason: '770004-cooldown',
          retryAt: state.cooldownUntil,
          cooldownUntil: state.cooldownUntil,
          cooldownStreak: state.cooldownStreak,
          cooldownReason: state.cooldownReason,
          now: nowMs,
        });
        return;
      }
      leaseSequence += 1;
      const leaseId = `fake-cloud-lease-${leaseSequence}`;
      leases.set(leaseId, { accountKey, bucket });
      sendJson(res, 200, {
        allowed: true,
        reason: 'allowed',
        leaseId,
        nextAllowedAt: 0,
        cooldownUntil: 0,
        cooldownStreak: 0,
        now: nowMs,
      });
      return;
    }

    if (url.pathname === '/v1/drive115/gate/report' && req.method === 'POST') {
      const accountKey = String(body.accountKey ?? '');
      const bucket = String(body.bucket ?? '');
      const leaseId = String(body.leaseId ?? '');
      const lease = leases.get(leaseId);
      if (!lease) {
        sendJson(res, 409, { message: 'unknown lease' });
        return;
      }
      let applied = false;
      let duplicate = false;
      if (lease.bucket !== bucket || lease.accountKey !== accountKey) {
        sendJson(res, 400, { message: 'lease mismatch' });
        return;
      }
      const existing = (lease as FakeCloudLease & { finished?: boolean }).finished === true;
      if (existing) {
        duplicate = true;
      } else {
        (lease as FakeCloudLease & { finished?: boolean }).finished = true;
        applied = true;
        if (normalizeCode(body.code) === '770004') {
          state.cooldownStreak += 1;
          state.cooldownUntil = nowMs + reportCooldownMs;
          state.cooldownReason = '770004';
          state.updatedAt = nowMs;
        }
      }
      sendJson(res, 200, {
        applied,
        duplicate,
        leaseId,
        cooldownUntil: state.cooldownUntil,
        cooldownStreak: state.cooldownStreak,
        cooldownReason: state.cooldownReason,
        now: nowMs,
      });
      return;
    }

    if (url.pathname === '/v1/drive115/gate/status' && req.method === 'GET') {
      sendJson(res, 200, snapshot(url.searchParams.get('accountKey')));
      return;
    }

    if (url.pathname === '/v1/drive115/gate/merge' && req.method === 'POST') {
      const accountKey = String(body.accountKey ?? '');
      const incoming = (body.state && typeof body.state === 'object' ? body.state : body) as Record<string, unknown>;
      const incomingUntil = typeof incoming.cooldownUntil === 'number' ? incoming.cooldownUntil : 0;
      const incomingStreak = typeof incoming.cooldownStreak === 'number' ? incoming.cooldownStreak : 0;
      if (incomingUntil > state.cooldownUntil) {
        state.cooldownUntil = incomingUntil;
        state.cooldownReason = typeof incoming.cooldownReason === 'string' && incoming.cooldownReason
          ? incoming.cooldownReason
          : state.cooldownReason;
      }
      if (incomingStreak > state.cooldownStreak) state.cooldownStreak = incomingStreak;
      state.updatedAt = nowMs;
      sendJson(res, 200, snapshot(accountKey));
      return;
    }

    sendJson(res, 404, { message: 'not found' });
  });

  const url = await listenOnLoopback(server);
  return {
    url,
    requests,
    get cooldownUntil(): number {
      return state.cooldownUntil;
    },
    set cooldownUntil(value: number) {
      state.cooldownUntil = value;
    },
    get cooldownStreak(): number {
      return state.cooldownStreak;
    },
    set cooldownStreak(value: number) {
      state.cooldownStreak = value;
    },
    get cooldownReason(): string {
      return state.cooldownReason;
    },
    set cooldownReason(value: string) {
      state.cooldownReason = value;
    },
    count(pathSuffix: string): number {
      return requests.filter((item) => item.path.endsWith(pathSuffix)).length;
    },
    setCooldown(untilMs: number, streak?: number): void {
      state.cooldownUntil = untilMs;
      state.cooldownReason = untilMs > Date.now() ? '770004' : state.cooldownReason;
      if (typeof streak === 'number') state.cooldownStreak = streak;
      state.updatedAt = Date.now();
    },
    close: () => closeServer(server),
  };
}

// ---------------------------------------------------------------------------
// storage 种子与读取
// ---------------------------------------------------------------------------

export interface Drive115GateStorageSeed {
  accountKey: string;
  cooldownUntil: number;
  cooldownStreak?: number;
  cooldownReason?: string;
  probeInFlightUntil?: number;
  buckets?: Record<string, Record<string, unknown>>;
}

/** 直接写入闸门状态（用于构造「已冷却」「冷却到期待探测」等前置状态） */
export async function seedDrive115GateState(page: Page, seed: Drive115GateStorageSeed): Promise<void> {
  await page.evaluate(async ({ storageKey, seedValue }) => {
    const accounts: Record<string, unknown> = {
      [seedValue.accountKey]: {
        accountKey: seedValue.accountKey,
        cooldownUntil: seedValue.cooldownUntil,
        cooldownStreak: seedValue.cooldownStreak ?? 0,
        cooldownReason: seedValue.cooldownReason ?? '',
        probeInFlightUntil: seedValue.probeInFlightUntil ?? 0,
        buckets: seedValue.buckets ?? {},
        leases: {},
        updatedAt: Date.now(),
      },
    };
    await chrome.storage.local.set({
      [storageKey]: { version: 1, accounts, updatedAt: Date.now() },
    });
  }, { storageKey: DRIVE115_GATE_STORAGE_KEY, seedValue: seed });
}

export interface Drive115GateStorageSnapshot {
  version: number;
  accounts: Record<string, {
    accountKey: string;
    cooldownUntil: number;
    cooldownStreak: number;
    cooldownReason: string;
    probeInFlightUntil: number;
    buckets: Record<string, Record<string, unknown>>;
  }>;
}

export async function readDrive115GateStorage(page: Page): Promise<Drive115GateStorageSnapshot | null> {
  return page.evaluate(async (key) => {
    const stored = await chrome.storage.local.get(key);
    return (stored?.[key] ?? null) as unknown;
  }, DRIVE115_GATE_STORAGE_KEY) as Promise<Drive115GateStorageSnapshot | null>;
}

export async function clearDrive115GateStorage(page: Page): Promise<void> {
  await page.evaluate(async (key) => {
    await chrome.storage.local.remove(key);
  }, DRIVE115_GATE_STORAGE_KEY);
}

export interface Drive115SettingsSeedInput {
  apiBaseUrl: string;
  uid: string;
  /** access_token 有效期（秒）；默认 1 小时，避免触发自动刷新 */
  tokenExpiresInSec?: number;
  withMediaRoot?: boolean;
}

/** 写入 115 设置：启用 + 本地假 115 地址 + 有效 token + 绑定 uid（accountKey 用） + 可选片库根目录 */
export async function seedDrive115GateSettings(page: Page, input: Drive115SettingsSeedInput): Promise<void> {
  await page.evaluate(async (cfg) => {
    const stored = await chrome.storage.local.get('settings');
    const current = stored?.settings && typeof stored.settings === 'object' ? stored.settings : {};
    const drivePrev = current.drive115 && typeof current.drive115 === 'object' ? current.drive115 : {};
    const roots = cfg.withMediaRoot === false
      ? []
      : [{ cid: 'root-gate', name: '片库', path: '/片库', enabled: true }];
    await chrome.storage.local.set({
      settings: {
        ...current,
        drive115: {
          ...drivePrev,
          enabled: true,
          v2AuthMode: 'openlist_manual',
          v2ApiBaseUrl: cfg.apiBaseUrl,
          v2ClientId: '',
          v2AccessToken: 'synthetic-access-token',
          v2RefreshToken: 'synthetic-refresh-token',
          v2TokenExpiresAt: Math.floor(Date.now() / 1000) + (cfg.tokenExpiresInSec ?? 3600),
          v2AutoRefresh: true,
          v2RefreshTokenStatus: 'valid',
          v2AccessTokenStatus: 'valid',
          v2UserInfo: { user_id: cfg.uid, user_name: 'Gate Tester' },
          v2UserInfoExpired: false,
          mediaLibraryRoots: roots,
          mediaLibraryScanDepth: 2,
        },
      },
    });
  }, input);
}

/** 写入 Cloud 连接设置与会话（假 Cloud 地址），让扩展认为「已连接 Cloud」 */
export async function seedFakeCloudConnection(
  page: Page,
  input: { baseUrl: string; userId?: string; deviceId?: string },
): Promise<void> {
  await page.evaluate(async (cfg) => {
    await chrome.storage.local.set({
      cloud_sync_settings_v1: {
        baseUrl: cfg.baseUrl,
        deviceLabel: 'Gate E2E',
        accountIdentifier: 'gate-e2e',
        accountPassword: '',
        deviceId: cfg.deviceId,
        updatedAt: Date.now(),
      },
      cloud_sync_session_v1: {
        accessToken: 'synthetic-cloud-access-token',
        refreshToken: 'synthetic-cloud-refresh-token',
        userId: cfg.userId,
        deviceId: cfg.deviceId,
        savedAt: Date.now(),
      },
    });
  }, {
    baseUrl: input.baseUrl,
    userId: input.userId ?? 'gate-e2e-user',
    deviceId: input.deviceId ?? 'gate-e2e-device',
  });
}

// ---------------------------------------------------------------------------
// 页面辅助
// ---------------------------------------------------------------------------

/** 打开 dashboard 首页（用于 seed storage 的落地页） */
export async function openDashboardHome(context: BrowserContext): Promise<Page> {
  const id = await readExtensionId(context);
  await suppressReleaseAnnouncementForTest(context);
  const page = await context.newPage();
  await page.goto(extensionPageUrl(id, 'dashboard/dashboard.html'), { waitUntil: 'domcontentloaded' });
  return page;
}

/** 打开 115 设置页并等待闸门 UI 就绪（validate 按钮出现） */
export async function openDrive115AccountGateSettings(page: Page, context: BrowserContext): Promise<void> {
  const id = await readExtensionId(context);
  await page.goto(extensionPageUrl(id, 'dashboard/dashboard.html#tab-settings/drive-settings/115'), {
    waitUntil: 'domcontentloaded',
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('#drive115V2ValidateToken')).toBeVisible({ timeout: 25_000 });
  await expect(page.locator('#drive115IndexMediaLibrary')).toBeVisible({ timeout: 25_000 });
}

/** 页面内直接发一条闸门 reserve 消息（验证冷却时任何新的许可申请被拒且不发 115 请求） */
export async function sendGateReserveFromPage(
  page: Page,
  input: { bucket: string; accountKey?: string; client?: string },
): Promise<{ success: boolean; error?: string; reason?: string; decision?: Record<string, any> }> {
  return page.evaluate((payload) => new Promise((resolve) => {
    chrome.runtime.sendMessage(
      { type: 'DRIVE115_GATE_RESERVE', ...payload, client: payload.client ?? 'e2e-gate-reserve' },
      (response) => resolve(response),
    );
  }), input);
}
