/**
 * @file actorPenetrationSyncGuard.spec.ts
 * @description 演员穿透关闭值在「本机保存 → 重载扩展 → Cloud 同步」链路中不被云端旧设置重新打开
 * @module tests/extension-e2e
 *
 * 运行（真实窗口 + 隔离 profile + 本地假 Cloud）：
 *   JAVDB_E2E_ALLOW_STALE_DIST=1 JAVDB_E2E_ALLOW_DIRTY_DIST=1 xvfb-run -a pnpm exec playwright test \
 *     --config playwright.extension.config.ts tests/extension-e2e/actorPenetrationSyncGuard.spec.ts
 */
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import http from 'node:http';
import { gunzipSync } from 'node:zlib';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import {
  extensionPageUrl,
  launchExtensionContext,
  readExtensionId,
  resolveExtensionHarnessOptions,
  suppressReleaseAnnouncementForTest,
} from '../../scripts/extensionHarness';

const SITE_ORIGIN = 'https://javdb.com';
const SETTINGS_KEY = 'settings';
const MARKER_KEY = 'cloud_sync_local_settings_changed_at_v1';
const USER_ID = 'e2e-cloud-user';
const DEVICE_ID = 'e2e-cloud-device';

const DETAIL_HTML = `<!doctype html><html><body>
  <div class="panel-block">
    <strong>演員</strong>
    <div class="value">
      <a class="actor-female" href="/actors/a1001">佐藤美和</a>
      <a class="actor-female" href="/actors/a1002">李美淑</a>
    </div>
  </div>
</body></html>`;

function renderListPage(prefix: string): string {
  return `<!doctype html>
<html lang="zh-Hant">
<head><meta charset="utf-8"><title>演员穿透同步保护 E2E</title></head>
<body>
  <main class="container">
    <div class="movie-list">
      ${[1, 2].map((n) => {
        const code = `${prefix}-${n}`;
        return `<div class="item" data-code="${code}">
          <a href="/v/${code}" title="${code} 示例作品">
            <div class="cover"></div>
            <div class="video-title"><strong>${code}</strong> 示例作品</div>
            <div class="meta">2025-06-01</div>
            <div class="tags has-addons"></div>
          </a>
        </div>`;
      }).join('\n')}
    </div>
  </main>
</body>
</html>`;
}

function makeSettings(enableActorPenetration: boolean): Record<string, unknown> {
  return {
    userExperience: { enableContentFilter: false, enableListEnhancement: true },
    display: { hideViewed: false, hideBrowsed: false, hideWant: false, hideVR: false },
    listEnhancement: {
      enabled: true,
      enableActorPenetration,
      enableCategoryFilter: false,
      enableScrollPaging: false,
      showStatusBadge: false,
      enableStatusQuickAction: false,
      enableListFavoriteQuickAction: false,
      enableVideoPreview: false,
      enableVideoPreviewList: false,
      enableVideoPreviewDetail: false,
      resourceTags: false,
      enableClickEnhancement: false,
      enableClickEnhancementList: false,
      enableClickEnhancementDetail: false,
      enableActorWatermark: false,
      enableActorNameMarks: false,
    },
    contentFilter: { enabled: false, keywordRules: [] },
    telemetry: { enabled: false },
    cloudSync: { enabled: false, autoSync: false },
  };
}

interface RecordedRequest {
  method: string;
  url: string;
  body?: unknown;
}

interface FakeCloud {
  baseUrl: string;
  requests: RecordedRequest[];
  cloudSettings: () => Record<string, unknown>;
  close: () => Promise<void>;
}

