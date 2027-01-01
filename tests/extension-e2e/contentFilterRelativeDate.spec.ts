/**
 * @file contentFilterRelativeDate.spec.ts
 * @description 内容过滤发行日期：相对今天 + 英文日期格式 + 日期晚到重评真浏览器回归。
 *              页面按运行时“今天”生成卡片日期：
 *              - REL-OLD / REL-EN-OLD（MM/DD/YYYY）早于一年前 → 必须隐藏；
 *              - REL-RECENT（一个月前）晚于一年前 → 保留；
 *              - REL-LATE 首次无 .meta → 标记待补日期，随后插入旧日期 .meta → 必须被隐藏。
 * @module tests/extension-e2e
 */
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import path from 'node:path';
import {
  launchExtensionContext,
  readExtensionId,
  resolveExtensionHarnessOptions,
  seedExtensionStorage,
  suppressReleaseAnnouncementForTest,
} from '../../scripts/extensionHarness';

const SITE_ORIGIN = 'https://javdb.com';

function pad(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function ymd(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function mdy(date: Date): string {
  return `${pad(date.getMonth() + 1)}/${pad(date.getDate())}/${date.getFullYear()}`;
}

function relativeToToday(): { oldYmd: string; oldMdy: string; recentYmd: string } {
  const now = new Date();
  const old = new Date(now.getFullYear() - 2, now.getMonth(), now.getDate() - 10);
  const recent = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 30);
  return { oldYmd: ymd(old), oldMdy: mdy(old), recentYmd: ymd(recent) };
}

function makeRelativeRule(): Record<string, unknown> {
  return {
    id: 'e2e-relative-year',
    name: '超过一年前隐藏',
    keyword: '',
    isRegex: false,
    caseSensitive: false,
    action: 'hide',
    enabled: true,
    fields: ['release-date'],
    releaseDateRange: { enabled: true, comparison: 'before', relative: { amount: 1, unit: 'year' } },
  };
}

function makeFixtureSettings(): Record<string, unknown> {
  return {
    userExperience: { enableContentFilter: true, enableListEnhancement: false },
    display: { hideViewed: false, hideBrowsed: false, hideWant: false, hideVR: false },
    listEnhancement: {
      enabled: false,
      enableActorPenetration: false,
      enableCategoryFilter: false,
      enableScrollPaging: false,
      showStatusBadge: false,
      enableStatusQuickAction: false,
      enableListFavoriteQuickAction: false,
      enableVideoPreview: false,
      resourceTags: false,
      enableClickEnhancement: false,
    },
    contentFilter: { enabled: true, showFilteredCount: false, keywordRules: [makeRelativeRule()] },
    telemetry: { enabled: false },
    cloudSync: { enabled: false, autoSync: false },
  };
}

function renderCard(code: string, dateText: string | null, note: string): string {
  const meta = dateText === null ? '' : `<div class="meta">${dateText}</div>`;
  const title = `${code} ${note}`;
  return `<div class="item" data-code="${code}">
    <a href="/v/${code}" title="${title}" class="box">
      <div class="video-title"><strong>${code}</strong> ${note}</div>
      ${meta}
    </a>
  </div>`;
}

function renderFixturePage(): string {
  const { oldYmd, oldMdy, recentYmd } = relativeToToday();
  const cards = [
    renderCard('REL-OLD', oldYmd, '两年前旧片'),
    renderCard('REL-EN-OLD', oldMdy, '英文日期旧片'),
    renderCard('REL-RECENT', recentYmd, '最近一月新片'),
    renderCard('REL-LATE', null, '日期晚到'),
  ].join('\n');
  return `<!doctype html>
<html lang="zh-Hant">
<head><meta charset="utf-8"><title>内容过滤相对日期 E2E</title>
<style>.item{min-height:120px;display:block}.movie-list{display:block}</style></head>
<body>
  <nav class="navbar"><div class="navbar-brand"><a class="navbar-item" href="https://javdb.com"><span>JavDB</span></a></div></nav>
  <main class="container"><div class="movie-list" id="main-list">${cards}</div></main>
</body>
</html>`;
}

test.describe('内容过滤 · 相对今天 / 英文日期 / 日期晚到重评', () => {
  test('早于一年前的旧片在新旧日期格式下都被隐藏，日期晚到后也会重评隐藏', async ({}, testInfo: TestInfo) => {
    test.setTimeout(180_000);
    const profile = testInfo.outputPath('profile');
    const options = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: path.resolve(profile),
    }, process.cwd());
    const context = await launchExtensionContext(options, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS === '1',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
      contextOptions: { viewport: { width: 1280, height: 800 } },
    });

    try {
      await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      await seedExtensionStorage(context, { settings: makeFixtureSettings() });

      const page: Page = await context.newPage();
      await page.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (url.protocol !== 'http:' && url.protocol !== 'https:') {
          await route.continue();
          return;
        }
        if (url.origin !== SITE_ORIGIN) {
          await route.abort();
          return;
        }
        if (url.pathname.startsWith('/v/')) {
          await route.fulfill({ status: 404, contentType: 'text/plain', body: 'detail route not used' });
          return;
        }
        await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: renderFixturePage() });
      });

      await page.goto(`${SITE_ORIGIN}/?page=1`, { waitUntil: 'domcontentloaded' });

      // 相对今天：两年前（ISO 与 MM/DD/YYYY 两种格式）都隐藏；一个月前保留
      await expect(page.locator('.item[data-code="REL-OLD"]')).toHaveClass(/content-filter-hidden/, { timeout: 40_000 });
      await expect(page.locator('.item[data-code="REL-EN-OLD"]')).toHaveClass(/content-filter-hidden/, { timeout: 25_000 });
      await expect(page.locator('.item[data-code="REL-RECENT"]')).not.toHaveClass(/content-filter-hidden/);
      await expect(page.locator('.item[data-code="REL-RECENT"]')).toHaveAttribute('data-filter-processed', 'true');

      // 日期晚到：首次缺日期挂待补日期标，插入旧日期 .meta 后自动重评隐藏
      const late = page.locator('.item[data-code="REL-LATE"]');
      await expect(late).toHaveAttribute('data-filter-processed', 'true', { timeout: 25_000 });
      await expect(late).toHaveAttribute('data-filter-pending-date', 'true');
      const { oldYmd } = relativeToToday();
      await page.evaluate((dateText) => {
        const card = document.querySelector('.item[data-code="REL-LATE"] a');
        if (!card) throw new Error('late card missing');
        const meta = document.createElement('div');
        meta.className = 'meta';
        meta.textContent = dateText;
        card.appendChild(meta);
      }, oldYmd);
      await expect(late).toHaveClass(/content-filter-hidden/, { timeout: 25_000 });
      await expect(late).not.toHaveAttribute('data-filter-pending-date', 'true');
      await expect(late).toHaveAttribute('data-filter-processed', 'true');
    } finally {
      await context.close();
    }
  });
});
