/** @file siteDataSyncSmoke.spec.ts @description site-data 云同步端到端冒烟：真扩展 dist + 假 Cloud 协议面，定位断点 @module tests/extension-e2e */
import { test, expect } from '@playwright/test';
import path from 'node:path';
import fs from 'node:fs';
import { launchExtensionContext, resolveExtensionHarnessOptions, suppressReleaseAnnouncementForTest, readExtensionId, extensionPageUrl, seedExtensionStorage } from '../../scripts/extensionHarness';

const EPOCH = 'e2e-epoch-1';
const DEVICE_ID = 'e2e-device-smoke';
const CODE = 'XYZ-999';
const CLOUD_HOST = 'cloud.test.invalid';
const detail = `<!doctype html><html><body><div class="container"><h3>${CODE} Complete fixture title</h3><div class="movie"><a class="bigImage"><img src="/cover.jpg"></a><div class="info"><p><span class="header">ID:</span> ${CODE}</p></div></div></div></body></html>`;

interface CloudCall { method: string; url: string; body: string | null; status: number; at: number }
function options(profile: string) {
  return resolveExtensionHarnessOptions({ ...process.env, JAVDB_EXTENSION_PROFILE: path.resolve(profile), JAVDB_EXTENSION_USE_CHROME_DATA: '0' }, process.cwd());
}

