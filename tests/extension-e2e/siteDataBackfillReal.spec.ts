/** @file siteDataBackfillReal.spec.ts @description 本地历史回填器 MV3 真实扩展 e2e 冒烟：闹钟驱动 + 真 IndexedDB + fetch 真发出（route 拦截） @module tests/extension-e2e */
import { test, expect, type Page, type BrowserContext } from '@playwright/test';
import path from 'node:path';
import fs from 'node:fs';
import { rm } from 'node:fs/promises';
import { launchExtensionContext, resolveExtensionHarnessOptions, suppressReleaseAnnouncementForTest, readExtensionId, extensionPageUrl, seedExtensionStorage } from '../../scripts/extensionHarness';

/**
 * 纪律：全程 route 拦截 fake，禁止访问真实站点或生产 Cloud。
 */
const EPOCH = 'e2e-epoch-1';
const DEVICE_ID = 'e2e-device-bf';
const CLOUD_HOST = 'cloud.test.invalid';
const CLOUD_BASE = `http://${CLOUD_HOST}`;
const SEED_PREFIX = 'BF-E2E';
const ALARM = 'site-data-sync';
const STATE_KEY = 'siteDataBackfillState_v1';
const VIEWS = 8;

interface CloudCall { method: string; url: string; body: string | null; at: number }

interface FakeCloud {
  readonly calls: CloudCall[];
  readonly bodies: () => string[];
  readonly filter: (method: string, pathname: string) => CloudCall[];
}

function options(profile: string) {
  return resolveExtensionHarnessOptions({ ...process.env, JAVDB_EXTENSION_PROFILE: path.resolve(profile), JAVDB_EXTENSION_USE_CHROME_DATA: '0' }, process.cwd());
}

async function attachFakeCloud(context: BrowserContext): Promise<FakeCloud> {
  const calls: CloudCall[] = [];
  await context.route(/^https?:\/\//, async route => {
    const req = route.request();
    const url = new URL(req.url());
    const method = req.method();
    const body = req.postData();
    if (url.hostname !== CLOUD_HOST) {
      return route.abort();
    }
    const headers: Record<string, string> = { 'content-type': 'application/json', 'access-control-allow-origin': '*' };
    const reply = (status: number, payload: unknown) => {
      calls.push({ method, url: url.href, body, at: Date.now() });
      return route.fulfill({ status, headers, body: JSON.stringify(payload) });
    };
    const p = url.pathname;
    if (method === 'GET' && p === '/v1/site-data/capabilities') {
      return reply(200, { schemaVersion: 1, schemaVersions: [1], instanceId: 'default', datasetEpoch: EPOCH, capabilities: ['identity-proof-facts/1', 'archive/1', 'restore/1'] });
    }
    if (method === 'POST' && p === '/v1/site-data/streams') {
      const sent = JSON.parse(String(body ?? '{}')) as { streamId?: string };
      return reply(200, { schemaVersion: 1, datasetEpoch: EPOCH, streamId: sent.streamId ?? 's1', status: 'registered', changeSeq: 1 });
    }
    if (method === 'POST' && p === '/v1/site-data/bootstrap') {
      return reply(200, { schemaVersion: 1, bootstrapId: 'b1', datasetEpoch: EPOCH, epoch: EPOCH, watermark: '0', pageToken: null, pageSize: 0, records: [], nextPageToken: null, changesCursor: '0' });
    }
    if (method === 'GET' && p === '/v1/site-data/changes') {
      const cursor = url.searchParams.get('cursor') ?? '0';
      return reply(200, { schemaVersion: 1, datasetEpoch: EPOCH, epoch: EPOCH, cursor, nextCursor: cursor, changes: [] });
    }
    if (method === 'POST' && p === '/v1/site-data/transactions') {
      const env = JSON.parse(String(body ?? '{}')) as { actionId?: string; datasetEpoch?: string };
      return reply(200, { schemaVersion: 1, datasetEpoch: env.datasetEpoch ?? EPOCH, actionId: env.actionId ?? '', status: 'accepted', changeSeq: 7, records: [] });
    }
    return reply(404, { message: 'site-data-not-found' });
  });
  return {
    calls,
    bodies: () => calls.filter(c => c.method === 'POST' && new URL(c.url).pathname === '/v1/site-data/transactions').map(c => String(c.body ?? '')),
    filter: (method, pathname) => calls.filter(c => c.method === method && new URL(c.url).pathname === pathname),
  };
}

