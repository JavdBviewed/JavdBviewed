/**
 * @file multisiteFeatureMount.spec.ts
 * @description AVMOO / JAVLibrary 注入面板合成巡检：真实 MV3 扩展挂载两站合成列表页，
 *   核对五功能落位契约——排序行、封面源图替换、播放入口（封面左下）、封面定位宿主。
 *   合成结构取自 tests/fixtures（低置信契约），真站 DOM 以 ego 浏览器实勘为准。
 * @module tests/extension-e2e
 */
import { test, expect, type Page } from '@playwright/test';
import path from 'node:path';
import {
  extensionPageUrl,
  launchExtensionContext,
  readExtensionId,
  resolveExtensionHarnessOptions,
  suppressReleaseAnnouncementForTest,
} from '../../scripts/extensionHarness';
import { avmooCard } from '../fixtures/avmoo';
import { javlibraryList } from '../fixtures/javlibrary';

const AVMOO = 'https://avmoo.shop';
const JAVLIBRARY = 'https://www.javlibrary.com';

const avmooBody = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="background:#fff;color:#000"><div class="masonry-wall">${avmooCard()}</div></body></html>`;
const javlibraryBody = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="background:#fff;color:#000"><div class="videothumblist"><div class="video"><a href="/cn/?v=ABC-001"><img src="/cn/pic/thumb/ps.jpg" title="ABC-001 Synthetic Title"></a><div class="id">ABC-001</div><div class="title">ABC-001 Synthetic Title</div></div></div><a class="page next" href="/cn/?p=2">Next</a></body></html>`;

/** 打开扩展仪表盘并打开功能开关（播放入口默认关，巡检显式开）。 */
async function enableFeatures(context: import('@playwright/test').BrowserContext): Promise<void> {
  const dash = await context.newPage();
  await dash.goto(`${extensionPageUrl(await readExtensionId(context), 'dashboard/dashboard.html')}#tab-records`);
  await dash.evaluate(async () => {
    const { settings = {} } = await chrome.storage.local.get('settings');
    await chrome.storage.local.set({
      settings: {
        ...settings,
        listEnhancement: { ...settings.listEnhancement, enabled: true, sorting: { ...settings.listEnhancement?.sorting, enabled: true }, enableActorWatermark: true, popularityEffects: { ...settings.listEnhancement?.popularityEffects, enabled: true }, enableCardBeautify: true },
        videoEnhancement: { ...settings.videoEnhancement, enableInlinePlayer: true },
      },
    });
  });
  await dash.close();
}

/** 播放入口必须落在封面盒内（左下），不溢出封面。 */
async function expectEntryOnCover(page: Page, coverSelector: string): Promise<void> {
  const geometry = await page.evaluate((sel) => {
    const card = document.querySelector('.movie-card, .video');
    const entry = card?.querySelector('[data-jdb-inline-entry]');
    const cover = card?.querySelector(sel);
    if (!entry || !cover) return null;
    const er = entry.getBoundingClientRect();
    const cr = cover.getBoundingClientRect();
    return { inside: er.top >= cr.top - 1 && er.bottom <= cr.bottom + 2 && er.left >= cr.left - 1 && er.right <= cr.right + 2, entry: { top: er.top, left: er.left }, cover: { top: cr.top, left: cr.left } };
  }, coverSelector);
  expect(geometry, '播放入口应存在').not.toBeNull();
  expect(geometry!.inside, `播放入口应在封面内：${JSON.stringify(geometry)}`).toBe(true);
}

test('mounts AVMOO injected features on the synthetic list', async ({}, info) => {
  const profile = info.outputPath('profile');
  const options = resolveExtensionHarnessOptions(
    { ...process.env, JAVDB_EXTENSION_PROFILE: path.resolve(profile), JAVDB_EXTENSION_USE_CHROME_DATA: '0' },
    process.cwd(),
  );
  const context = await launchExtensionContext(options, { headless: true });
  try {
    await context.route(/^https?:\/\//, (route) => {
      const url = route.request().url();
      if (url.startsWith(`${AVMOO}/`)) return route.fulfill({ contentType: 'text/html', body: avmooBody });
      return route.abort();
    });
    await suppressReleaseAnnouncementForTest(context);
    await enableFeatures(context);
    const page = await context.newPage();
    await page.goto(`${AVMOO}/ja/released`);
    await expect(page.locator('.x-avmoo-sort-row')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-jdb-inline-entry]')).toHaveCount(1, { timeout: 30_000 });
    // 封面源图替换：ps.jpg → pl.jpg
    await expect(page.locator('.movie-card img.poster')).toHaveAttribute('src', /pl\.jpg$/, { timeout: 10_000 });
    // 封面定位宿主（替换元素封面归一）
    await expect(page.locator('.x-jdb-cover-host')).toHaveCount(1, { timeout: 10_000 });
    await expectEntryOnCover(page, '.x-jdb-cover-host');
  } finally {
    await context.close();
  }
});

test('mounts JAVLibrary injected features on the synthetic list', async ({}, info) => {
  const profile = info.outputPath('profile');
  const options = resolveExtensionHarnessOptions(
    { ...process.env, JAVDB_EXTENSION_PROFILE: path.resolve(profile), JAVDB_EXTENSION_USE_CHROME_DATA: '0' },
    process.cwd(),
  );
  const context = await launchExtensionContext(options, { headless: true });
  try {
    await context.route(/^https?:\/\//, (route) => {
      const url = route.request().url();
      if (url.startsWith(`${JAVLIBRARY}/`)) return route.fulfill({ contentType: 'text/html', body: javlibraryBody });
      return route.abort();
    });
    await suppressReleaseAnnouncementForTest(context);
    await enableFeatures(context);
    const page = await context.newPage();
    await page.goto(`${JAVLIBRARY}/cn/`);
    await expect(page.locator('.x-javlibrary-sort-row')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-jdb-inline-entry]')).toHaveCount(1, { timeout: 30_000 });
    await expectEntryOnCover(page, '.video > a');
  } finally {
    await context.close();
  }
});