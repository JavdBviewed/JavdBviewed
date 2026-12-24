/**
 * @file logCenterCoverage.spec.ts
 * @description 真浏览器验收日志中心：更新检查失败、后台同步/刷新/OpenList 失败入库，
 *   以及日志页刷新、类别/来源/关键词筛选与深链初始筛选。
 * @module tests/extension-e2e
 */
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import fs from 'node:fs/promises';
import {
  extensionPageUrl,
  launchExtensionContext,
  readExtensionId,
  resolveExtensionHarnessOptions,
  seedExtensionStorage,
  suppressReleaseAnnouncementForTest,
} from '../../scripts/extensionHarness';

async function launchLogCenterContext(
  testInfo: { outputPath: (name: string) => string },
  profileName: string,
): Promise<{ context: BrowserContext; extensionId: string; page: Page }> {
  const harness = resolveExtensionHarnessOptions(
    {
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath(profileName),
    } as never,
    process.cwd(),
  );
  const context = await launchExtensionContext(harness, {
    headless: false,
    channel: 'chromium',
    extraArgs: ['--no-proxy-server'],
  });
  // 所有外网请求失败，保证事件落入确定的失败分支
  await context.route(/^https?:\/\//, route => route.abort());
  const extensionId = await readExtensionId(context);
  await suppressReleaseAnnouncementForTest(context);
  await seedExtensionStorage(context, {
    settings: {
      cloudSync: { enabled: false },
      newWorks: { enabled: false },
      emby: { enabled: false, mediaServers: [] },
      display: {},
      libraryMatchStatus: {},
    },
    viewed: {},
    lists: {},
  });
  const page = await context.newPage();
  return { context, extensionId, page };
}

async function sendRuntimeMessage(page: Page, message: Record<string, unknown>): Promise<unknown> {
  return await page.evaluate((payload) => new Promise((resolve) => {
    chrome.runtime.sendMessage(payload, (response) => {
      resolve(response ?? { lastError: chrome.runtime.lastError?.message ?? null });
    });
  }), message);
}

test('检查更新失败写入日志中心并在日志页可见', async ({}, testInfo) => {
  test.setTimeout(240_000);
  let context: BrowserContext | undefined;
  try {
    const launched = await launchLogCenterContext(testInfo, 'profile-log-center');
    context = launched.context;
    const { extensionId, page } = launched;

    await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/update-settings'), {
      waitUntil: 'domcontentloaded',
    });
    await page.bringToFront();

    const checkButton = page.locator('#checkUpdateNow');
    await expect(checkButton).toBeVisible({ timeout: 40_000 });
    await expect(checkButton).toBeEnabled({ timeout: 20_000 });
    await checkButton.click();
    await expect(page.locator('#latestVersion')).toContainText('检查失败', { timeout: 30_000 });

    await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-reports-logs'), {
      waitUntil: 'domcontentloaded',
    });
    await page.bringToFront();

    const entry = page
      .locator('#log-body .log-entry')
      .filter({ hasText: '[UPDATE] 检查更新失败' })
      .first();
    await expect(entry).toBeVisible({ timeout: 30_000 });
    await expect(entry.locator('.log-level-badge')).toHaveText('ERROR');
    await expect(entry.locator('.log-category')).toHaveText('UPDATE');
    await expect(entry.locator('.log-source')).toHaveText('GENERAL');
    await expect(entry.locator('.log-message')).toContainText('检查更新失败');

    const readings = {
      level: (await entry.locator('.log-level-badge').innerText()).trim(),
      category: (await entry.locator('.log-category').innerText()).trim(),
      source: (await entry.locator('.log-source').innerText()).trim(),
      message: (await entry.locator('.log-message').innerText()).trim(),
      text: (await entry.innerText()).trim(),
    };
    const screenshotPath = testInfo.outputPath('log-center-update-error.png');
    const readingsPath = testInfo.outputPath('log-center-update-error.json');
    await page.screenshot({ path: screenshotPath, fullPage: true });
    await fs.writeFile(readingsPath, JSON.stringify(readings, null, 2), 'utf8');
    console.log(`[log-center-e2e] screenshot=${screenshotPath}`);
    console.log(`[log-center-e2e] readings=${readingsPath}`);
  } finally {
    await context?.close();
  }
});

