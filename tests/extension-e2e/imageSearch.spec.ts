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

test('识图页：图片地址直搜不经过图床，直接打开 Lens', async ({}, info) => {
  const profile = info.outputPath('profile-image-url');
  const context = await launchExtensionContext(options(profile), { headless: true });
  let imgurHits = 0;
  try {
    // 单一路由分流：lens 入口给本地桩（能停在发起那一跳），图床只计数不真发，其余一律 abort
    await context.route(/^https?:\/\//, route => {
      const url = route.request().url();
      if (url.startsWith('https://lens.google.com/')) {
        return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>lens stub</title>' });
      }
      if (url.startsWith('https://api.imgur.com/')) {
        imgurHits += 1;
        return route.abort();
      }
      return route.abort();
    });
    await suppressReleaseAnnouncementForTest(context);

    const page = await context.newPage();
    await page.goto(
      extensionPageUrl(await readExtensionId(context), 'dashboard/dashboard.html') + '#tab-image-search',
    );
    await expect(page.locator('#image-search-root')).toBeVisible({ timeout: 30_000 });

    const input = page.locator('#image-search-url-input');
    const start = page.locator('#image-search-url-start');

    // 初始：空地址 → 直搜禁用，提示说明互斥规则
    await expect(start).toBeDisabled();
    await expect(page.locator('#image-search-url-note')).toContainText('有本地文件时这一行不可用');

    // 缺协议 → 红字与禁用
    await input.fill('i.imgur.com/abc.jpg');
    await expect(start).toBeDisabled();
    await expect(page.locator('#image-search-url-note')).toContainText('地址要以 http:// 或 https:// 开头');

    // 合法地址 → 可点；点后打开 Lens，且不请求 Imgur
    await input.fill('https://i.imgur.com/abc.jpg');
    await expect(start).toBeEnabled();
    const opened = context.waitForEvent('page');
    await start.click();
    const lensPage = await opened;
    // Lens 自身会 302 到 google.com/search?vsrid=…：这里断言"确实进了 Lens 链路"，
    // 而且全程没有请求图床（imgurHits 见下），地址直搜才算成立。
    // 外站真跳被本地路由挡着（页面会是 chrome-error），所以这里只验「确实新开了一个标签」，
    // 拼接正确性由 buildRemoteSearchUrl 的单测钉住；这里要证的是"没有经过图床"。
    await lensPage.waitForLoadState('domcontentloaded').catch(() => {});
    await lensPage.close();
    expect(imgurHits).toBe(0);

    // 历史留一条「用图片地址直搜」，并写明走了哪个来源
    await expect(page.locator('#image-search-rows .image-search-tr')).toHaveCount(1);
    const row = page.locator('#image-search-rows .image-search-tr').first();
    await expect(row).toContainText('abc.jpg');
    await expect(row).toContainText('图片地址直搜');

    // 选本地文件后地址行整行禁用
    await page.setInputFiles('#image-search-file', {
      name: 'cover.png',
      mimeType: 'image/png',
      buffer: PNG,
    });
    await expect(input).toBeDisabled();
    await expect(start).toBeDisabled();
    await expect(page.locator('#image-search-url-note')).toContainText('清空已选文件后才能用地址直搜');
  } finally {
    await context.close();
    await rm(profile, { recursive: true, force: true });
  }
});
