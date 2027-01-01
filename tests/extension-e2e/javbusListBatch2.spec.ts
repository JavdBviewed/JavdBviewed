/**
 * @file javbusListBatch2.spec.ts
 * @description JavBus 列表页第二批融合功能真浏览器冒烟：选择模式与批量磁力、跳页、
 *   标签选中、短评弹窗、图集徽标、设置页分组折叠。
 *   夹具 javbusListMock.html 经 page.route 喂给 javbus.com origin（内容脚本按注册 origin 启动）。
 * @module tests/extension-e2e
 */
import { expect, test } from '@playwright/test';
import path from 'node:path';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import {
  extensionPageUrl,
  launchExtensionContext,
  readExtensionId,
  resolveExtensionHarnessOptions,
  seedExtensionStorage,
  suppressReleaseAnnouncementForTest,
} from '../../scripts/extensionHarness';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MOCK_FILE = path.resolve(__dirname, 'fixtures/javbusListMock.html');
const MOCK_URL = 'https://www.javbus.com/';

test.describe('JavBus 列表第二批功能 · Chromium 冒烟', () => {
  test('batch2 list features mount and act', async ({}, testInfo) => {
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('batch2-profile'),
    }, process.cwd());
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
    });

    try {
      await seedExtensionStorage(context, { settings: { listEnhancement: { enabled: true } } });
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);

      const mockHtml = await fs.readFile(MOCK_FILE, 'utf8');
      const page = await context.newPage();
      // 谓词喂入：裸路径与跳页后的子路径（search?page=N）都要命中夹具。
      await page.route((url) => url.hostname === 'www.javbus.com', (route) =>
        route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: mockHtml }),
      );
      await page.goto(MOCK_URL, { waitUntil: 'domcontentloaded' });

      // 挂载信号：选择模式入口出现后再做交互断言（内容脚本挂载早于 domcontentloaded 完成）。
      const toggle = page.locator('.jdb-bulk-mode-toggle');
      await expect(toggle).toHaveCount(1, { timeout: 15_000 });

      // F2 标签选中：点击卡内小标签加选中类，不触发导航。
      const tag = page.locator('#waterfall .item').first().locator('button.item-tag', { hasText: '高清' }).first();
      await tag.click();
      await expect(tag).toHaveClass(/is-x-javbus-tag-selected/);

      // F7 图集徽标：悬停封面后按详情取数出徽标（mock 详情回落 href，n=1）。
      await page.locator('#waterfall .item .photo-frame').first().hover();
      await expect(page.locator('.x-cover-gallery-badge').first()).toBeVisible({ timeout: 15_000 });

      // F3 短评弹窗：悬停卡片出弹窗（API 门控下显示解锁横幅）。
      await page.locator('#waterfall .item').first().hover();
      await expect(page.locator('.x-javbus-comment-pop').first()).toBeVisible({ timeout: 15_000 });

      // F4 选择模式：进入后勾选两卡计数同步，动作条就位。
      await toggle.click();
      await expect(page.locator('#waterfall.jdb-bulk-mode')).toHaveCount(1);
      const cards = page.locator('#waterfall .item');
      await cards.nth(0).click();
      await cards.nth(1).click();
      await expect(page.locator('.jdb-bulk-count')).toContainText('已选 2');
      await expect(page.locator('.jdb-bulk-action-bar').first()).toBeVisible();

      // F6 批量磁力：提取后出抽屉（源探测失败走分组空态，不阻塞）。
      const extract = page.locator('.jdb-bulk-action-bar button', { hasText: '提取磁力' }).first();
      await extract.click();
      await expect(page.locator('.jdb-bulk-magnet-drawer').first()).toBeVisible({ timeout: 10_000 });

      // F5 跳页：输入越界钳到最大页（夹具分页最大 12）并导航。
      const jump = page.locator('.jdb-page-jump-input').first();
      await jump.fill('99');
      await jump.press('Enter');
      await page.waitForURL('**page=12', { timeout: 10_000 });

      // F1 设置页分组折叠：分组头带条目数，点击后折叠态显示「已折叠」。
      const settingsPage = await context.newPage();
      await settingsPage.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/search-engine-settings'), {
        waitUntil: 'domcontentloaded',
      });
      const groupHead = settingsPage.locator('button', { hasText: '项' }).first();
      await expect(groupHead).toBeVisible({ timeout: 15_000 });
      await groupHead.click();
      await expect(groupHead).toContainText('已折叠');
    } finally {
      await context.close();
    }
  });
});