test('后台同步/刷新/OpenList 失败入库，日志页刷新与筛选深链可用', async ({}, testInfo) => {
  test.setTimeout(240_000);
  let context: BrowserContext | undefined;
  try {
    const launched = await launchLogCenterContext(testInfo, 'profile-log-center-sync');
    context = launched.context;
    const { extensionId, page } = launched;

    await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-home'), {
      waitUntil: 'domcontentloaded',
    });
    await page.bringToFront();
    await expect(page.locator('#homeHeroTotal')).toBeVisible({ timeout: 40_000 });

    // 三条此前会被后台分类开关/自投不可达吞掉的代表性事件：同步失败、记录刷新失败、115 OpenList 失败
    await sendRuntimeMessage(page, { type: 'CLOUD_SYNC_NOW' });
    await sendRuntimeMessage(page, { type: 'refresh-record', videoId: 'INVALID-000' });
    await sendRuntimeMessage(page, {
      type: 'openlist.add_offline_download',
      payload: {
        baseUrl: 'https://openlist.invalid',
        token: 'synthetic-token',
        path: '/downloads',
        tool: 'aria2',
        urls: ['magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567'],
        deletePolicy: 'delete_never',
      },
    });

    await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-reports-logs'), {
      waitUntil: 'domcontentloaded',
    });
    await page.bringToFront();

    const syncEntry = page.locator('#log-body .log-entry').filter({ hasText: '[SYNC] 手动云同步失败' }).first();
    const refreshEntry = page.locator('#log-body .log-entry').filter({ hasText: '[BG] 刷新记录失败' }).first();
    const openlistEntry = page.locator('#log-body .log-entry').filter({ hasText: '[115] OpenList 离线下载未成功' }).first();
    await expect(syncEntry).toBeVisible({ timeout: 30_000 });
    await expect(refreshEntry).toBeVisible({ timeout: 30_000 });
    await expect(openlistEntry).toBeVisible({ timeout: 30_000 });
    await expect(syncEntry.locator('.log-category')).toHaveText('SYNC');
    await expect(refreshEntry.locator('.log-category')).toHaveText('BG');
    await expect(openlistEntry.locator('.log-category')).toHaveText('DRIVE115');
    await expect(openlistEntry.locator('.log-source')).toHaveText('DRIVE115');

    // 长任务期间手动刷新：日志页保持打开，再触发一条事件后点「刷新」应看到新日志
    const beforeRefreshCount = await page.locator('#log-body .log-entry').filter({ hasText: '[BG] 刷新记录失败' }).count();
    await sendRuntimeMessage(page, { type: 'refresh-record', videoId: 'INVALID-001' });
    await page.locator('#refresh-logs-button').click();
    await expect.poll(
      () => page.locator('#log-body .log-entry').filter({ hasText: '[BG] 刷新记录失败' }).count(),
      { timeout: 20_000 },
    ).toBeGreaterThan(beforeRefreshCount);

    // 深链：类别 + 级别 + 关键词作为初始筛选
    await page.goto(
      extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-reports-logs?category=SYNC&level=ERROR&query=%E6%89%8B%E5%8A%A8%E4%BA%91%E5%90%8C%E6%AD%A5'),
      { waitUntil: 'domcontentloaded' },
    );
    await page.bringToFront();
    await expect(page.locator('#log-category-filter')).toHaveValue('SYNC', { timeout: 30_000 });
    await expect(page.locator('#log-level-filter')).toHaveValue('ERROR');
    await expect(page.locator('#log-search-input')).toHaveValue('手动云同步');
    await expect(page.locator('#log-body .log-entry').filter({ hasText: '[SYNC] 手动云同步失败' }).first()).toBeVisible();
    await expect(page.locator('#log-body .log-entry').filter({ hasText: '[BG] 刷新记录失败' })).toHaveCount(0);

    const deepLinkReadings = {
      category: await page.locator('#log-category-filter').inputValue(),
      level: await page.locator('#log-level-filter').inputValue(),
      query: await page.locator('#log-search-input').inputValue(),
      visibleMessages: await page.locator('#log-body .log-message').allInnerTexts(),
    };
    const deepLinkShot = testInfo.outputPath('log-center-deeplink-filter.png');
    const deepLinkJson = testInfo.outputPath('log-center-deeplink-filter.json');
    await page.screenshot({ path: deepLinkShot, fullPage: true });
    await fs.writeFile(deepLinkJson, JSON.stringify(deepLinkReadings, null, 2), 'utf8');

    // 深链：来源筛选
    await page.goto(
      extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-reports-logs?source=DRIVE115'),
      { waitUntil: 'domcontentloaded' },
    );
    await page.bringToFront();
    await expect(page.locator('#log-source-filter')).toHaveValue('DRIVE115', { timeout: 30_000 });
    await expect(page.locator('#log-body .log-entry').filter({ hasText: '[115] OpenList 离线下载未成功' }).first()).toBeVisible();
    await expect(page.locator('#log-body .log-entry').filter({ hasText: '[SYNC] 手动云同步失败' })).toHaveCount(0);

    const sourceShot = testInfo.outputPath('log-center-source-filter.png');
    await page.screenshot({ path: sourceShot, fullPage: true });

    console.log(`[log-center-e2e] deepLinkScreenshot=${deepLinkShot}`);
    console.log(`[log-center-e2e] deepLinkReadings=${deepLinkJson}`);
    console.log(`[log-center-e2e] sourceScreenshot=${sourceShot}`);
  } finally {
    await context?.close();
  }
});