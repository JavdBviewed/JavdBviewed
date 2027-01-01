/** @file statusFaviconPush.spec.ts @description 真实 MV3 下 115 推送失败时影片页标签图标切失败红标 @module tests/extension-e2e */
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import path from 'node:path';
import { rm } from 'node:fs/promises';
import {
  launchExtensionContext,
  resolveExtensionHarnessOptions,
  seedExtensionStorage,
  suppressReleaseAnnouncementForTest,
} from '../../scripts/extensionHarness';

const MAGNET = `magnet:?xt=urn:btih:${'1'.repeat(40)}`;
const PAGE_HTML = `<!doctype html><html><head><link rel="icon" href="https://www.javbus.com/favicon.ico"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body><div class="container"><h3>ABC-001 Synthetic movie</h3><div class="movie"><div class="info"><p><span class="header">ID:</span>ABC-001</p></div></div></div>
<table id="magnet-table"><tbody><tr><td><a href="${MAGNET}">ABC-001 HD</a></td><td>1 GB</td><td>2026-01-01</td></tr></tbody></table></body></html>`;

async function iconHref(page: Page): Promise<string> {
  return page.evaluate(() => document.querySelector<HTMLLinkElement>('link[rel*="icon"]')?.href ?? '');
}

test('115 推送失败后影片页标签图标切成红色失败图标', async ({}, info) => {
  const profile = info.outputPath('profile');
  const context = await launchExtensionContext(
    resolveExtensionHarnessOptions({ ...process.env, JAVDB_EXTENSION_PROFILE: path.resolve(profile), JAVDB_EXTENSION_USE_CHROME_DATA: '0' }, process.cwd()),
    { headless: true },
  );
  try {
    await context.route(/^https?:\/\//, (route) => {
      const url = new URL(route.request().url());
      if (!['GET', 'HEAD'].includes(route.request().method())) return route.abort();
      if (url.origin === 'https://www.javbus.com') return route.fulfill({ contentType: 'text/html', body: PAGE_HTML });
      return route.abort();
    });
    await suppressReleaseAnnouncementForTest(context);
    await seedExtensionStorage(context, {
      settings: {
        userExperience: {
          enableMagnetSearch: true,
          enableVisitRecording: true,
          enableVisitRecordingDetail: true,
          enableStatusFavicon: true,
        },
        // 115 功能开启但没有登录凭证：推送按钮可点，推送会在获取 access_token 时失败
        drive115: {
          enabled: true,
          downloadDir: '10',
          downloadDirName: 'Movies',
          skipManualPushDirectoryPicker: true,
          v2AccessToken: '',
          v2RefreshToken: '',
        },
      },
    });

    const page = await context.newPage();
    await page.goto('https://www.javbus.com/ABC-001');
    const panel = page.locator('[data-site-native-magnets]');
    await expect(panel).toHaveCount(1, { timeout: 30_000 });

    // 访问详情页自动录入「已浏览」，黄色图标先出现
    await page.waitForFunction(() => document.querySelector<HTMLLinkElement>('link[rel*="icon"]')?.href.includes('switch-browsed.png'), null, { timeout: 30_000 });

    await panel.getByRole('button', { name: /磁链工具/ }).click();
    await panel.getByRole('button', { name: '推送115', exact: true }).click();

    // 推送失败（缺少 115 凭证）后切红色失败图标
    await expect(panel).toContainText('推送失败', { timeout: 30_000 });
    await page.waitForFunction(() => document.querySelector<HTMLLinkElement>('link[rel*="icon"]')?.href.includes('switch-red.png'), null, { timeout: 30_000 });
    expect(await iconHref(page)).toContain('assets/switch-red.png');
    // 验证红色图标确实是页面可加载的扩展资源（manifest 的 assets/* 通配覆盖新图标）
    const iconStatus = await page.evaluate(async () => {
      const link = document.querySelector<HTMLLinkElement>('link[rel*="icon"]');
      if (!link) return 0;
      return (await fetch(link.href, { cache: 'no-store' })).status;
    });
    expect(iconStatus).toBe(200);
    await page.screenshot({ path: info.outputPath('favicon-failed.png') });
  } finally {
    await context.close();
    await rm(profile, { recursive: true, force: true });
  }
});
