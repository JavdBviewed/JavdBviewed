/**
 * @file webdavSettingsUi.spec.ts
 * @description 真浏览器：WebDAV 设置页优化稿落地后的页面自检——
 *   主开关关闭说明条、配置列表默认备份端标识、数值校验与恢复、折叠/展开入口。
 *   种子只写 chrome.storage.local，外站请求全部拦截。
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
  const iso = (t: number) => new Date(t).toISOString();
  return {
    settings: {
      webdav: {
        enabled: true,
        autoSync: true,
        syncInterval: 30,
        retentionDays: 10,
        warningDays: 7,
        backupRange: {
          coreData: true,
          actorData: true,
          newWorksData: false,
          systemConfig: true,
          logsData: false,
        },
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
            lastSync: iso(now - 3600000),
          },
          {
            id: 'e2e-webdav-b',
            name: '示例备份端 B',
            url: 'https://dav-b.example.test/dav/',
            username: 'demo@example.test',
            password: 'design-only',
            provider: 'custom',
            createdAt: now - 12 * 86400000,
            updatedAt: now - 4 * 86400000,
            lastSync: null,
          },
        ],
        activeConfigId: 'e2e-webdav-a',
        url: 'https://dav-a.example.test/dav/design-backup/',
        username: 'design@example.test',
        password: 'design-only',
        lastSync: iso(now - 3600000),
        clientId: 'e2e-client-0001',
        deviceLabel: '示例浏览器',
      },
    },
  };
}

test('WebDAV 设置页优化稿：主开关说明、配置列表、数值校验与恢复', async ({}, info) => {
  test.setTimeout(240_000);
  const harness = resolveExtensionHarnessOptions(
    { ...process.env, JAVDB_EXTENSION_USE_CHROME_DATA: '0', JAVDB_EXTENSION_PROFILE: info.outputPath('profile-webdav') } as never,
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
    await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/webdav-settings'), {
      waitUntil: 'domcontentloaded',
    });
    await expect(page.locator('[data-webdav-settings-react="1"]').last()).toBeVisible({ timeout: 40_000 });
    await expect(page.locator('#webdavConfigList')).toContainText('示例备份端 A');
    await expect(page.locator('#webdavConfigList')).toContainText('示例备份端 B');

    // 主开关说明 + 状态胶囊
    await expect(page.getByText('关闭后，所有配置、设备与同步设置暂停生效；已保存的配置不会丢失。')).toBeVisible();
    await expect(page.locator('#webdav-settings')).toContainText('已开启');
    await expect(page.locator('#webdav-settings')).toContainText('已选择 3 / 5 类 · 未勾选：新作品数据、日志数据');
    // 默认备份端标识与设置默认入口
    await expect(page.locator('#webdavConfigList')).toContainText('默认备份端');
    await expect(page.locator('#webdavConfigList button', { hasText: '设为默认' })).toHaveCount(1);

    await page.screenshot({ path: info.outputPath('01-webdav-settings.png'), fullPage: true });

    // 关闭主开关 → 说明条出现
    await page.locator('#webdavEnabled').evaluate((el) => (el as HTMLInputElement).click());
    await expect(page.getByText('添加或修改配置前，请先打开上方「启用 WebDAV 同步」。开启后以下区域自动恢复可编辑。')).toBeVisible();
    await page.screenshot({ path: info.outputPath('02-webdav-disabled.png'), fullPage: false });
    await page.locator('#webdavEnabled').evaluate((el) => (el as HTMLInputElement).click());
    await expect(page.getByText('添加或修改配置前，请先打开上方「启用 WebDAV 同步」。开启后以下区域自动恢复可编辑。')).toHaveCount(0);

    // 数值校验与恢复上次有效值
    const interval = page.locator('#webdav-sync-interval');
    await expect(interval).toHaveValue('30');
    await interval.fill('0');
    await expect(page.getByText('请输入 1–1440 之间的整数', { exact: false })).toBeVisible();
    const restoreBtn = page.getByRole('button', { name: '恢复上次有效值' });
    await expect(restoreBtn).toBeVisible();
    await restoreBtn.click();
    await expect(interval).toHaveValue('30');
    await expect(page.getByText('请输入 1–1440 之间的整数', { exact: false })).toHaveCount(0);

    // 配置弹窗：编辑第二条配置 → 清空名称 → 保存 → 字段内联报错
    await page.locator('#webdavConfigList').getByRole('button', { name: /编辑/ }).nth(1).click();
    const modal = page.locator('#webdavConfigModal');
    await expect(modal).toBeVisible();
    await expect(modal.getByText('编辑配置')).toBeVisible();
    await page.screenshot({ path: info.outputPath('03-webdav-config-modal.png'), fullPage: false });
    await page.locator('#modalConfigName').fill('');
    await page.locator('#saveWebdavConfigModal').click();
    await expect(modal).toContainText('请输入配置名称');
    await page.locator('#cancelWebdavConfigModal').click();
    await expect(modal).toBeHidden();

    // 关闭自动上传 → 同步间隔禁用并说明
    await page.locator('#webdavAutoSync').evaluate((el) => (el as HTMLInputElement).click());
    await expect(interval).toBeDisabled();
    await expect(page.getByText('自动上传关闭时同步间隔不生效；下次同步时间不计算。')).toBeVisible();
    await page.locator('#webdavAutoSync').evaluate((el) => (el as HTMLInputElement).click());
    await expect(interval).toBeEnabled();
  } finally {
    await context.close();
  }
});