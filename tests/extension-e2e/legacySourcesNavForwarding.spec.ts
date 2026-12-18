/**
 * @file legacySourcesNavForwarding.spec.ts
 * @description 真浏览器里逐条读旧「来源资料」地址最终落在哪一页
 * @module tests/extension-e2e
 *
 * 12-07 该页整页删除。导航模型层的转发由 `navModel.test.ts` 钉住，
 * 但"地址栏到底被改成什么"是外壳运行时的行为（回写 hash + 高亮 + 渲染哪一页），
 * 只有真浏览器读得出来。这一条把六支旧地址各读一次，逐条断言：
 * 落点是新家、不是首页，且地址被改写成新家地址（不留旧串）。
 */
import { test, expect, type BrowserContext } from '@playwright/test';
import path from 'node:path';
import { rm, writeFile } from 'node:fs/promises';
import { launchExtensionContext, resolveExtensionHarnessOptions, readExtensionId, extensionPageUrl, suppressReleaseAnnouncementForTest } from '../../scripts/extensionHarness';

const options = (profile: string) => resolveExtensionHarnessOptions(
  { ...process.env, JAVDB_EXTENSION_PROFILE: path.resolve(profile), JAVDB_EXTENSION_USE_CHROME_DATA: '0' },
  process.cwd(),
);

/** 旧地址 → 新家 hash 片段 + 那一页独有的界面特征。 */
const CASES: ReadonlyArray<{ legacy: string; expectHash: string; marker: string }> = [
  { legacy: '#tab-sources', expectHash: '#tab-info-records', marker: '.records-page' },
  { legacy: '#tab-sources/subscriptions', expectHash: '#tab-info-actors', marker: '[data-source-subscriptions="subscriptions"]' },
  { legacy: '#tab-sources/discoveries', expectHash: '#tab-info-new-works', marker: '[data-source-subscriptions="discoveries"]' },
  { legacy: '#tab-sources/lists/one', expectHash: '#tab-info-lists/sites/one', marker: '[data-source-lists]' },
  // 12-07 同日补回各站的拓展收藏：这一支的家从"就近落在番号库"改成收藏中心那一类，
  // 断言跟着改准（原来指番号库是因为彼时收藏汇总没有界面落点）。
  { legacy: '#tab-sources/favorites', expectHash: '#tab-info-lists/favorites', marker: '[data-site-favorites]' },
  { legacy: '#tab-sources/backup', expectHash: '#tab-tasks-backup', marker: '#exportBtn' },
];

async function openLegacy(context: BrowserContext, legacy: string) {
  const page = await context.newPage();
  await page.goto(`${extensionPageUrl(await readExtensionId(context), 'dashboard/dashboard.html')}${legacy}`);
  return page;
}

test('every removed sources-page address forwards to its new home instead of falling back to the homepage', async ({}, info) => {
  test.setTimeout(240000);
  const profile = info.outputPath('profile');
  const context = await launchExtensionContext(options(profile), { headless: true });
  const readings: Array<{ legacy: string; finalHash: string; markerShown: boolean }> = [];
  try {
    await context.route(/^https?:\/\//, route => route.abort());
    await suppressReleaseAnnouncementForTest(context);
    for (const item of CASES) {
      const page = await openLegacy(context, item.legacy);
      await expect(page.locator(item.marker)).toBeVisible({ timeout: 30000 });
      // 地址回写是异步的：等到它落成新家，落不成就当场红（不许悄悄停在旧串或退回首页）。
      await expect.poll(() => new URL(page.url()).hash, { timeout: 15000 }).toBe(item.expectHash);
      readings.push({ legacy: item.legacy, finalHash: new URL(page.url()).hash, markerShown: true });
      await page.close();
    }
    expect(readings.map(row => row.finalHash)).not.toContain('#tab-home');
    expect(readings.every(row => !row.finalHash.includes('tab-sources'))).toBe(true);
    await writeFile(info.outputPath('legacy-sources-forwarding.json'), JSON.stringify({ synthetic: true, readings }, null, 2));
  } finally {
    await context.close();
    await rm(profile, { recursive: true, force: true });
  }
});
