/**
 * @file webdavRestoreModalUi.spec.ts
 * @description 真浏览器：从「备份与恢复」页打开 WebDAV 恢复弹窗，
 *   验证优化稿样式（中性头部）与加载失败态；外站请求全部拦截。
 * @module tests/extension-e2e
 */
import { expect, test } from '@playwright/test';
import {
  extensionPageUrl,
  launchExtensionContext,
  readExtensionId,
  resolveExtensionHarnessOptions,
  seedExtensionStorage,
  suppressReleaseAnnouncementForTest,
} from '../../scripts/extensionHarness';

function seeded(): Record<string, unknown> {
  const now = Date.now();
  return {
    settings: {
      webdav: {
        enabled: true,
        autoSync: true,
        syncInterval: 30,
        retentionDays: 10,
        warningDays: 7,
        backupRange: { coreData: true, actorData: true, newWorksData: false, systemConfig: true, logsData: false },
        configs: [
          {
            id: 'e2e-webdav-a',
            name: '示例备份端 A',
            url: 'https://dav-a.example.test/dav/design-backup/',
            username: 'design@example.test',
            password: 'design-only',
            provider: 'custom',
            createdAt: now - 30 * 86400000,
            updatedAt: now - 86400000,
            lastSync: new Date(now - 3600000).toISOString(),
          },
        ],
        activeConfigId: 'e2e-webdav-a',
        url: 'https://dav-a.example.test/dav/design-backup/',
        username: 'design@example.test',
        password: 'design-only',
        lastSync: new Date(now - 3600000).toISOString(),
        clientId: 'e2e-client-0001',
        deviceLabel: '示例浏览器',
      },
    },
  };
}

test('WebDAV 恢复弹窗优化稿：从备份页打开，中性头部与加载失败态', async ({}, info) => {
  test.setTimeout(240_000);
  const harness = resolveExtensionHarnessOptions(
    { ...process.env, JAVDB_EXTENSION_USE_CHROME_DATA: '0', JAVDB_EXTENSION_PROFILE: info.outputPath('profile-restore') } as never,
    process.cwd(),
  );
  const context = await launchExtensionContext(harness, { headless: true });
  try {
    await context.route(/^https?:\/\//, route => route.abort());
    const extensionId = await readExtensionId(context);
    await suppressReleaseAnnouncementForTest(context);
    await seedExtensionStorage(context, seeded());

    const page = await context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-tasks-backup'), {
      waitUntil: 'domcontentloaded',
    });
    const restoreBtn = page.locator('#syncDown');
    await expect(restoreBtn).toBeVisible({ timeout: 40_000 });
    await restoreBtn.click();

    const modal = page.locator('#webdavRestoreModal');
    await expect(modal).toBeVisible({ timeout: 20_000 });
    await expect(modal.locator('.modal-header h3')).toContainText('从云端恢复数据');

    // 头部已改为中性浅色（不是旧的紫色渐变）
    const headerBg = await modal.locator('.modal-header').evaluate(el => getComputedStyle(el).backgroundImage);
    expect(headerBg).toBe('none');
    const headerColor = await modal.locator('.modal-header').evaluate(el => getComputedStyle(el).backgroundColor);
    expect(headerColor).toBe('rgb(248, 250, 252)');

    // 外站请求被拦，列表读取失败 → 显示错误块
    await expect(modal.locator('#webdavRestoreError')).toBeVisible({ timeout: 30_000 });
    await expect(modal.locator('#webdavRestoreError')).toContainText('获取文件列表失败');
    await page.screenshot({ path: info.outputPath('01-webdav-restore-error.png'), fullPage: false });

    await modal.locator('#webdavRestoreModalClose').click();
    await expect(modal).toHaveClass(/hidden/);
  } finally {
    await context.close();
  }
});