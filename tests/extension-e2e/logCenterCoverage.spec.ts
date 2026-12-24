/**
 * @file logCenterCoverage.spec.ts
 * @description 真浏览器：此前只在页面控制台/被分类开关吞掉的「检查更新失败」事件，
 *   现在能在控制台 #tab-reports-logs 看到（级别 ERROR、文案、来源 UPDATE）
 * @module tests/extension-e2e
 */
import { expect, test } from '@playwright/test';
import fs from 'node:fs/promises';
import {
  extensionPageUrl,
  launchExtensionContext,
  readExtensionId,
  resolveExtensionHarnessOptions,
  seedExtensionStorage,
  suppressReleaseAnnouncementForTest,
} from '../../scripts/extensionHarness';

test('检查更新失败写入日志中心并在日志页可见', async ({}, testInfo) => {
  test.setTimeout(240_000);
  const harness = resolveExtensionHarnessOptions(
    {
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('profile-log-center'),
    } as never,
    process.cwd(),
  );
  let context: Awaited<ReturnType<typeof launchExtensionContext>> | undefined;
  try {
    context = await launchExtensionContext(harness, {
      headless: false,
      channel: 'chromium',
      extraArgs: ['--no-proxy-server'],
    });
    // 更新检查一律走网络失败分支，保证结果确定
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
    await expect(entry.locator('.log-message')).toContainText('检查更新失败');

    const readings = {
      level: (await entry.locator('.log-level-badge').innerText()).trim(),
      category: (await entry.locator('.log-category').innerText()).trim(),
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