async function startFakeCloud(initialSettings: Record<string, unknown>): Promise<FakeCloud> {
  let cloudSettings = structuredClone(initialSettings);
  const requests: RecordedRequest[] = [];
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const rawBuffer = Buffer.concat(chunks);
    let raw: string;
    if (req.headers['content-encoding'] === 'gzip' && rawBuffer.length > 0) {
      try {
        raw = gunzipSync(rawBuffer).toString('utf8');
      } catch {
        raw = rawBuffer.toString('utf8');
      }
    } else {
      raw = rawBuffer.toString('utf8');
    }
    let body: any = undefined;
    try {
      body = raw ? JSON.parse(raw) : undefined;
    } catch {
      body = raw;
    }
    requests.push({ method: req.method ?? '', url: req.url ?? '', body });
    const send = (status: number, payload: unknown): void => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(JSON.stringify(payload));
    };

    if (req.url === '/v1/index-reports/capabilities') {
      send(404, { message: 'not found' });
      return;
    }
    if (req.url === '/v1/sync/cleanup') {
      send(200, { deleted: {} });
      return;
    }
    if (req.url === '/v1/devices' && req.method === 'GET') {
      send(200, []);
      return;
    }
    if (req.url === '/v1/sync/session' && req.method === 'POST') {
      const changes: Array<{ type?: string; id?: string; payload?: any }> = Array.isArray(body?.changes)
        ? body.changes
        : [];
      for (const change of changes) {
        if (change.type === 'storage_item' && change.id === SETTINGS_KEY) {
          const value = change.payload?.value;
          if (value && typeof value === 'object' && !Array.isArray(value)) {
            cloudSettings = { ...cloudSettings, ...value };
          }
        }
      }
      const apply = [{
        type: 'storage_item',
        id: SETTINGS_KEY,
        revision: 1,
        updatedAt: Date.now(),
        payload: { key: SETTINGS_KEY, value: cloudSettings },
      }];
      const results = changes.map((change) => ({
        id: change.id,
        type: change.type,
        status: 'merged',
        revision: 1,
      }));
      const cursors = {
        ...(body?.cursors && typeof body.cursors === 'object' ? body.cursors : {}),
        storage_item: Number(body?.cursors?.storage_item ?? 0) + 1,
      };
      send(200, {
        protocolVersion: body?.protocolVersion ?? 1,
        apply,
        results,
        stats: {
          uploaded: changes.length,
          downloaded: apply.length,
          merged: changes.length,
          rejected: 0,
          byType: {},
          uploadedByType: {},
          downloadedByType: {},
          rejectedByType: {},
        },
        code: 'SYNC_OK',
        message: '同步完成',
        cursors,
        hasMore: false,
      });
      return;
    }
    send(404, { message: 'not found' });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('fake cloud listen failed');
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    requests,
    cloudSettings: () => cloudSettings,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function resolveOptions(profile: string): ReturnType<typeof resolveExtensionHarnessOptions> {
  return resolveExtensionHarnessOptions(
    {
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: path.resolve(profile),
    },
    process.cwd(),
  );
}

function isExtensionWorker(worker: { url(): string }): boolean {
  return worker.url().startsWith('chrome-extension://');
}

async function getExtensionWorker(context: BrowserContext): Promise<import('@playwright/test').Worker> {
  const existing = context.serviceWorkers().find(isExtensionWorker);
  if (existing) return existing;
  return context.waitForEvent('serviceworker', { timeout: 15_000 });
}

async function readStorage(page: Page, keys: string[]): Promise<Record<string, unknown>> {
  return page.evaluate(async (targetKeys) => chrome.storage.local.get(targetKeys), keys);
}

async function openDashboard(context: BrowserContext, extensionId: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html'), { waitUntil: 'domcontentloaded' });
  return page;
}

/**
 * 重载扩展：关闭并用同一隔离 profile 冷启动 Chromium。
 * service worker 与全部扩展页面都会重启；Playwright 以 --load-extension 启动时
 * 页面内 chrome.runtime.reload() 后扩展页会被浏览器拦截，冷启动是稳定等价路径。
 */
async function restartExtension(
  context: BrowserContext,
  options: ReturnType<typeof resolveExtensionHarnessOptions>,
): Promise<{ context: BrowserContext; extensionId: string; page: Page }> {
  await context.close();
  const next = await launchExtensionContext(options, {
    headless: false,
    channel: 'chromium',
    contextOptions: { viewport: { width: 1280, height: 900 } },
  });
  const extensionId = await readExtensionId(next);
  await suppressReleaseAnnouncementForTest(next);
  const page = await openDashboard(next, extensionId);
  return { context: next, extensionId, page };
}