function getWorker(context: BrowserContext) {
  const worker = context.serviceWorkers()[0];
  if (worker) return worker;
  throw new Error('serviceworker not found');
}

async function send(page: Page, request: Record<string, unknown>): Promise<any> {
  return page.evaluate(body => new Promise((resolve, reject) => chrome.runtime.sendMessage(body, response => chrome.runtime.lastError ? reject(new Error(chrome.runtime.lastError.message)) : resolve(response))), request);
}

async function openDash(context: BrowserContext): Promise<Page> {
  const id = await readExtensionId(context);
  const page = await context.newPage();
  await page.goto(extensionPageUrl(id, 'dashboard/dashboard.html'), { waitUntil: 'domcontentloaded' });
  return page;
}

async function readStorage(page: Page, keys: string[]): Promise<Record<string, unknown>> {
  return page.evaluate(async k => new Promise(resolve => chrome.storage.local.get(k, stored => resolve((stored || {}) as Record<string, unknown>))), keys);
}

async function writeStorage(page: Page, value: Record<string, unknown>): Promise<void> {
  await page.evaluate(async v => new Promise(resolve => chrome.storage.local.set(v, () => resolve())), value);
}

async function removeStorageKey(page: Page, key: string): Promise<void> {
  await page.evaluate(async k => new Promise(resolve => chrome.storage.local.remove(k, () => resolve())), key);
}

async function readBackfill(page: Page): Promise<Record<string, unknown> | null> {
  const s = await readStorage(page, [STATE_KEY]);
  const value = s[STATE_KEY];
  if (!value) return null;
  return value as Record<string, unknown>;
}

async function readAlarmDiag(page: Page): Promise<Record<string, unknown> | null> {
  const s = await readStorage(page, ['alarmDiagnostics:v1']);
  const map = s['alarmDiagnostics:v1'] as Record<string, unknown> | undefined;
  return map?.[ALARM] as Record<string, unknown> | null ?? null;
}

async function forceAlarm(page: Page) {
  await page.evaluate(async name => chrome.alarms.create(name, { delayInMinutes: 0.5, periodInMinutes: 15 }), ALARM);
}

async function ensureAlarm(page: Page) {
  const a = await page.evaluate(async name => chrome.alarms.get(name), ALARM);
  const sched = a?.scheduledTime ?? 0;
  if (sched - Date.now() > 50_000) await forceAlarm(page);
}

async function driveAlarms(dash: Page, timeoutMs: number, done: () => Promise<boolean>, note: string, onFire?: () => void): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastFired = 0;
  await forceAlarm(dash);
  while (Date.now() < deadline) {
    if (await done()) return;
    const diag = await readAlarmDiag(dash);
    const firedAt = typeof diag?.lastFiredAt === 'number' ? diag.lastFiredAt : 0;
    if (firedAt > lastFired) { lastFired = firedAt; if (onFire) { onFire(); } }
    await ensureAlarm(dash);
    await dash.waitForTimeout(3_000);
  }
  if (await done()) return;
  throw new Error(`${note} · timeout ${timeoutMs}ms · lastFired=${lastFired}`);
}

