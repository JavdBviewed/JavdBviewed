/**
 * @file popupImageSearch.spec.ts
 * @description popup 的「识图」按钮：点了要把管理面板深链到识图页（而不是只开首页）。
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

test('popup 识图按钮深链到 任务与备份 · 识图', async ({}, info) => {
  const profile = info.outputPath('profile-popup-image-search');
  const context = await launchExtensionContext(options(profile), { headless: true });
  try {
    await context.route(/^https?:\/\//, route => route.abort());
    await suppressReleaseAnnouncementForTest(context);
    const extensionId = await readExtensionId(context);

    const popup = await context.newPage();
    await popup.goto(extensionPageUrl(extensionId, 'popup/popup.html'));
    const button = popup.locator('#image-search-button');
    await expect(button).toBeVisible({ timeout: 30_000 });
    await expect(button).toHaveAttribute('title', '识图（以图搜番号）');

    await popup.screenshot({ path: info.outputPath('popup-top-actions.png') });
    const opened = context.waitForEvent('page');
    await button.click();
    const dashboard = await opened;

    await expect(dashboard).toHaveURL(/#tab-tasks-image-search/);
    await expect(dashboard.locator('#image-search-root')).toBeVisible({ timeout: 30_000 });
    await expect(dashboard.locator('.image-search-hero h3')).toHaveText('识图');
    await dashboard.screenshot({ path: info.outputPath('popup-to-image-search.png'), fullPage: true });
  } finally {
    await context.close();
    await rm(profile, { recursive: true, force: true });
  }
});