async function triggerCloudSyncNow(page: Page): Promise<Record<string, unknown>> {
  const deadline = Date.now() + 20_000;
  let last: Record<string, unknown> = { success: false, error: 'not attempted' };
  while (Date.now() < deadline) {
    last = await page.evaluate(() => new Promise<Record<string, unknown>>((resolve) => {
      let settled = false;
      const done = (value: Record<string, unknown>): void => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      try {
        chrome.runtime.sendMessage({ type: 'CLOUD_SYNC_NOW' }, (response: unknown) => {
          const lastError = chrome.runtime.lastError;
          if (lastError) done({ success: false, error: lastError.message || 'runtime error' });
          else done((response as Record<string, unknown>) || { success: false, error: 'empty response' });
        });
      } catch (error) {
        done({ success: false, error: error instanceof Error ? error.message : String(error) });
      }
      setTimeout(() => done({ success: false, error: 'message timeout' }), 15_000);
    }));
    if (last.success === true) return last;
    const message = String(last.error || '');
    if (!/Receiving end does not exist|Could not establish connection|message port closed/i.test(message)) {
      return last;
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  return last;
}

async function serveMockListPage(
  page: Page,
  prefix: string,
  vRequests: string[],
): Promise<void> {
  const listHtml = renderListPage(prefix);
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      await route.continue();
      return;
    }
    if (url.origin !== SITE_ORIGIN) {
      await route.abort();
      return;
    }
    if (url.pathname.startsWith('/v/')) {
      vRequests.push(route.request().url());
      await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: DETAIL_HTML });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: listHtml });
  });
  await page.goto(`${SITE_ORIGIN}/`, { waitUntil: 'domcontentloaded' });
}