async function seedHistory(dash: Page, opts: { views: number; browsed?: number; heads?: number; withCategories?: boolean } = { views: VIEWS }) {
  const { views, browsed = 1, heads = 1, withCategories = true } = opts;
  const id = await readExtensionId(dash.context());
  // 关闭访问录入：871b7ab30 先例——避免详情页自动录入抢先改态。
  const s = await readStorage(dash, ['settings']);
  const next = (s.settings as Record<string, any>) || {};
  next.userExperience = { ...(next.userExperience || {}), enableVisitRecording: false };
  await writeStorage(dash, { settings: next });

  const refs: Array<{ siteId: 'javdb' | 'javbus'; externalId: string; withCat: boolean }> = [];
  for (let i = 1; i <= views; i++) {
    const siteId = (i % 2 === 0 ? 'javbus' : 'javdb') as 'javdb' | 'javbus';
    refs.push({ siteId, externalId: `${SEED_PREFIX}-${String(i).padStart(3, '0')}`, withCat: withCategories && i <= 3 });
  }
  for (const r of refs) {
    const payload: Record<string, unknown> = { type: 'SITE_MOVIE:SET_STATUS', ref: { siteId: r.siteId, kind: 'movie', externalId: r.externalId }, status: 'viewed', expectedBindingRevision: 0 };
    if (r.withCat) { payload.title = `回填样例-${r.externalId}`; payload.categories = ['剧情', '巨乳']; }
    const res = await send(dash, payload);
    expect(res.success, `seed viewed ${r.externalId} 失败：${JSON.stringify(res)}`).toBe(true);
  }
  for (let i = 1; i <= browsed; i++) {
    const siteId = (i % 2 === 0 ? 'javbus' : 'javdb') as 'javdb' | 'javbus';
    const res = await send(dash, { type: 'SITE_MOVIE:SET_STATUS', ref: { siteId, kind: 'movie', externalId: `${SEED_PREFIX}-B-${String(i).padStart(3, '0')}` }, status: 'browsed', expectedBindingRevision: 0 });
    expect(res.success, `seed browsed 失败：${JSON.stringify(res)}`).toBe(true);
  }
  // source heads：直写 IndexedDB（capture pipeline 不在本 spec 范围内）。
  for (let i = 1; i <= heads; i++) {
    const ref = refs[i % refs.length];
    const head = {
      key: `head-${SEED_PREFIX}-${String(i).padStart(3, '0')}`,
      schemaVersion: 1, revision: 1, observedAt: Date.now(), signature: `sig-${SEED_PREFIX}-${i}`,
      ref: { siteId: ref.siteId, kind: 'movie', externalId: ref.externalId },
      sourceUrl: `https://${CLOUD_HOST}/?v=${ref.externalId}`, localeHint: 'zh-CN',
      fields: { title: { value: `回填标题-${ref.externalId}`, coverage: 'complete' } },
    };
    const ok = await dash.evaluate(async (row) => new Promise<boolean>((resolve, reject) => {
      const openReq = indexedDB.open('javdb_multisite_v1');
      openReq.onerror = () => reject(new Error('open-failed'));
      openReq.onupgradeneeded = () => reject(new Error('unexpected-upgrade'));
      openReq.onsuccess = () => {
        const db = openReq.result;
        try {
          const tx = db.transaction('sourceHeads', 'readwrite');
          tx.objectStore('sourceHeads').put(row);
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => reject(tx.error);
        } catch (e) { reject(e as Error); } finally { db.close(); }
      };
    }), head);
    expect(ok).toBe(true);
  }
  await removeStorageKey(dash, STATE_KEY);
  void id;
}

function readTrueOps(calls: CloudCall[]) {
  const ops: any[] = [];
  for (const c of calls.filter(x => x.method === 'POST' && new URL(x.url).pathname === '/v1/site-data/transactions')) {
    let env: any;
    try { env = JSON.parse(String(c.body ?? '{}')); } catch { continue; }
    for (const op of (env?.operations ?? []) as any[]) {
      if (op && op.op === 'set-discovery-state' && op.dimension === 'read' && op.value === true) ops.push(op);
    }
  }
  return ops;
}

