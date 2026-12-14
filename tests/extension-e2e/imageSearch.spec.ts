/**
 * @file imageSearch.spec.ts
 * @description 「任务与备份 · 识图」真浏览器冒烟：选图 → 站内识别 → 历史持久化 → 删除（含二次确认）。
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

test('识图页：站内识别命中、历史持久化、删除需二次确认', async ({}, info) => {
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

    // 1) 选图 → 文件名回显
    await page.setInputFiles('#image-search-file', {
      name: 'SSIS-001.png',
      mimeType: 'image/png',
      buffer: PNG,
    });
    await expect(page.locator('#image-search-selected')).toBeVisible();
    await expect(page.locator('#image-search-name')).toHaveText('SSIS-001.png');

    // 2) 站内识别 → 命中 1 条 + 历史 1 行
    await page.getByRole('button', { name: '开始识图' }).click();
    await expect(page.locator('.image-search-match')).toHaveCount(1);
    await expect(page.locator('.image-search-match strong')).toHaveText('SSIS-001');
    // 站内识别查的是本地番号库：库里没有这条 → 标「未收录」，并给原站搜索兜底
    await expect(page.locator('.image-search-match .image-search-pill')).toHaveText('未收录');
    await expect(page.locator('.image-search-match a', { hasText: '在原站搜索' })).toHaveAttribute(
      'href',
      'https://javdb.com/search?q=SSIS-001&f=all',
    );
    await expect(page.locator('#image-search-rows .image-search-tr')).toHaveCount(1);

    // 3) 文件名无番号 → 明确的「无结果」，不伪造
    await page.setInputFiles('#image-search-file', {
      name: 'clipboard.png',
      mimeType: 'image/png',
      buffer: PNG,
    });
    await page.getByRole('button', { name: '开始识图' }).click();
    await expect(page.locator('#image-search-rows .image-search-tr')).toHaveCount(2);
    await expect(page.locator('#image-search-rows .image-search-pill.is-empty')).toHaveCount(1);

    await page.screenshot({ path: info.outputPath('image-search-page.png'), fullPage: true });

    // 4) 刷新后历史仍在（chrome.storage.local 持久化）
    await page.reload();
    await expect(page.locator('#image-search-root')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('#image-search-rows .image-search-tr')).toHaveCount(2);

    // 5) 删除要先确认：点取消 → 行还在；再点删除 → 确认 → 行少了
    await page.locator('#image-search-rows .image-search-tr').first().getByRole('button', { name: '删除' }).click();
    await expect(page.getByRole('button', { name: '取消' })).toBeVisible();
    await page.getByRole('button', { name: '取消' }).click();
    await expect(page.locator('#image-search-rows .image-search-tr')).toHaveCount(2);

    await page.locator('#image-search-rows .image-search-tr').first().getByRole('button', { name: '删除' }).click();
    await page.getByRole('button', { name: '删除' }).last().click();
    await expect(page.locator('#image-search-rows .image-search-tr')).toHaveCount(1);

    // 6) 筛选：按「无结果」过滤只剩 1 行
    await page.getByRole('button', { name: '无结果' }).click();
    await expect(page.locator('#image-search-rows .image-search-tr')).toHaveCount(1);

    // 7) Lens 真实链路：先传图床换公网地址，再按参考项目的入口拼 URL 打开
    let imgurHits = 0;
    await context.route('https://api.imgur.com/**', route => {
      imgurHits += 1;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { link: 'https://i.imgur.com/e2e.png' } }),
      });
    });
    // Lens 会被 Google 302 到 /search?vsrid=…，这里把入口页固定住，才能断言"拼出来的地址对不对"
    await context.route('https://lens.google.com/**', route =>
      route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body>lens stub</body></html>' }),
    );
    await page.getByRole('button', { name: '全部' }).click();
    await page.setInputFiles('#image-search-file', {
      name: 'SSIS-002.png',
      mimeType: 'image/png',
      buffer: PNG,
    });
    await page.getByRole('radio', { name: 'Google Lens' }).check();
    const opened = context.waitForEvent('page');
    await page.getByRole('button', { name: '开始识图' }).click();
    const lensPage = await opened;
    // 真实 Lens 会把入口 302 到 /search?vsrid=…，所以这里断言"确实走到了 Google 识图结果页"，
    // 拼出来的入口地址本身由 imageSearchProviders.test.ts 逐字锁定。
    expect(imgurHits).toBe(1);
    expect(lensPage.url()).toMatch(/^https:\/\/www\.google\.com\/search\?vsrid=/);
    await lensPage.close();
    await expect(page.locator('#image-search-rows .image-search-pill.is-started')).toHaveCount(1);
  } finally {
    await context.close();
    await rm(profile, { recursive: true, force: true });
  }
});