test.describe('演员穿透关闭值 Cloud 同步保护（真实浏览器）', () => {
  test('关闭保存 → 重载扩展 → 同步云端旧设置 → 仍关闭且列表页不发 /v/ 请求', async ({}, testInfo) => {
    test.setTimeout(240_000);
    const outDir = process.env.JAVDB_ACTOR_PENETRATION_E2E_ARTIFACTS
      ?? '/tmp/actor-penetration-reload-e2e';
    await mkdir(outDir, { recursive: true });
    const cloud = await startFakeCloud(makeSettings(true));
    const options = resolveOptions(testInfo.outputPath('profile-off'));
    let context = await launchExtensionContext(options, {
      headless: false,
      channel: 'chromium',
      contextOptions: { viewport: { width: 1280, height: 900 } },
    });
    const evidence: Record<string, unknown> = { fakeCloudBaseUrl: cloud.baseUrl };

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const now = Date.now();
      await chromeSeed(context, {
        [SETTINGS_KEY]: makeSettings(true),
        cloud_sync_settings_v1: {
          baseUrl: cloud.baseUrl,
          deviceLabel: 'E2E actor penetration',
          accountIdentifier: 'admin',
          accountPassword: 'e2e-password',
          deviceId: DEVICE_ID,
          updatedAt: now,
        },
        cloud_sync_session_v1: {
          accessToken: 'e2e-access-token',
          refreshToken: 'e2e-refresh-token',
          userId: USER_ID,
          deviceId: DEVICE_ID,
          savedAt: now,
        },
        cloud_sync_cursors_v1: {
          __cv: 1,
          userId: USER_ID,
          cursors: { storage_item: 5, video: 5 },
        },
        cloud_auto_sync_settings_v1: { enabled: false, intervalMinutes: 30 },
        cloud_sync_pending_v1: [],
        cloud_sync_pending_delta_v1: {},
      });

      // 1) 在真实增强设置页把演员穿透从开切到关，等 1s 防抖保存落盘。
      const settingsPage = await context.newPage();
      await settingsPage.goto(
        extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/enhancement-settings'),
        { waitUntil: 'domcontentloaded' },
      );
      const treeRow = settingsPage.locator('[data-enh-tree-slug="actor-penetration"]');
      await expect(treeRow).toBeVisible({ timeout: 30_000 });
      await treeRow.click();
      const toggle = settingsPage.locator('#enableActorPenetration');
      const toggleRow = settingsPage.locator('[data-ui-pattern="setting-toggle-row"]', { has: toggle }).first();
      await expect(toggleRow).toBeVisible({ timeout: 30_000 });
      await expect(toggle).toBeChecked();
      await toggle.locator('xpath=ancestor::label[1]').click();
      await expect.poll(async () => {
        const stored = await readStorage(settingsPage, [SETTINGS_KEY]);
        return (stored[SETTINGS_KEY] as any)?.listEnhancement?.enableActorPenetration;
      }, { timeout: 20_000 }).toBe(false);
      await expect.poll(async () => {
        const stored = await readStorage(settingsPage, [MARKER_KEY]);
        return typeof stored[MARKER_KEY] === 'number' && Number(stored[MARKER_KEY]) > 0;
      }, { timeout: 10_000 }).toBe(true);
      const afterSave = await readStorage(settingsPage, [
        SETTINGS_KEY, MARKER_KEY, 'cloud_sync_pending_v1', 'cloud_sync_pending_delta_v1',
      ]);
      evidence.afterSave = {
        enableActorPenetration: (afterSave[SETTINGS_KEY] as any)?.listEnhancement?.enableActorPenetration,
        marker: afterSave[MARKER_KEY],
        pendingBase: afterSave.cloud_sync_pending_v1,
        pendingDelta: afterSave.cloud_sync_pending_delta_v1,
      };
      await settingsPage.close();

      // 2) 模拟重载发生在后台把本机改动持久入队 / 推送之前：清掉可能已写入的 pending，
      //    只留下与 settings 同批落盘的本地修改标记（旧的跳过快照路径正是丢在这一窗口）。
      const worker = await getExtensionWorker(context);
      await worker.evaluate(async () => {
        await chrome.storage.local.remove(['cloud_sync_pending_v1', 'cloud_sync_pending_delta_v1']);
        await chrome.storage.local.set({ cloud_sync_pending_v1: [], cloud_sync_pending_delta_v1: {} });
      });

      // 3) 重载扩展（关闭并冷启动同一 profile），打开新扩展页核对本地仍是关闭、待推送标记仍在。
      const restarted = await restartExtension(context, options);
      context = restarted.context;
      expect(restarted.extensionId).toBe(extensionId);
      const pageAfterReload = restarted.page;
      const afterReload = await readStorage(pageAfterReload, [SETTINGS_KEY, MARKER_KEY]);
      evidence.afterReload = {
        enableActorPenetration: (afterReload[SETTINGS_KEY] as any)?.listEnhancement?.enableActorPenetration,
        marker: afterReload[MARKER_KEY],
      };
      expect(evidence.afterReload).toMatchObject({
        enableActorPenetration: false,
      });
      expect(typeof afterReload[MARKER_KEY]).toBe('number');
      // 重载后再次构造「pending 空 + 游标在位」的原始故障窗口，确认同步会凭本地标记补回 settings。
      await pageAfterReload.evaluate(async () => {
        await chrome.storage.local.remove(['cloud_sync_pending_v1', 'cloud_sync_pending_delta_v1']);
        await chrome.storage.local.set({ cloud_sync_pending_v1: [], cloud_sync_pending_delta_v1: {} });
      });
      const beforeSync = await readStorage(pageAfterReload, [
        SETTINGS_KEY, MARKER_KEY, 'cloud_sync_pending_v1', 'cloud_sync_pending_delta_v1',
      ]);
      evidence.beforeSync = {
        enableActorPenetration: (beforeSync[SETTINGS_KEY] as any)?.listEnhancement?.enableActorPenetration,
        marker: beforeSync[MARKER_KEY],
        pendingBase: beforeSync.cloud_sync_pending_v1,
        pendingDelta: beforeSync.cloud_sync_pending_delta_v1,
      };
      expect(evidence.beforeSync).toMatchObject({
        enableActorPenetration: false,
        pendingBase: [],
        pendingDelta: {},
      });

      // 4) 触发真实 Cloud 同步：假 Cloud 此时仍是旧 true；本地关闭值必须先被补入队并推送，
      //    不能被云端旧包覆盖回 true。
      const syncResponse = await triggerCloudSyncNow(pageAfterReload);
      evidence.syncResponse = syncResponse;
      expect(syncResponse.success).toBe(true);
      const sessionRequests = cloud.requests.filter((request) => request.url === '/v1/sync/session');
      const pushedSettingsFalse = sessionRequests.some((request) => {
        const changes = (request.body as { changes?: Array<{ type?: string; id?: string; payload?: any }> })
          ?.changes ?? [];
        return changes.some((change) =>
          change.type === 'storage_item' &&
          change.id === SETTINGS_KEY &&
          change.payload?.value?.listEnhancement?.enableActorPenetration === false);
      });
      evidence.cloudAfterSync = {
        enableActorPenetration:
          (cloud.cloudSettings().listEnhancement as { enableActorPenetration?: boolean } | undefined)
            ?.enableActorPenetration,
        pushedSettingsFalse,
        syncSessionRequestCount: sessionRequests.length,
      };
      expect(pushedSettingsFalse).toBe(true);
      expect(evidence.cloudAfterSync).toMatchObject({ enableActorPenetration: false });

      const afterSync = await readStorage(pageAfterReload, [SETTINGS_KEY, MARKER_KEY]);
      evidence.afterSync = {
        enableActorPenetration: (afterSync[SETTINGS_KEY] as any)?.listEnhancement?.enableActorPenetration,
        marker: afterSync[MARKER_KEY] ?? null,
      };
      expect(evidence.afterSync).toMatchObject({ enableActorPenetration: false });
      expect(afterSync[MARKER_KEY]).toBeUndefined();

      await pageAfterReload.close();

      // 5) 刷新 JavDB 列表夹具：扩展内容脚本确实在工作（x-btn 出现），但关闭状态下不发 /v/ 详情请求。
      const listPage = await context.newPage();
      const vRequests: string[] = [];
      await serveMockListPage(listPage, 'E2EOFF', vRequests);
      await expect(listPage.locator('.movie-list .item .x-btn')).toHaveCount(2, { timeout: 40_000 });
      await listPage.waitForTimeout(3_000);
      const actorRowsOff = await listPage.locator('.x-ap-actor-row-container').count();
      const xBtnCount = await listPage.locator('.movie-list .item .x-btn').count();
      evidence.offList = { xBtnCount, actorRows: actorRowsOff, vRequests };
      expect(actorRowsOff).toBe(0);
      expect(vRequests).toEqual([]);
      const offShot = path.join(outDir, 'off-list-no-v-request.png');
      await listPage.screenshot({ path: offShot, fullPage: true });
      evidence.offScreenshot = offShot;
      await listPage.close();

      const evidencePath = path.join(outDir, 'evidence-off.json');
      evidence.evidencePath = evidencePath;
      await writeFile(evidencePath, JSON.stringify(evidence, null, 2));
    } finally {
      await context.close();
      await cloud.close();
    }
  });

  test('开启演员穿透 → 重载扩展 → 列表页正常发起 /v/ 请求并渲染演员行', async ({}, testInfo) => {
    test.setTimeout(180_000);
    const outDir = process.env.JAVDB_ACTOR_PENETRATION_E2E_ARTIFACTS
      ?? '/tmp/actor-penetration-reload-e2e';
    await mkdir(outDir, { recursive: true });
    const options = resolveOptions(testInfo.outputPath('profile-on'));
    let context = await launchExtensionContext(options, {
      headless: false,
      channel: 'chromium',
      contextOptions: { viewport: { width: 1280, height: 900 } },
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      await chromeSeed(context, { [SETTINGS_KEY]: makeSettings(true) });

      const restarted = await restartExtension(context, options);
      context = restarted.context;
      expect(restarted.extensionId).toBe(extensionId);
      const pageAfterReload = restarted.page;
      const afterReload = await readStorage(pageAfterReload, [SETTINGS_KEY]);
      expect((afterReload[SETTINGS_KEY] as any)?.listEnhancement?.enableActorPenetration).toBe(true);
      await pageAfterReload.close();

      const listPage = await context.newPage();
      const vRequests: string[] = [];
      await serveMockListPage(listPage, 'E2EON', vRequests);
      await expect(listPage.locator('.movie-list .item .x-btn')).toHaveCount(2, { timeout: 40_000 });
      await expect(listPage.locator('.x-ap-actor-row-container')).toHaveCount(2, { timeout: 40_000 });
      const actorRowsOn = await listPage.locator('.x-ap-actor-row-container').count();
      expect(vRequests.length).toBeGreaterThan(0);
      expect(vRequests.some((url) => new URL(url).pathname.startsWith('/v/'))).toBe(true);
      const onShot = path.join(outDir, 'on-list-v-request.png');
      await listPage.screenshot({ path: onShot, fullPage: true });
      const evidencePath = path.join(outDir, 'evidence-on.json');
      await writeFile(evidencePath, JSON.stringify({
        enableActorPenetration: true,
        actorRows: actorRowsOn,
        vRequests,
        screenshot: onShot,
      }, null, 2));
      await listPage.close();
    } finally {
      await context.close();
    }
  });
});

async function chromeSeed(context: BrowserContext, storage: Record<string, unknown>): Promise<void> {
  const { seedExtensionStorage } = await import('../../scripts/extensionHarness');
  await seedExtensionStorage(context, storage);
}