function observeOps(calls: CloudCall[]) {
  const ops: any[] = [];
  for (const c of calls.filter(x => x.method === 'POST' && new URL(x.url).pathname === '/v1/site-data/transactions')) {
    let env: any;
    try { env = JSON.parse(String(c.body ?? '{}')); } catch { continue; }
    for (const op of (env?.operations ?? []) as any[]) {
      if (op && op.op === 'observe') ops.push(op);
    }
  }
  return ops;
}

function totalOps(calls: CloudCall[]) {
  let n = 0;
  for (const c of calls.filter(x => x.method === 'POST' && new URL(x.url).pathname === '/v1/site-data/transactions')) {
    try { const env = JSON.parse(String(c.body ?? '{}')); n += ((env?.operations ?? []) as any[]).length; } catch { /* ignore */ }
  }
  return n;
}

function uniqueWorkKeys(calls: CloudCall[]) {
  return new Set(readTrueOps(calls).map(o => JSON.stringify(o.workKey)));
}

function expectedWorkKeys() {
  const out: string[] = [];
  for (let i = 1; i <= VIEWS; i++) {
    const siteId = (i % 2 === 0 ? 'javbus' : 'javdb');
    const externalId = `${SEED_PREFIX}-${String(i).padStart(3, '0')}`;
    out.push(JSON.stringify(['work', 1, ['site', 1, siteId, 'movie', externalId]]));
  }
  return out.sort();
}

async function dump(info: any, dash: Page, calls: CloudCall[]) {
  const s = await readStorage(dash, ['alarmDiagnostics:v1', STATE_KEY, 'site_data_runtime_cache_v1', 'cloud_sync_settings_v1', 'cloud_sync_session_v1']);
  fs.writeFileSync(info.outputPath('sitedata-backfill-diag.json'), JSON.stringify({
    state: s[STATE_KEY] ?? null,
    alarmDiag: (s['alarmDiagnostics:v1'] as Record<string, unknown> | undefined)?.[ALARM] ?? null,
    cacheKeys: Object.keys((s.site_data_runtime_cache_v1 as Record<string, unknown> | undefined) ?? {}),
    hasSession: !!s.cloud_sync_session_v1,
    totalOps: totalOps(calls),
    calls: calls.map(c => ({ m: c.method, p: new URL(c.url).pathname, at: c.at })),
  }, null, 2));
}

test.describe.configure({ mode: 'serial' });

let sharedProfileDir: string | undefined;