test('site-data cloud sync smoke: capabilities -> streams -> capture write -> pump transactions', async ({}, info) => {
  test.setTimeout(330_000);
  const config = options(info.outputPath('profile'));
  const context = await launchExtensionContext(config, { headless: true });
  const started = Date.now();
  const calls: CloudCall[] = [];
  const findCall = (method: string, pathname: string) => calls.find(c => c.method === method && new URL(c.url).pathname === pathname);
  await context.route(/^https?:\/\//, async route => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    const body = request.postData();
    if (url.hostname !== CLOUD_HOST) {
      if (url.hostname === 'www.javbus.com') {
        if (url.pathname === '/cover.jpg') return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="160"><rect width="120" height="160" fill="#ddd"/></svg>' });
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: detail });
      }
      return route.abort();
    }
    const headers = { 'content-type': 'application/json', 'access-control-allow-origin': '*' };
    const reply = (status: number, payload: unknown) => {
      calls.push({ method, url: url.href, body, status, at: Date.now() - started });
      return route.fulfill({ status, headers, body: JSON.stringify(payload) });
    };
    const p = url.pathname;
    // 形状逐字对齐 tests/extension/siteDataRuntime.test.ts L111-132 的 defaultHandler（datasetEpoch 换成本场常量）。
    if (method === 'GET' && p === '/v1/site-data/capabilities') return reply(200, { schemaVersion: 1, schemaVersions: [1], instanceId: 'default', datasetEpoch: EPOCH, capabilities: ['identity-proof-facts/1', 'archive/1', 'restore/1'] });
    if (method === 'POST' && p === '/v1/site-data/streams') { const sent = JSON.parse(String(body ?? '{}')) as { streamId?: string }; return reply(200, { schemaVersion: 1, datasetEpoch: EPOCH, streamId: sent.streamId, status: 'registered', changeSeq: 1 }); }
    if (method === 'POST' && p === '/v1/site-data/bootstrap') return reply(200, { schemaVersion: 1, bootstrapId: 'b1', datasetEpoch: EPOCH, epoch: EPOCH, watermark: '0', pageToken: null, pageSize: 0, records: [], nextPageToken: null, changesCursor: '0' });
    if (method === 'GET' && p === '/v1/site-data/changes') { const cursor = url.searchParams.get('cursor') ?? '0'; return reply(200, { schemaVersion: 1, datasetEpoch: EPOCH, epoch: EPOCH, cursor, nextCursor: cursor, changes: [] }); }
    if (method === 'POST' && p === '/v1/site-data/transactions') { const envelope = JSON.parse(String(body ?? '{}')) as { actionId?: string; datasetEpoch?: string }; return reply(200, { schemaVersion: 1, datasetEpoch: envelope.datasetEpoch ?? EPOCH, actionId: envelope.actionId ?? '', status: 'accepted', changeSeq: 7, records: [] }); }
    return reply(404, { message: 'site-data-not-found' });
  });

  await suppressReleaseAnnouncementForTest(context);
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 30_000 });
  worker.on('console', msg => { const t = msg.text(); if (t.length < 400) console.log('[sw:' + msg.type() + '] ' + t); });
  // resolveEndpoint 三门（siteDataRuntime.ts:119-159）的 seed：baseUrl + 登录态(userId) + deviceId。
  await seedExtensionStorage(context, {
    cloud_sync_settings_v1: { baseUrl: `http://${CLOUD_HOST}`, deviceLabel: 'e2e-smoke', accountIdentifier: '', accountPassword: '', deviceId: DEVICE_ID, updatedAt: Date.now() },
    cloud_sync_session_v1: { accessToken: 'e2e-token', refreshToken: 'e2e-refresh', userId: 'e2e-user-1', deviceId: DEVICE_ID, expiresIn: 31_536_000_000, savedAt: Date.now() },
  });

  // Chrome 对全新 profile 的闹钟首响实测被钳到 ~120s（siteDataRuntime.ts:341-345 声明的是 delayInMinutes:1）。
  // 主动重建同名闹钟把首响提前；预算 210s，失败时输出 SW 侧诊断。
  await worker.evaluate(() => chrome.alarms.create('site-data-sync', { delayInMinutes: 0.5, periodInMinutes: 15 }));
  try {
    await expect.poll(() => Boolean(findCall('GET', '/v1/site-data/capabilities')), { timeout: 210_000, interval: 2_000, message: '断点1=配置面：capabilities GET 未出现，resolveEndpoint 三门(seed baseUrl/userId/deviceId)未过或闹钟 handler 未跑' }).toBe(true);
    await expect.poll(() => Boolean(findCall('POST', '/v1/site-data/streams')), { timeout: 60_000, interval: 2_000, message: '断点2=建立 context 链路：capabilities 已到但 streams 注册未到' }).toBe(true);
  } catch (err) {
    const diag = await worker.evaluate(async () => {
      const alarms = await chrome.alarms.getAll();
      const stored = await chrome.storage.local.get(['cloud_sync_settings_v1', 'cloud_sync_session_v1', 'site_data_runtime_cache_v1', 'alarmDiagnostics:v1']);
      const alarmDiag = (stored as Record<string, Record<string, unknown> | undefined>)['alarmDiagnostics:v1']?.['site-data-sync'] ?? null;
      let probe: unknown = null;
      try { const r = await fetch('http://cloud.test.invalid/v1/site-data/capabilities'); probe = { status: r.status }; } catch (e) { probe = { err: String(e) }; }
      return {
        alarms: alarms.map(a => ({ name: a.name, inMs: a.scheduledTime ? a.scheduledTime - Date.now() : null, periodInMinutes: a.periodInMinutes })),
        seedSettings: stored.cloud_sync_settings_v1 ?? null,
        session: stored.cloud_sync_session_v1 ?? null,
        runtimeCacheKeys: stored.site_data_runtime_cache_v1 ? Object.keys(stored.site_data_runtime_cache_v1) : null,
        alarmDiag,
        probe,
      };
    }).catch(e => ({ evalFailed: String(e) }));
    fs.writeFileSync(info.outputPath('sitedata-diag.json'), JSON.stringify({ diag, callsCount: calls.length, calls: calls.slice(0, 80) }, null, 2));
    console.log('[diag] alarmDiag=' + JSON.stringify((diag as { alarmDiag?: unknown }).alarmDiag ?? null));
    console.log('[diag] session=' + JSON.stringify((diag as { session?: unknown }).session ?? null));
    console.log('[diag] route-requests-total=' + calls.length + ' site-data-requests=' + JSON.stringify(calls.filter(c => c.url.includes('/site-data/')).map(c => c.method + ' ' + new URL(c.url).pathname + ' @' + c.at + 'ms ->' + c.status)));
    throw err;
  }

  // 写入：打开合成 javbus 详情页 -> content 自动 capture -> noteSourceHeadCaptured enqueue（此刻 ctx.streamId 已就绪）。
  const extensionId = await readExtensionId(context);
  const movie = await context.newPage();
  await movie.goto(`https://www.javbus.com/${CODE}`);
  await movie.waitForLoadState('domcontentloaded');
  const viewed = movie.locator('[data-site-movie-status] [data-status="viewed"]');
  await viewed.waitFor({ state: 'attached', timeout: 30_000 }).catch(() => {});
  await viewed.click({ timeout: 5_000 }).catch(() => {}); // SITE_MOVIE 状态写 -> set-discovery-state 入队（尽力而为）
  await movie.waitForTimeout(3_000); // 给 capture/observe 入队留时间

  // 手动提前周期2：dash 扩展页重建同名闹钟（Chrome 强制 delay 下限 30s）。
  const dash = await context.newPage();
  await dash.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html'), { waitUntil: 'domcontentloaded' });
  await dash.evaluate(() => chrome.alarms.create('site-data-sync', { delayInMinutes: 0.5, periodInMinutes: 15 }));

  await expect.poll(() => Boolean(findCall('POST', '/v1/site-data/transactions')), { timeout: 150_000, interval: 2_000, message: '断点3=写钩子/enqueue：两个同步周期内没有任何 transactions 发送（observe/set-discovery-state 未入队或未 pump）' }).toBe(true);

  const txns = calls.filter(c => c.method === 'POST' && new URL(c.url).pathname === '/v1/site-data/transactions');
  const bodies = txns.map(c => String(c.body ?? '')).join('\n');
  expect(bodies, '断点4=请求体不含目标番号：写入未进入出站信封').toContain(CODE);
  const opTypes = new Set<string>();
  for (const c of txns) { try { for (const op of (JSON.parse(String(c.body)).operations ?? []) as { type?: string }[]) opTypes.add(String(op.type)); } catch { /* 形状问题由 bodies 断言兜住 */ } }
  console.log('[smoke] transactions=' + txns.length + ' opTypes=' + JSON.stringify([...opTypes]) + ' capabilities=' + calls.filter(c => c.url.includes('/site-data/capabilities')).length + ' streams=' + calls.filter(c => c.url.includes('/site-data/streams')).length + ' changes=' + calls.filter(c => c.url.includes('/site-data/changes')).length);
  fs.writeFileSync(info.outputPath('sitedata-route-log.json'), JSON.stringify({ calls }, null, 2));
  await context.close();
});
