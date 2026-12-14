/**
 * @file imageSearch.spec.ts
 * @description 「任务与备份 · 识图」真浏览器冒烟：选图 → Lens 识别（图床桩）→ 历史持久化 → 删除。
 *
 * 站内识别已于 12-14 下线（用户定：只认番号没意义），页面只剩 Lens / Yandex 两个外站。
 */
import { test, expect } from '@playwright/test';
import { rm } from 'node:fs/promises';
import {
  launchExtensionContext,
  suppressReleaseAnnouncementForTest,
  readExtensionId,
  extensionPageUrl,
} from '../../scripts/extensionHarness';
import { options } from './helpers/sourceSubscriptionFixture';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

test('识图页：Lens 链路、历史持久化、删除需二次确认', async ({}, info) => {
  const profile = info.outputPath('profile-image-search');
  const context = await launchExtensionContext(options(profile), { headless: true });
  try {
    await context.route(/^https?:\/\//, route => route.abort());
    await suppressReleaseAnnouncementForTest(context);

    const page = await context.newPage();
    await page.goto(
      extensionPageUrl(await readExtensionId(context), 'dashboard/dashboard.html') + '#tab-image-search',
    );

    await expect(page.locator('#image-search-root')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('.image-search-hero h3')).toHaveText('识图');
    await expect(page.locator('#image-search-history-empty')).toBeVisible();

    // 只剩两个外站，默认 Lens；站内识别已下线
    await expect(page.locator('input[name="image-search-source"]')).toHaveCount(2);
    await expect(page.getByRole('radio', { name: 'Google Lens' })).toBeChecked();

    // 选图 → 文件名回显
    await page.setInputFiles('#image-search-file', {
      name: 'SSIS-001.png',
      mimeType: 'image/png',
      buffer: PNG,
    });
    await expect(page.locator('#image-search-selected')).toBeVisible();
    await expect(page.locator('#image-search-name')).toHaveText('SSIS-001.png');

    // 上传图床桩 → 打开 Lens → 记一条「已发起」
    let imgurHits = 0;
    await context.route('https://api.imgur.com/**', route => {
      imgurHits += 1;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { link: 'https://i.imgur.com/e2e.png' } }),
      });
    });
    const opened = context.waitForEvent('page');
    await page.getByRole('button', { name: '开始识图' }).click();
    const lensPage = await opened;
    await lensPage.close();
    expect(imgurHits).toBe(1);
    await expect(page.locator('#image-search-rows .image-search-tr')).toHaveCount(1);
    await expect(page.locator('#image-search-rows .image-search-pill.is-started')).toHaveCount(1);

    await page.screenshot({ path: info.outputPath('image-search-page.png'), fullPage: true });

    // 刷新后历史仍在
    await page.reload();
    await expect(page.locator('#image-search-root')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('#image-search-rows .image-search-tr')).toHaveCount(1);

    // 删除要先确认：取消 → 还在；确认 → 少一行
    await page.locator('#image-search-rows .image-search-tr').first().getByRole('button', { name: '删除' }).click();
    await expect(page.getByRole('button', { name: '取消' })).toBeVisible();
    await page.getByRole('button', { name: '取消' }).click();
    await expect(page.locator('#image-search-rows .image-search-tr')).toHaveCount(1);

    await page.locator('#image-search-rows .image-search-tr').first().getByRole('button', { name: '删除' }).click();
    await page.getByRole('button', { name: '删除' }).last().click();
    await expect(page.locator('#image-search-history-empty')).toBeVisible();
  } finally {
    await context.close();
    await rm(profile, { recursive: true, force: true });
  }
});