test('主案：闹钟驱动的本地回填——transactions 出现 read=true ops 且 done 标记与实际吻合', async ({}, info) => {
  test.setTimeout(420_000);
  const profile = path.resolve(info.outputPath('profile'));
  await rm(profile, { recursive: true, force: true });
  const context = await launchExtensionContext(options(profile), { headless: true });
  const fake = await attachFakeCloud(context);
  await suppressReleaseAnnouncementForTest(context);
  await getWorker(context);
  await seedExtensionStorage(context, {
    cloud_sync_settings_v1: { baseUrl: CLOUD_BASE, deviceLabel: 'e2e-bf', accountIdentifier: '', accountPassword: '', deviceId: DEVICE_ID, updatedAt: Date.now() },
    cloud_sync_session_v1: { accessToken: 'e2e-token', refreshToken: 'e2e-refresh', userId: 'e2e-user-1', deviceId: DEVICE_ID, expiresIn: 31_536_000_000, savedAt: Date.now() },
  });
  const dash = await openDash(context);
  await seedHistory(dash, { views: VIEWS, browsed: 1, heads: 1, withCategories: true });

  const expected = expectedWorkKeys();
  try {
    await driveAlarms(dash, 330_000, async () => {
      const found = [...uniqueWorkKeys(fake.calls)].sort();
      if (found.length < expected.length) return false;
      const st = await readBackfill(dash);
      return st?.done === true;
    }, 'transactions 未出现 read=true ops / done 标记未置起');

    // 断言 1：distinct set-discovery-state(read=true) workKeys 与 8 条 seed 完全一致。
    const keys = [...uniqueWorkKeys(fake.calls)].sort();
    expect(keys, `实际 workKey 集=${JSON.stringify(keys.slice(0, 12))}`).toEqual(expect.arrayContaining(expected));
    expect(new Set(keys).size, 'distinct workKey 应恰好等于 seed 数').toBe(expected.length);

    // 断言 2：所有 set-discovery-state ops 的 value=true & dimension=read & baseRevision=0。
    const trueOps = readTrueOps(fake.calls);
    for (const op of trueOps) {
      expect(op.op).toBe('set-discovery-state');
      expect(op.dimension).toBe('read');
      expect(op.value).toBe(true);
      expect(op.baseRevision).toBe(0);
    }

    // 断言 3：ops 总数 ≥ seed 数（含 observe）。
    expect(totalOps(fake.calls), '事务 ops 总数应 ≥ 8（seed）+ 至少 1 条 observe').toBeGreaterThanOrEqual(expected.length + 1);

    // 断言 4：head 走了 observe 通路，槽位形状 ['field',1,siteRef,protoField,locale]。
    const obs = observeOps(fake.calls);
    expect(obs.length, '至少 1 条 observe op（head 已处理）').toBeGreaterThanOrEqual(1);
    const obsSlot = JSON.stringify(obs[0]?.sourceSlot ?? []);
    expect(obsSlot, 'observe 槽形如 ["field",1,["site",1,"javdb|javbus","movie","BF-E2E-*"],"title","zh-Hans"]').toMatch(/^\["field",1,\["site",1,"(javdb|javbus)","movie","BF-E2E-\d{3}"\],"title","zh-Hans"\]$/);

    // 断言 5：done=true, finishedAt 是 number, counts 满足不变式。
    const st = await readBackfill(dash);
    expect(st, 'backfill 状态必须存在').not.toBeNull();
    expect(st!.done).toBe(true);
    expect(typeof st!.finishedAt).toBe('number');
    const c = st!.counts as Record<string, number>;
    expect(c!.moviesSeen, 'moviesSeen 至少 9 条（8 viewed + 1 browsed）').toBeGreaterThanOrEqual(expected.length + 1);
    expect(c!.moviesSeen, '不变式 seen=enqueued+skipped').toBe(c!.movieOpsEnqueued + c!.movieOpsSkipped);
    expect(c!.headsSeen).toBeGreaterThanOrEqual(1);
    expect(c!.headsProcessed).toBeGreaterThanOrEqual(1);
    if (c!.moviesSeen === expected.length + 1) {
      expect(c!.movieOpsEnqueued, '干净轮：8 条入队').toBe(expected.length);
      expect(c!.movieOpsSkipped, '干净轮：1 条 browsed 被跳过').toBe(1);
      expect(c!.headsSeen).toBe(1);
      expect(c!.headsProcessed).toBe(1);
    }
    sharedProfileDir = profile;
  } catch (err) {
    sharedProfileDir = undefined;
    await dump(info, dash, fake.calls);
    await context.close();
    await rm(profile, { recursive: true, force: true });
    throw err;
  }
  await dump(info, dash, fake.calls);
  await context.close();
});

test('未登录零副作用：无 session → 闹钟触发但 fake receiver 零请求且无 backfill 标记', async ({}, info) => {
  test.setTimeout(300_000);
  const profile = path.resolve(info.outputPath('profile'));
  await rm(profile, { recursive: true, force: true });
  const context = await launchExtensionContext(options(profile), { headless: true });
  const fake = await attachFakeCloud(context);
  await suppressReleaseAnnouncementForTest(context);
  await getWorker(context);
  // 仅 seed settings（含 baseUrl + deviceId），不 seed session：resolveEndpoint 三门不过。
  await seedExtensionStorage(context, {
    cloud_sync_settings_v1: { baseUrl: CLOUD_BASE, deviceLabel: 'e2e-bf-nologin', accountIdentifier: '', accountPassword: '', deviceId: DEVICE_ID, updatedAt: Date.now() },
  });
  const dash = await openDash(context);

  let fired = false;
  await driveAlarms(dash, 240_000, async () => {
    const diag = await readAlarmDiag(dash);
    fired = typeof diag?.lastFiredAt === 'number';
    return fired;
  }, '闹钟未触发');
  await dash.waitForTimeout(4_000); // 让 fire-and-forbackfill 跑完。

  const cloudHostCalls = fake.calls.filter(c => new URL(c.url).hostname === CLOUD_HOST);
  expect(cloudHostCalls.length, `未登录时 fake receiver 应零请求，实际：${JSON.stringify(cloudHostCalls.map(c => c.method + ' ' + new URL(c.url).pathname))}`).toBe(0);

  const st = await readBackfill(dash);
  expect(st, '未登录不应产生 backfill 状态').toBeNull();

  await context.close();
  await rm(profile, { recursive: true, force: true });
});

test('幂等：再次触发闹钟 → transactions 无新增重复 workKey 且 done 标记不变', async ({}, info) => {
  test.setTimeout(420_000);
  expect(sharedProfileDir, '依赖用例1 的 profile 目录').toBeTruthy();
  const profile = sharedProfileDir!;
  const context = await launchExtensionContext(options(profile), { headless: true });
  const fake = await attachFakeCloud(context);
  await suppressReleaseAnnouncementForTest(context);
  await getWorker(context);
  const dash = await openDash(context);

  const before = await readBackfill(dash);
  expect(before?.done, '用例1 的 done 标记应持久化').toBe(true);
  const beforeFinished = before?.finishedAt;
  const diagBefore = await readAlarmDiag(dash);
  const baseFired = typeof diagBefore?.lastFiredAt === 'number' ? diagBefore.lastFiredAt : 0;

  // 再触发 2 次闹钟。
  await driveAlarms(dash, 300_000, async () => {
    const d = await readAlarmDiag(dash);
    return typeof d?.lastFiredAt === 'number' && d.lastFiredAt > baseFired;
  }, '第 1 次闹钟未触发');
  const fired1 = baseFired;
  await forceAlarm(dash);
  await driveAlarms(dash, 300_000, async () => {
    const d = await readAlarmDiag(dash);
    return typeof d?.lastFiredAt === 'number' && d.lastFiredAt > fired1;
  }, '第 2 次闹钟未触发');

  // 存活证据：至少看到 1 次 POST /v1/site-data/streams 或 GET /v1/site-data/changes（同步周期确实在跑）。
  const streamsOrChanges = fake.calls.filter(c => new URL(c.url).hostname === CLOUD_HOST && (new URL(c.url).pathname === '/v1/site-data/streams' || new URL(c.url).pathname === '/v1/site-data/changes'));
  expect(streamsOrChanges.length, '同步周期存活证据不足（streams + changes = 0）').toBeGreaterThanOrEqual(1);

  // 幂等：本次 context 内不应有任何 transactions POST。
  const txnCalls = fake.calls.filter(c => c.method === 'POST' && new URL(c.url).pathname === '/v1/site-data/transactions');
  expect(txnCalls.length, `幂等要求零 transactions POST，实际 ${txnCalls.length}：ops=${JSON.stringify(txnCalls.map(c => String(c.body ?? '').slice(0, 200)))}`).toBe(0);

  // done 标记不变。
  const after = await readBackfill(dash);
  expect(after?.done).toBe(true);
  expect(after?.finishedAt).toBe(beforeFinished);

  await context.close();
  await rm(profile, { recursive: true, force: true });
});
