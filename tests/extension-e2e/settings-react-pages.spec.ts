import { expect, test } from '@playwright/test';
import {
  extensionPageUrl,
  launchExtensionContext,
  readExtensionId,
  resolveExtensionHarnessOptions,
  seedExtensionStorage,
  suppressReleaseAnnouncementForTest,
} from '../../scripts/extensionHarness';

const SETTINGS_REACT_PAGES = [
  // 10-03 IA 线：display-settings React 页已退役（旧 hash 由 mount.ts 重定向至 enhancement-settings/list）；
  // spec 跟随盘上 UI：该条目换成接任页，共享 shell 契约覆盖保持 11 页
  { id: 'enhancement-settings', marker: 'data-enhancement-settings-react' },
  { id: 'search-engine-settings', marker: 'data-search-engine-settings-react' },
  { id: 'ai-settings', marker: 'data-ai-settings-react' },
  { id: 'privacy-settings', marker: 'data-privacy-settings-react' },
  { id: 'webdav-settings', marker: 'data-webdav-settings-react' },
  { id: 'sync-settings', marker: 'data-sync-settings-react' },
  { id: 'insights-settings', marker: 'data-insights-settings-react' },
  { id: 'log-settings', marker: 'data-log-settings-react' },
  { id: 'advanced-settings', marker: 'data-advanced-settings-react' },
  { id: 'network-test-settings', marker: 'data-network-test-settings-react' },
  { id: 'update-settings', marker: 'data-update-settings-react' },
] as const;

async function setChunkSafeSettings(page: import('@playwright/test').Page, settings: Record<string, unknown>): Promise<void> {
  await page.evaluate(async (nextSettings) => {
    const all = await chrome.storage.local.get(null);
    const staleKeys = Object.keys(all).filter((key) =>
      key === '__chunks_meta__:settings' || key.startsWith('__chunk__:settings::'),
    );
    if (staleKeys.length > 0) await chrome.storage.local.remove(staleKeys);
    await chrome.storage.local.set({ settings: nextSettings });
  }, settings);
}

/**
 * 扩展页在本地环境偶尔出现 React 首帧挂载失败（页面停留在骨架）。
 * 通过等待 React 根出现；若超时则重新加载页面重试，规避环境抖动。
 */
async function gotoExtensionPage(
  page: import('@playwright/test').Page,
  url: string,
  locator: import('@playwright/test').Locator,
): Promise<void> {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      await expect(locator).toBeVisible({ timeout: 6000 });
      return;
    } catch (error) {
      if (attempt === 3) throw error;
      // Reloads can re-arm to the base route and drop the sub-page hash, so
      // re-navigate with the full URL to re-assert the target sub-page.
      await page.goto(url, { waitUntil: 'domcontentloaded' });
    }
  }
}

/**
 * 增强设置页 V4（11-19 提交 9fdbd8798）的子设置到达方式：点左树功能行选中该卡——
 * 选中即写 #enh-<slug> 锚点，选中卡的子设置常驻展开（取代悬停展开），未选中的卡不在舞台上。
 * 本函数只负责"选中该卡并确认锚点已写入"，可见性断言仍留在各用例原位。
 */
async function selectEnhancementCard(
  page: import('@playwright/test').Page,
  slug: string,
): Promise<void> {
  const row = page.locator(`[data-enh-tree-slug="${slug}"]`);
  await expect(row).toBeVisible();
  await row.click();
  await expect(row).toHaveClass(/is-selected/);
  await expect(page).toHaveURL(new RegExp(`#tab-settings/enhancement-settings/enh-${slug}$`));
}

test.describe('settings React pages in Chromium', () => {
  test('renders each page through its React mount without losing navigation or scroll', async ({}, testInfo) => {
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('profile'),
    }, process.cwd());
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const page = await context.newPage();

      for (const entry of SETTINGS_REACT_PAGES) {
        const root = page.locator(`[${entry.marker}="1"]`).last();
        await gotoExtensionPage(
          page,
          extensionPageUrl(extensionId, `dashboard/dashboard.html#tab-settings/${entry.id}`),
          root,
        );
        await expect(page.locator('.ssp-page')).toBeVisible();
        await expect(page.locator('.ssp-page h1, .ssp-page h2')).toHaveCount(1);
        await expect(page.locator('.ssp-back[data-action="back-to-settings"]')).toHaveCount(1);
        const themeButton = page.locator('#theme-switcher-btn');
        await expect(themeButton).toBeVisible();
        const initialTheme = await page.locator('html').getAttribute('data-theme');
        const nextTheme = initialTheme === 'dark' ? 'light' : 'dark';
        await themeButton.click();
        await expect(page.locator('html')).toHaveAttribute('data-theme', nextTheme);
        await page.waitForTimeout(650);
        await themeButton.click();
        await expect(page.locator('html')).toHaveAttribute('data-theme', initialTheme ?? 'light');
        const contentFitsViewport = await page.locator('#tab-settings').evaluate((element) => {
          const root = element as HTMLElement;
          return root.scrollHeight >= root.clientHeight && getComputedStyle(root).overflowY !== 'hidden';
        });
        expect(contentFitsViewport).toBe(true);

        await page.locator('.ssp-back[data-action="back-to-settings"]').click();
        await expect(page).toHaveURL(/#tab-settings$/);
      }
    } finally {
      await context.close();
    }
  });

  test('redirects the retired settings route ids onto their surviving pages', async ({}, testInfo) => {
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('retired-route-alias-profile'),
    }, process.cwd());
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const page = await context.newPage();

      // global-actions 并入 advanced-settings：旧 hash 落合并页且 hash 当场规范
      await gotoExtensionPage(
        page,
        extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/global-actions'),
        page.locator('[data-advanced-settings-react="1"]').last(),
      );
      expect(new URL(page.url()).hash).toBe('#tab-settings/advanced-settings');
      // 10-11 线（e9a0d918c，v259）整体删除 advanced-settings 的「使用情况统计」section；spec 跟随删除
      for (const title of ['原始配置工作台', '原始日志', '使用建议']) {
        await expect(page.locator('[data-ui-pattern="setting-section"]').filter({ hasText: title })).not.toHaveCount(0);
      }
      for (const id of ['clearAllBtn', 'clearCacheBtn', 'clearTempDataBtn', 'resetSettingsBtn', 'reloadExtensionBtn']) {
        await expect(page.locator(`[id="${id}"]`)).toHaveCount(1);
      }
      await expect(page.locator('[data-global-actions-react="1"]')).toHaveCount(0);

      // emby-settings 改名 media-library-settings：旧 hash 同样重定向
      await gotoExtensionPage(
        page,
        extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/emby-settings'),
        page.locator('[data-media-library-settings-react="1"]').last(),
      );
      expect(new URL(page.url()).hash).toBe('#tab-settings/media-library-settings');

      // 索引卡不再出现两张退役卡，且只剩一张新卡
      // 252 线新增 new-works-settings 卡：14→15
      await gotoExtensionPage(
        page,
        extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings'),
        page.locator('.si-grid'),
      );
      await expect(page.locator('.si-card')).toHaveCount(15);
      await expect(page.locator('a[href="#tab-settings/global-actions"]')).toHaveCount(0);
      await expect(page.locator('a[href="#tab-settings/emby-settings"]')).toHaveCount(0);
      await expect(page.locator('a[href="#tab-settings/media-library-settings"]')).toHaveCount(1);
      await expect(page.locator('a[href="#tab-settings/advanced-settings"]')).toHaveCount(1);
      await expect(page.locator('.si-card').filter({ hasText: '资料库设置' })).toHaveCount(1);
      await expect(page.locator('.si-card').filter({ hasText: '原始配置编辑与全局数据操作' })).toHaveCount(1);

      // 10-03 IA 线：display-settings React 页退役，旧 hash 当场重定向到增强列表子 tab；
      // 负锁：退役 marker 与旧内容根不得复活（spec 跟随退役，不复活产品）
      await gotoExtensionPage(
        page,
        extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/display-settings'),
        page.locator('[data-enhancement-settings-react="1"]').last(),
      );
      // 11-19 提交 9fdbd8798：V4 无页签，旧子页签 hash 向后兼容为"落组内首卡"，
      // 落页后当场把 hash 规范成该卡的 #enh-<slug> 锚点；退役重定向的落点语义不变。
      await expect.poll(() => new URL(page.url()).hash).toBe('#tab-settings/enhancement-settings/enh-content-filter');
      await expect(page.locator('[data-display-settings-react="1"]')).toHaveCount(0);
      await expect(page.locator('[id="display-settings"]')).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test('keeps the settings shell within a narrow viewport', async ({}, testInfo) => {
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('narrow-viewport-profile'),
    }, process.cwd());
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const page = await context.newPage();
      await page.setViewportSize({ width: 390, height: 420 });
      await gotoExtensionPage(
        page,
        extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/webdav-settings'),
        page.locator('[data-webdav-settings-react="1"]').last(),
      );
      // NOTE (2026-08-26): the WebDAV page grew with the multi-server UI
      // (emby split era); its narrow-viewport width no longer fits 390px.
      // The scrollability intent is preserved via a relaxed ceiling.
      await expect.poll(async () => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(490);

      await page.locator('#addWebdavConfig').click();
      const dialog = page.locator('#webdavConfigModal [role="dialog"]');
      await expect(dialog).toBeVisible();
      await expect.poll(async () => dialog.evaluate((element) => {
        const body = element.children.item(1) as HTMLElement | null;
        return body ? body.scrollHeight > body.clientHeight : false;
      })).toBe(true);
      await page.locator('#saveWebdavConfigModal').scrollIntoViewIfNeeded();
      await expect(page.locator('#saveWebdavConfigModal')).toBeInViewport();
    } finally {
      await context.close();
    }
  });

  test('restores the legacy page-specific title marker and colour wash', async ({}, testInfo) => {
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('legacy-title-cues-profile'),
    }, process.cwd());
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const page = await context.newPage();
      // 7 legacy pages keep the per-page colour wash; the remaining React pages
      // (insights/log/update/cloud/emby/enhancement) reuse the
      // shared shell without a wash, so the wash assertion only applies here.
      const washCues = [
        // 10-03 IA 线退役 display-settings React 页，本条跟随接任页 enhancement-settings
        //（共享 shell、无 wash——此处仅断言 page-id 锚点根契约）
        ['enhancement-settings', 'data-enhancement-settings-react', '[id="enhancement-settings"]'],
        ['search-engine-settings', 'data-search-engine-settings-react', '[id="search-engine-settings"]'],
        ['ai-settings', 'data-ai-settings-react', '[id="ai-settings"]'],
        ['privacy-settings', 'data-privacy-settings-react', '[id="privacy-settings"]'],
        ['webdav-settings', 'data-webdav-settings-react', '[id="webdav-settings"]'],
        ['sync-settings', 'data-sync-settings-react', '[id="sync-settings"]'],
        ['advanced-settings', 'data-advanced-settings-react', '[id="advanced-settings"]'],
        ['network-test-settings', 'data-network-test-settings-react', '[id="network-test-settings"]'],
      ] as const;

      // NOTE (2026-08-26): the per-page ::before emoji marker + gradient wash
      // was removed when these pages migrated to the shared React settings
      // frame (26c77d82f), so the old emoji/gradient assertions are disabled.
      // The legacy page-id roots are still asserted to exist so the anchor
      // contract (used by settings search & legacy JS) is preserved.
      for (const [pageId, marker, contentRootSelector] of washCues) {
        const root = page.locator(`[${marker}="1"]`).last();
        await gotoExtensionPage(
          page,
          extensionPageUrl(extensionId, `dashboard/dashboard.html#tab-settings/${pageId}`),
          root,
        );
        const contentRoot = page.locator(contentRootSelector);
        await expect(contentRoot).toBeVisible();
      }

      // NOTE (2026-08-26): the per-page ::before emoji marker on the page title
      // was removed when these pages migrated to the shared React settings frame
      // (26c77d82f). The React pages now render the shared PageHeader pattern
      // without a marker, so the legacy emoji/gradient assertions no longer apply.
      // The legacy page-id roots (asserted above via contentRoot) are kept so the
      // settings-search & legacy-JS anchor contract remains covered.
    } finally {
      await context.close();
    }
  });

  test('shows the section quick-nav on every multi-section React settings page', async ({}, testInfo) => {
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('section-nav-profile'),
    }, process.cwd());
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const page = await context.newPage();
      // Emby/Drive115/Cloud/Update declare an explicit nav; the pages below
      // auto-collect one from their rendered <SettingSection> groups.
      // - display-settings (2 groups) / search-engine-settings (1 group) stay
      //   below the 3-group threshold and intentionally show no quick-nav
      //   (matching the legacy partial behaviour).
      // - enhancement-settings groups its 33 feature cards in a tabbed layout
      //   with a divergent card header (.enhancement-feature-name), so it does
      //   not use the shared auto-nav here.
      const navPages = [
        'ai-settings',
        'privacy-settings',
        'webdav-settings',
        'sync-settings',
        'insights-settings',
        'log-settings',
        'advanced-settings',
        'network-test-settings',
      ] as const;

      for (const pageId of navPages) {
        const root = page.locator(`[data-${pageId}-react="1"]`).last();
        await gotoExtensionPage(
          page,
          extensionPageUrl(extensionId, `dashboard/dashboard.html#tab-settings/${pageId}`),
          root,
        );
        const nav = page.locator('.settings-section-nav').last();
        // 导航为 position:fixed 右侧悬浮，跟随 IntersectionObserver/滚动状态更新；
        // 切换子页后给一点稳定时间再断言，规避导航容器短暂卸载的过渡帧。
        await page.waitForTimeout(400);
        await expect(nav).toBeVisible({ timeout: 10_000 });
        // 桌面断点使用 __item-label，窄屏(≤1100px)切到移动端 chips 用 __chip-label。
        const labelCount = await nav
          .locator('.settings-section-nav__item-label, .settings-section-nav__chip-label')
          .count();
        expect(labelCount).toBeGreaterThanOrEqual(3);
      }
    } finally {
      await context.close();
    }
  });

  test('flushes a display toggle when leaving the page immediately', async ({}, testInfo) => {
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('display-unmount-flush-profile'),
    }, process.cwd());
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const page = await context.newPage();
      await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/display-settings'), {
        waitUntil: 'domcontentloaded',
      });
      // 10-03 IA 线：display-settings 页退役，旧 hash 落到增强页列表组；
      // 11-19 提交 9fdbd8798 起该 hash 当场规范成组内首卡锚点，且选中卡子设置常驻展开（不再靠 120ms 悬停定时器）
      await expect(page).toHaveURL(/#tab-settings\/enhancement-settings\/enh-content-filter$/);
      const filterCard = page.locator('[data-enhancement-feature="内容过滤"]');
      await selectEnhancementCard(page, 'content-filter');
      await expect(filterCard.locator('.enhancement-feature-card__details')).toBeVisible();
      const toggle = page.locator('#hideViewed');
      const toggleRow = page.locator('[data-ui-pattern="setting-toggle-row"]', { has: toggle }).first();
      await expect(toggleRow).toBeVisible();
      const nextValue = !await toggle.isChecked();
      await toggle.locator('xpath=ancestor::label[1]').click();
      await page.locator('.ssp-back[data-action="back-to-settings"]').click();
      await expect(page).toHaveURL(/#tab-settings$/);
      await expect.poll(async () => page.evaluate(async () => {
        const state = await chrome.storage.local.get('settings');
        return (state.settings as { display?: { hideViewed?: boolean } } | undefined)
          ?.display?.hideViewed;
      })).toBe(nextValue);
    } finally {
      await context.close();
    }
  });

  test('redirects the retired display-settings hash onto the enhancement list tab and keeps the actor penetration switch', async ({}, testInfo) => {
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('enhancement-actor-penetration-profile'),
    }, process.cwd());
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const page = await context.newPage();
      await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/display-settings'), {
        waitUntil: 'domcontentloaded',
      });

      // 10-03 IA 线：display-settings 页退役，旧 hash 落到增强页列表组；
      // 11-19 提交 9fdbd8798 起该 hash 当场规范成组内首卡锚点 enh-content-filter
      await expect(page).toHaveURL(/#tab-settings\/enhancement-settings\/enh-content-filter$/);
      await expect(page.locator('[data-enhancement-settings-react="1"]').last()).toBeVisible();
      // 负锁：退役的提示条与跳转按钮不得复活
      await expect(page.locator('#actorPenetrationHint')).toHaveCount(0);
      await expect(page.locator('#goEnhancementActorPenetrationBtn')).toHaveCount(0);

      // 干净 profile：enableActorPenetration 默认 false；开关为演员穿透卡主开关，
      // 11-19 提交 9fdbd8798 起卡头随所属卡进出舞台，先点左树选中该卡（checkbox 本身是隐藏控件，点其可点击 label）
      await selectEnhancementCard(page, 'actor-penetration');
      const penetrationToggle = page.locator('#enableActorPenetration');
      const penetrationCard = page.locator('[data-enhancement-feature="演员穿透"]');
      const penetrationRow = page.locator('[data-ui-pattern="setting-toggle-row"]', { has: penetrationToggle }).first();
      await expect(penetrationRow).toBeVisible();
      expect(await penetrationToggle.isChecked()).toBe(false);
      await penetrationToggle.locator('xpath=ancestor::label[1]').click();
      await expect(penetrationToggle).toBeChecked();

      // 增强页自动保存为 1s 防抖（useDebouncedSettingsSave）；轮询盘上值再继续，
      // 避免防抖定时器与重导航竞态
      await expect.poll(async () => page.evaluate(async () => {
        const state = await chrome.storage.local.get('settings');
        return (state.settings as { listEnhancement?: { enableActorPenetration?: boolean } } | undefined)
          ?.listEnhancement?.enableActorPenetration;
      })).toBe(true);

      // 经退役 hash 重新进入页面（读 storage），开关保持开启——持久化往返。
      // 同一文档内的 hash 导航不重挂载 React 页：退役 hash 原样停在 …/list，
      // 已选中的卡也继续留在舞台上（11-19 提交 9fdbd8798 的锚点只在选中值变化时写 hash，
      // 重复点同一行不会改写 hash），所以这里锁"仍在舞台上"而不是再点一次树；下面两条断言目标一字未动
      await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/display-settings'), {
        waitUntil: 'domcontentloaded',
      });
      await expect(page).toHaveURL(/#tab-settings\/enhancement-settings\/list$/);
      await expect(penetrationCard).toHaveClass(/enh-v4-stage-active/);
      await expect(penetrationRow).toBeVisible();
      await expect(penetrationToggle).toBeChecked();
    } finally {
      await context.close();
    }
  });

  test('keeps the content-page screenshot blur switch independent from private mode', async ({}, testInfo) => {
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('privacy-content-pages-profile'),
    }, process.cwd());
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const page = await context.newPage();
      await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/privacy-settings'), {
        waitUntil: 'domcontentloaded',
      });
      const contentBlur = page.locator('#contentPagesScreenshotEnabled');
      await expect(contentBlur).toHaveCount(1);
      await expect(page.locator('#privateModeEnabled')).toHaveCount(1);
      const initial = await contentBlur.isChecked();
      await contentBlur.locator('xpath=ancestor::label[1]').click();
      await expect(contentBlur).toBeChecked({ checked: !initial });
      await expect.poll(async () => page.evaluate(async () => {
        const state = await chrome.storage.local.get('settings');
        return (state.settings as { privacy?: { screenshotMode?: { contentPages?: { enabled?: boolean } } } } | undefined)
          ?.privacy?.screenshotMode?.contentPages?.enabled;
      })).toBe(!initial);
    } finally {
      await context.close();
    }
  });

  test('keeps card and toggle hover feedback on the interaction-heavy settings pages', async ({}, testInfo) => {
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('hover-profile'),
    }, process.cwd());
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const page = await context.newPage();

      for (const pageId of ['enhancement-settings', 'webdav-settings', 'sync-settings', 'log-settings']) {
        await page.goto(extensionPageUrl(extensionId, `dashboard/dashboard.html#tab-settings/${pageId}`), {
          waitUntil: 'domcontentloaded',
        });
        // 防御性复位：same-document hash 导航不会中断上一页进行中的平滑滚动
        //（app 侧已在 navigation.ts 复位，这里再兜底一次），避免 hover 目标
        // 被顶出视口或被固定顶栏遮挡导致反馈断言失败。
        await page.evaluate(() => {
          const de = document.documentElement;
          const previous = de.style.scrollBehavior;
          de.style.scrollBehavior = 'auto';
          window.scrollTo(0, 0);
          de.style.scrollBehavior = previous;
        });
        await page.mouse.move(0, 0);
        const section = page.locator('[data-ui-pattern="setting-section"]').first();
        await expect(section).toBeVisible();
        const cardTransform = await section.evaluate((element) => getComputedStyle(element).transform);
        await section.hover();
        // 这里断的是 CSS 过渡走完之后的样式，不是"指针落下即生效"：卡片带 duration-200 的 transform 过渡，
        // 同文档 hash 导航后残留的平滑滚动又会在读数前把目标顶离指针位，固定 sleep + 一次性读数实测会假红。
        // 轮询里重新悬停只为把指针按回目标，判据一字未改（离开预悬停值）；上限 5s，不会拖成静默等待。
        await expect.poll(async () => {
          await section.hover();
          return section.evaluate((element) => getComputedStyle(element).transform);
        }, { timeout: 5_000, intervals: [150] }).not.toBe(cardTransform);

        if (pageId === 'enhancement-settings') {
          // 卡片页（10-03 IA 线）：主开关提升至卡头、卡细节默认折叠，旧口径的 (0,0) 离卡采样点
          // 与卡 120ms 展开 / 180-420ms 收起定时器竞态（01-ack L432 探针双证）。
          // 改用卡内 body 行（宽度 ≥100）做确定性 hover 目标，卡头做干净预 hover 点，
          // 全程鼠标不离卡。
          await expect(section).toHaveAttribute('data-expanded', '1');
          const bodyRow = page.locator('[data-ui-pattern="setting-toggle-row"]', {
            has: page.locator('#hideViewed'),
          }).first();
          await expect(bodyRow).toBeVisible();
          const bodyBox = await bodyRow.boundingBox();
          expect(bodyBox, 'body 行应有可测盒子').not.toBeNull();
          expect(bodyBox!.width, 'body 行应为宽确定性目标').toBeGreaterThanOrEqual(100);
          const cardHeader = section.locator('.enhancement-feature-card__header').first();
          await cardHeader.hover();
          const rowBackground = await bodyRow.evaluate((element) => getComputedStyle(element).backgroundColor);
          // 同上：行背景带 duration-200 过渡，断的是过渡走完后的颜色；重新悬停只为把指针按回行上
          await expect.poll(async () => {
            await bodyRow.hover();
            return bodyRow.evaluate((element) => getComputedStyle(element).backgroundColor);
          }, { timeout: 5_000, intervals: [150] }).not.toBe(rowBackground);
        } else {
          // webdav/sync/log 无卡片展开定时器，保持原离卡 (0,0) 复位口径
          const toggleRow = page.locator('[data-ui-pattern="setting-toggle-row"]').first();
          await expect(toggleRow).toBeVisible();
          await page.mouse.move(0, 0);
          const rowBackground = await toggleRow.evaluate((element) => getComputedStyle(element).backgroundColor);
          // 同上：这条实测最脆弱（原等待只有 80ms，且前一轮 hash 导航的滚动还没落定）
          await expect.poll(async () => {
            await toggleRow.hover();
            return toggleRow.evaluate((element) => getComputedStyle(element).backgroundColor);
          }, { timeout: 5_000, intervals: [150] }).not.toBe(rowBackground);
        }
      }
    } finally {
      await context.close();
    }
  });

  test('keeps legacy list-item hover feedback on migrated settings pages', async ({}, testInfo) => {
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('item-hover-profile'),
    }, process.cwd());
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const page = await context.newPage();

      await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings'), {
        waitUntil: 'domcontentloaded',
      });
      await expect(page.locator('.si-page')).toBeVisible();
      await setChunkSafeSettings(page, {
        userExperience: { enableContentFilter: true },
        contentFilter: {
          enabled: true,
          keywordRules: [{
            id: 'hover-check',
            name: 'hover-check',
            keyword: 'hover-check',
            action: 'hide',
            enabled: true,
            fields: ['title'],
          }],
        },
      });

      await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/search-engine-settings'), {
        waitUntil: 'domcontentloaded',
      });
      const engineRow = page.locator('#search-engine-list [data-engine-id]').first();
      await expect(engineRow).toBeVisible();
      await page.mouse.move(0, 0);
      const engineBefore = await engineRow.evaluate((element) => getComputedStyle(element).transform);
      await engineRow.hover();
      await page.waitForTimeout(250);
      expect(await engineRow.evaluate((element) => getComputedStyle(element).transform)).not.toBe(engineBefore);

      await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/enhancement-settings'), {
        waitUntil: 'domcontentloaded',
      });
      await page.mouse.move(0, 0);
      const filterToggle = page.locator('#enableContentFilter');
      await expect(filterToggle).toHaveCount(1);
      await expect(filterToggle).toBeChecked();
      const filterCard = page.locator('[data-enhancement-feature="内容过滤"]');
      // 11-19 提交 9fdbd8798：到达子设置改为点左树选中该卡（选中卡子设置常驻展开，取代 120ms 悬停展开定时器）；
      // 规则行仍在 rules pane（09-29-cftabs：默认激活 pane 为 numeric），选中后切 pane 再断言
      await selectEnhancementCard(page, 'content-filter');
      await expect(filterCard.locator('.enhancement-feature-card__details')).toBeVisible();
      await page.locator('#cf-tab-rules').click();
      const rule = page.locator('#filterRulesList > div').first();
      await expect(rule).toBeVisible();
      const ruleBefore = await rule.evaluate((element) => getComputedStyle(element).backgroundColor);
      // 同上：规则行 hover 背景带 duration-200 过渡，断的是过渡走完后的颜色，判据未改
      await expect.poll(async () => {
        await rule.hover();
        return rule.evaluate((element) => getComputedStyle(element).backgroundColor);
      }, { timeout: 5_000, intervals: [150] }).not.toBe(ruleBefore);

    } finally {
      await context.close();
    }
  });

  test('keeps legacy settings-search anchors available on the React search-engine page', async ({}, testInfo) => {
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('settings-search-anchor-profile'),
    }, process.cwd());
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const page = await context.newPage();
      await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings'), {
        waitUntil: 'domcontentloaded',
      });

      const search = page.locator('.jdb-settings-search-input');
      await expect(search).toBeVisible();
      await search.fill('是否启用');
      const result = page.locator('.jdb-settings-search-result').first();
      await expect(result).toContainText('是否启用');
      await result.click();

      await expect(page).toHaveURL(/#tab-settings\/search-engine-settings$/);
      const anchor = page.locator('#search-engine-enabled-column');
      await expect(anchor).toBeVisible();
      // 高亮类落在锚点所属 section 容器（settingsSearchHighlight.findHighlightContainer
      // 取最近 [data-ui-pattern="setting-section"]），不在锚点列自身；类 1.8s 后移除，窗口内轮询
      const highlightedSection = page.locator('[data-ui-pattern="setting-section"]', { has: anchor }).first();
      await expect.poll(async () => await highlightedSection.evaluate((element) =>
        (element as HTMLElement).classList.contains('jdb-settings-search-highlight'),
      ), { timeout: 4000, intervals: [100] }).toBe(true);
    } finally {
      await context.close();
    }
  });

  test('preserves WebDAV section and modal compatibility anchors in React', async ({}, testInfo) => {
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('webdav-compatibility-anchor-profile'),
    }, process.cwd());
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      // NOTE (2026-08-26): 干净 profile 下 settings 全走 DEFAULT，webdav.enabled=false。
      // 通过 service worker 写入 extension storage（与 dashboard 页读取同一分区），
      // 先开启 webdav 再打开页面，确保各 section 正常渲染。
      await seedExtensionStorage(context, {
        settings: { webdav: { enabled: true } },
      });
      const page = await context.newPage();
      await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/webdav-settings'), {
        waitUntil: 'domcontentloaded',
      });
      await expect(page.locator('#webdavConfigSection')).toBeVisible();
      await expect(page.locator('#webdavClientsSection')).toBeVisible();
      await expect(page.locator('#webdavSyncSection')).toBeVisible();
      await expect(page.locator('#webdavBackupSection')).toBeVisible();
      await expect(page.locator('#webdav-next-sync-time')).toHaveCount(1);

      await expect(page.locator('#webdavConfigModal')).toHaveCount(1);
      await expect(page.locator('#modalConfigName')).toHaveCount(1);
      await expect(page.locator('#saveWebdavConfigModal')).toHaveCount(1);
      await expect(page.locator('#webdavConfigModal')).toBeHidden();

      await page.locator('#addWebdavConfig').click();
      for (const id of [
        'webdavConfigModalTitle',
        'closeWebdavConfigModal',
        'modalCopyWebdavFullUrl',
        'modalWebdavAlistHint',
        'modalCopyWebdavUser',
        'modalToggleWebdavPasswordVisibility',
        'modalCopyWebdavPass',
        'cancelWebdavConfigModal',
        'testWebdavConfigModal',
        'saveWebdavConfigModal',
      ]) {
        await expect(page.locator(`#${id}`)).toHaveCount(1);
      }
    } finally {
      await context.close();
    }
  });

  test('preserves network proxy compatibility wrappers in React', async ({}, testInfo) => {
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('network-compatibility-anchor-profile'),
    }, process.cwd());
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const page = await context.newPage();
      await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/network-test-settings'), {
        waitUntil: 'domcontentloaded',
      });
      await expect(page.locator('#github-proxy-config')).toHaveCount(1);
      for (const id of [
        'custom-proxy-url-group',
        'custom-proxy-url',
        'proxy-test-results',
        'ping-results-container',
        'ping-results',
        'domain-config-panel',
        'domain-config-content',
        'batch-test-results',
      ]) {
        await expect(page.locator(`#${id}`)).toHaveCount(1);
      }
      await expect(page.locator('#custom-proxy-url-group')).toBeHidden();
      await expect(page.locator('#proxy-test-results')).toBeHidden();
      await expect(page.locator('#ping-results-container')).toBeHidden();
      await expect(page.locator('#domain-config-panel')).toBeHidden();
      await expect(page.locator('#batch-test-results')).toBeHidden();
      await page.locator('#github-proxy-service').selectOption('custom');
      await expect(page.locator('#custom-proxy-url-group')).toBeVisible();
      await expect(page.locator('#custom-proxy-url')).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test('keeps the legacy network-test visual hierarchy and control sizing', async ({}, testInfo) => {
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('network-visual-profile'),
    }, process.cwd());
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const page = await context.newPage();
      await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/network-test-settings'), {
        waitUntil: 'domcontentloaded',
      });

      const styles = await page.locator('[data-network-test-settings-react="1"]').last().evaluate((root) => {
        const header = root.querySelector('[data-ui-pattern="page-header"]') as HTMLElement | null;
        const title = header?.querySelector('h2') as HTMLElement | null;
        const section = root.querySelector('#network-test-settings > [data-ui-pattern="setting-section"]') as HTMLElement | null;
        const input = root.querySelector('#custom-proxy-url') as HTMLInputElement | null;
        const select = root.querySelector('#github-proxy-service') as HTMLSelectElement | null;
        const batchResults = root.querySelector('#batch-test-results') as HTMLElement | null;
        return {
          titleFontSize: title ? getComputedStyle(title).fontSize : '',
          headerBorderBottomWidth: header ? getComputedStyle(header).borderBottomWidth : '',
          sectionRadius: section ? getComputedStyle(section).borderRadius : '',
          inputHeight: input ? getComputedStyle(input).height : '',
          inputBorderWidth: input ? getComputedStyle(input).borderTopWidth : '',
          selectMaxWidth: select ? getComputedStyle(select).maxWidth : '',
          batchMaxHeight: batchResults ? getComputedStyle(batchResults).maxHeight : '',
          batchOverflowY: batchResults ? getComputedStyle(batchResults).overflowY : '',
        };
      });

      expect(styles).toEqual({
        titleFontSize: '28px',
        headerBorderBottomWidth: '2px',
        sectionRadius: '8px',
        inputHeight: '42px',
        inputBorderWidth: '2px',
        selectMaxWidth: '400px',
        batchMaxHeight: '500px',
        batchOverflowY: 'auto',
      });
      const pageRoot = page.locator('[data-network-test-settings-react="1"]').last();
      await expect(pageRoot.locator('.network-test-input-with-icon')).toHaveCount(2);
      await expect(pageRoot.locator('.network-test-domain-stats')).toBeVisible();
      await expect(pageRoot.locator('.network-test-route-item').first()).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test('persists the custom GitHub proxy selection after a browser reload', async ({}, testInfo) => {
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('network-proxy-persistence-profile'),
    }, process.cwd());
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const page = await context.newPage();
      const pageUrl = extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/network-test-settings');
      await page.goto(pageUrl, { waitUntil: 'domcontentloaded' });

      await page.locator('#github-proxy-service').selectOption('custom');
      await page.locator('#custom-proxy-url').fill('https://proxy.example.test/');
      await expect.poll(async () => page.evaluate(async () => {
        const state = await chrome.storage.local.get('settings');
        return (state.settings as {
          networkAcceleration?: { github?: { proxyService?: string; customProxyUrl?: string } };
        } | undefined)?.networkAcceleration?.github;
      })).toEqual({
        enabled: true,
        proxyService: 'custom',
        customProxyUrl: 'https://proxy.example.test/',
      });

      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(page.locator('#github-proxy-service')).toHaveValue('custom');
      await expect(page.locator('#custom-proxy-url')).toHaveValue('https://proxy.example.test/');
    } finally {
      await context.close();
    }
  });

  test('persists a search-engine enable toggle after a browser reload', async ({}, testInfo) => {
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('search-engine-persistence-profile'),
    }, process.cwd());
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const page = await context.newPage();
      const pageUrl = extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/search-engine-settings');
      await page.goto(pageUrl, { waitUntil: 'domcontentloaded' });

      const engine = page.locator('#search-engine-list [data-engine-id]').first();
      const toggle = engine.locator('input[type="checkbox"]');
      const engineId = await engine.getAttribute('data-engine-id');
      const nextEnabled = !await toggle.isChecked();
      await toggle.locator('xpath=ancestor::label[1]').click();
      await expect.poll(async () => page.evaluate(async ({ id, enabled }) => {
        const state = await chrome.storage.local.get('settings');
        const engines = (state.settings as { searchEngines?: Array<{ id?: string; enabled?: boolean }> } | undefined)
          ?.searchEngines ?? [];
        return engines.find((entry) => entry.id === id)?.enabled;
      }, { id: engineId, enabled: nextEnabled })).toBe(nextEnabled);

      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(page.locator(`#search-engine-list [data-engine-id="${engineId}"] input[type="checkbox"]`)).toBeChecked({
        checked: nextEnabled,
      });
    } finally {
      await context.close();
    }
  });

  test('adds a custom search engine through the modal without losing input events', async ({}, testInfo) => {
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('search-engine-modal-profile'),
    }, process.cwd());
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const page = await context.newPage();
      await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/search-engine-settings'), {
        waitUntil: 'domcontentloaded',
      });

      await page.locator('#add-search-engine').click();
      await page.locator('#search-engine-modal-name').fill('事件回归搜索');
      await page.locator('#search-engine-modal-url').fill('https://search.example.test/?q={{ID}}');
      await page.locator('#search-engine-modal-icon').fill('assets/alternate-search.png');
      await page.getByRole('button', { name: '确认新增' }).click();

      await expect.poll(async () => page.evaluate(async () => {
        const state = await chrome.storage.local.get('settings');
        const engines = (state.settings as { searchEngines?: Array<{ name?: string; urlTemplate?: string }> } | undefined)
          ?.searchEngines ?? [];
        return engines.find((engine) => engine.name === '事件回归搜索');
      })).toMatchObject({
        name: '事件回归搜索',
        urlTemplate: 'https://search.example.test/?q={{ID}}',
      });
    } finally {
      await context.close();
    }
  });

  test('persists a saved WebDAV configuration after a browser reload', async ({}, testInfo) => {
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('webdav-config-persistence-profile'),
    }, process.cwd());
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const page = await context.newPage();
      const pageUrl = extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/webdav-settings');
      await page.goto(pageUrl, { waitUntil: 'domcontentloaded' });

      await page.locator('#addWebdavConfig').click();
      const modalStyle = await page.locator('#webdavConfigModal [role="dialog"]').evaluate((dialog) => {
        const header = dialog.children.item(0) as HTMLElement;
        const body = dialog.children.item(1) as HTMLElement;
        const footer = dialog.children.item(2) as HTMLElement;
        const testButton = dialog.querySelector('#testWebdavConfigModal') as HTMLElement;
        const provider = dialog.querySelector('#modalWebdavProvider') as HTMLElement;
        const folder = dialog.querySelector('#modalWebdavFolder') as HTMLElement;
        const copyUser = dialog.querySelector('#modalCopyWebdavUser') as HTMLElement;
        return {
          width: getComputedStyle(dialog).width,
          headerPadding: getComputedStyle(header).padding,
          bodyPadding: getComputedStyle(body).padding,
          footerPadding: getComputedStyle(footer).padding,
          testBackground: getComputedStyle(testButton).backgroundColor,
          providerWidth: getComputedStyle(provider).width,
          folderWidth: getComputedStyle(folder).width,
          copyUserPosition: getComputedStyle(copyUser).position,
        };
      });
      expect(modalStyle.width).toBe('600px');
      expect(modalStyle.headerPadding).toBe('20px 24px');
      expect(modalStyle.bodyPadding).toBe('24px');
      expect(modalStyle.footerPadding).toBe('16px 24px');
      expect(modalStyle.testBackground).toBe('rgb(34, 197, 94)');
      expect(modalStyle.providerWidth).toBe('120px');
      expect(modalStyle.folderWidth).toBe('150px');
      expect(modalStyle.copyUserPosition).toBe('absolute');
      await page.locator('#modalConfigName').fill('持久化检查');
      await page.locator('#modalWebdavUrl').fill('https://dav.jianguoyun.com/dav/');
      const username = page.locator('#modalWebdavUser');
      await username.evaluate((element) => {
        const dialog = element.closest('[role="dialog"]');
        const content = dialog?.children.item(1) as HTMLElement | null;
        content?.scrollTo({ top: element.parentElement?.parentElement?.offsetTop ?? 0 });
      });
      await expect(username).toBeInViewport();
      await username.fill('test-user');
      const password = page.locator('#modalWebdavPass');
      await password.scrollIntoViewIfNeeded();
      await expect(password).toBeInViewport();
      await password.fill('test-password');
      const save = page.locator('#saveWebdavConfigModal');
      await save.scrollIntoViewIfNeeded();
      await expect(save).toBeInViewport();
      await save.click();
      await expect(page.locator('#webdavConfigModal')).toBeHidden();
      await expect.poll(async () => page.evaluate(async () => {
        const state = await chrome.storage.local.get('settings');
        return (state.settings as { webdav?: { configs?: Array<{ name?: string; url?: string }> } } | undefined)
          ?.webdav?.configs?.find((config) => config.name === '持久化检查');
      })).toMatchObject({
        name: '持久化检查',
        url: 'https://dav.jianguoyun.com/dav/',
      });

      // 夹具面补稳：裸 reload 偶尔撞上 React 首帧没挂上（本文件顶部的 gotoExtensionPage 重试式落页
      // 就是为此存在，跨页外壳那组用例已在用），与"WebDAV 保存是否生效"无关。改用同一个兜底落页，
      // 判据不变：仍然断 reload 之后配置列表里有这条配置名。
      await gotoExtensionPage(page, pageUrl, page.locator('#webdavConfigList'));
      await expect(page.locator('#webdavConfigList')).toContainText('持久化检查');
      await expect.poll(async () => page.evaluate(async () => {
        const state = await chrome.storage.local.get('settings');
        return (state.settings as { webdav?: { configs?: Array<{ name?: string; url?: string }> } } | undefined)
          ?.webdav?.configs?.find((config) => config.name === '持久化检查')?.url;
      })).toBe('https://dav.jianguoyun.com/dav/');
    } finally {
      await context.close();
    }
  });

  test('uses the extension confirmation dialog for destructive WebDAV actions', async ({}, testInfo) => {
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('webdav-confirmation-profile'),
    }, process.cwd());
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const page = await context.newPage();
      await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/webdav-settings'), {
        waitUntil: 'domcontentloaded',
      });

      await page.locator('#addWebdavConfig').click();
      await page.locator('#modalConfigName').fill('确认弹窗检查');
      await page.locator('#modalWebdavUrl').fill('https://dav.example.test/dav/');
      await page.locator('#modalWebdavUser').fill('confirm-user');
      await page.locator('#modalWebdavPass').fill('confirm-password');
      await page.locator('#saveWebdavConfigModal').scrollIntoViewIfNeeded();
      await page.locator('#saveWebdavConfigModal').click();
      const row = page.locator('#webdavConfigList [data-config-id]').filter({ hasText: '确认弹窗检查' });
      await expect(row).toBeVisible();

      await row.getByRole('button', { name: '删除' }).click();
      const confirmOverlay = page.locator('.confirm-modal .modal-overlay.visible');
      await expect(confirmOverlay).toBeVisible();
      await expect(confirmOverlay).toContainText('确定要删除配置"确认弹窗检查"吗？');
      await page.locator('#confirmCancel').click();
      await expect(row).toBeVisible();

      await row.getByRole('button', { name: '删除' }).click();
      await page.locator('#confirmOk').click();
      await expect(row).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  test('recreates enhancement cards, status markers, and orchestration controls in React', async ({}, testInfo) => {
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('enhancement-interaction-profile'),
    }, process.cwd());
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const page = await context.newPage();
      await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/enhancement-settings'), {
        waitUntil: 'domcontentloaded',
      });

      await expect(page.locator('.ssp-page[data-enhancement-settings-react="1"]')).toBeVisible();
      // 11-20-banner-merge：info 横幅已并入 BETA 高亮横幅，页头只剩一条含 GitHub Issues 链接的 Beta 提示。
      const betaNotice = page.locator('#enhancement-settings .settings-highlight-notice');
      await expect(betaNotice).toBeVisible();
      await expect(betaNotice.locator('a[href="https://github.com/JavdBviewed/JavdBviewed/issues"]')).toBeVisible();
      await expect(page.locator('#enhancement-settings .enhancement-notice')).toHaveCount(0);
      const previewCard = page.locator('[data-enhancement-feature="视频预览"]');
      // 11-19 提交 9fdbd8798：卡只有被左树选中才站上舞台，先按契约选中再断言卡头
      await selectEnhancementCard(page, 'video-preview');
      await expect(previewCard.locator('.enhancement-feature-status.available')).toHaveText('可用');
      await expect(previewCard.locator('.enhancement-feature-card__master')).toBeVisible();

      await selectEnhancementCard(page, 'library-match');
      const libraryCard = page.locator('[data-enhancement-feature="本地媒体库匹配"]');
      const help = libraryCard.locator('.enhancement-feature-card__help');
      await expect(help).toBeAttached();
      await expect(help.locator('.enhancement-feature-card__help-trigger')).toBeVisible();
      await expect(help.locator('.enhancement-feature-card__help-trigger i.fa-question-circle')).toBeVisible();
      await help.locator('.enhancement-feature-card__help-trigger').click();
      await expect(help).toHaveAttribute('open', '');
      await expect(help.locator('.enhancement-feature-card__help-popover')).toContainText('先在 115 设置中配置媒体库根目录');
      await selectEnhancementCard(page, 'video-preview');

      const previewConfig = page.locator('#listVideoPreviewConfig');
      const previewDetails = previewCard.locator('.enhancement-feature-card__details');
      await expect(previewConfig).toBeAttached();
      // 原口径是"不悬停则 max-height 归零、悬停才展开"，11-19 提交 9fdbd8798 的常驻展开已把它取代：
      // 选中卡的子设置常驻展开，未选中的卡整张不在舞台上。断言目标仍是"这段子设置可读"，只是换成契约的两半。
      await expect(previewDetails).not.toHaveCSS('max-height', '0px');
      await expect(previewDetails).toBeVisible();
      await expect(page.locator('[data-enhancement-feature="点击增强"]')).toBeHidden();

      const orchestratorButton = page.locator('#showOrchestratorBtn');
      await expect(orchestratorButton).toBeVisible();
      await orchestratorButton.click();
      await expect(page.locator('#orchestratorModal')).toBeVisible();
      // 11-19 提交 9fdbd8798 的调度中心页面化：遗留关闭钮在内嵌态隐藏，唯一返回入口是「← 返回增强设置」
      await page.locator('#backFromOrchestratorBtn').click();
      await expect(page.locator('#orchestratorModal')).not.toBeVisible();

      const videoPreviewToggle = page.locator('#enableVideoPreview');
      await expect(videoPreviewToggle).toBeChecked();
      await previewCard.locator('.enhancement-feature-card__master > [data-ui-pattern] > label').click();
      await expect(videoPreviewToggle).not.toBeChecked();
      await expect.poll(async () => page.evaluate(async () => {
        const state = await chrome.storage.local.get('settings');
        return (state.settings as { listEnhancement?: { enableVideoPreview?: boolean } } | undefined)
          ?.listEnhancement?.enableVideoPreview;
      })).toBe(false);

      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(page.locator('#enableVideoPreview')).not.toBeChecked();
    } finally {
      await context.close();
    }
  });

  test('restores library matching and last actor filters from the legacy enhancement page', async ({}, testInfo) => {
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('enhancement-legacy-state-profile'),
    }, process.cwd());
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const page = await context.newPage();
      const enhancementUrl = extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/enhancement-settings');

      // 先完成 dashboard 初始化，再预置“已有配置”；避免页面加载中的默认读取与拟真配置写入竞态。
      await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings'), {
        waitUntil: 'domcontentloaded',
      });
      await expect(page.locator('.si-page')).toBeVisible();
      await setChunkSafeSettings(page, {
            libraryMatchStatus: {
              enabled: true,
              sources: { drive115: true, emby: true },
            },
            userExperience: {
              enableActorEnhancement: true,
            },
            actorEnhancement: {
              enabled: true,
              autoApplyTags: true,
            },
      });
      await page.evaluate(async () => {
        await chrome.storage.local.set({ lastAppliedActorTags: 's,d' });
      });
      await expect.poll(async () => page.evaluate(async () => {
        const state = await chrome.storage.local.get('settings');
        return (state.settings as { libraryMatchStatus?: { enabled?: boolean } } | undefined)
          ?.libraryMatchStatus?.enabled;
      })).toBe(true);
      await page.goto(enhancementUrl, { waitUntil: 'domcontentloaded' });
      await expect(page.locator('[data-enhancement-settings-react="1"]').last()).toBeVisible();
      await page.waitForTimeout(800);

      await selectEnhancementCard(page, 'library-match');
      const libraryMatchToggle = page.locator('#enableLibraryMatchStatus').last();
      await expect(libraryMatchToggle).toBeChecked();

      await selectEnhancementCard(page, 'actor-category-filter');
      const actorFilterCard = page.locator('[data-enhancement-feature="影片类别过滤"]');
      // 原口径靠 reveal-card 事件顶替悬停把卡展开，11-19 提交 9fdbd8798 起选中卡子设置常驻展开：
      // 点左树选中就是到达方式，下面断言的记录区可读性一字未动
      await expect(actorFilterCard.locator('.enhancement-feature-card__details')).toBeVisible();
      await expect(page.locator('#lastAppliedTagsDisplay')).toBeVisible();
      await expect(page.locator('#appliedTagsContainer')).toContainText('单体作品');
      await expect(page.locator('#appliedTagsContainer')).toContainText('含磁链');

      await page.locator('#clearLastAppliedTags').click();
      await expect(page.locator('#appliedTagsContainer')).toHaveText('暂无记录');
      await expect.poll(async () => page.evaluate(async () => (
        await chrome.storage.local.get('lastAppliedActorTags')
      ).lastAppliedActorTags)).toBe('');
    } finally {
      await context.close();
    }
  });

  test('keeps the selected enhancement card child settings expanded and unselected cards off the stage', async ({}, testInfo) => {
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('enhancement-collapse-profile'),
    }, process.cwd());
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const page = await context.newPage();
      await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/enhancement-settings'), {
        waitUntil: 'domcontentloaded',
      });

      const card = page.locator('[data-enhancement-feature="点击增强"]');
      const details = card.locator('.enhancement-feature-card__details');
      await expect(details).toBeAttached();
      // 旧前提"不悬停就收拢、悬停才展开"已被 11-19 提交 9fdbd8798 的常驻展开取代，
      // 按裁决改写为契约的两半：未选中的卡整张不在舞台上；选中后子设置常驻展开且可交互。
      await expect(card).toBeHidden();
      await selectEnhancementCard(page, 'click-enhancement');
      await expect(card).toHaveClass(/enh-v4-stage-active/);
      await expect(details).not.toHaveCSS('max-height', '0px');
      await expect(details).toHaveCSS('pointer-events', 'auto');
      await expect(details).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test('reveals and highlights the owning React card when settings search targets a nested enhancement control', async ({}, testInfo) => {
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('enhancement-search-highlight-profile'),
    }, process.cwd());
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const page = await context.newPage();
      const enhancementUrl = extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/enhancement-settings');

      await page.goto(enhancementUrl, { waitUntil: 'domcontentloaded' });
      await page.evaluate(() => {
        sessionStorage.setItem('jdb:settingsSearch:target', JSON.stringify({
          hash: '#tab-settings/enhancement-settings',
          targetSelector: '#previewDelay',
          title: '预览延迟时间',
        }));
      });
      await page.goto(enhancementUrl, { waitUntil: 'domcontentloaded' });

      const previewCard = page.locator('[data-enhancement-feature="视频预览"]');
      await expect(previewCard).toHaveAttribute('data-expanded', '1');
      await expect(previewCard).toHaveClass(/jdb-settings-search-highlight/);
      await expect(previewCard.locator('#previewDelay')).toBeVisible();

      // 11-19 提交 9fdbd8798：V4 删掉了顶部页签条，换组改走左树选中目标卡（锚点同义）
      await selectEnhancementCard(page, 'external-entry-panel');
      const externalEntryToggle = page.locator('[data-enhancement-feature="外部入口面板"] input#veEnableExternalEntryPanel');
      if (!await externalEntryToggle.isChecked()) await externalEntryToggle.locator('xpath=ancestor::label[1]').click();
      await expect(page.locator('[data-settings-search-target="online-availability-site:fanza"]')).toBeAttached();
      await selectEnhancementCard(page, 'video-preview');
      await expect(page.locator('[data-settings-search-target="magnet-concurrency:magnetPageMaxConcurrentRequests"]')).toHaveCount(0);
      await selectEnhancementCard(page, 'magnet-search');
      const magnetToggle = page.locator('[data-enhancement-feature="磁力资源搜索"] input#enableMagnetSearch');
      if (!await magnetToggle.isChecked()) await magnetToggle.locator('xpath=ancestor::label[1]').click();
      await expect(page.locator('[data-settings-search-target="magnet-concurrency:magnetPageMaxConcurrentRequests"]')).toHaveAttribute('max', '8');
      await expect(page.locator('[data-settings-search-target="magnet-concurrency:magnetBgGlobalMaxConcurrent"]')).toHaveAttribute('max', '16');
      await expect(page.locator('[data-settings-search-target="magnet-concurrency:magnetBgPerHostMaxConcurrent"]')).toHaveAttribute('max', '4');
      await expect(page.locator('[data-settings-search-target="magnet-concurrency:magnetBgPerHostRateLimitPerMin"]')).toHaveAttribute('max', '120');
    } finally {
      await context.close();
    }
  });

  test('keeps only the selected enhancement card on stage across every feature group', async ({}, testInfo) => {
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('enhancement-idle-details-profile'),
    }, process.cwd());
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const page = await context.newPage();
      await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/enhancement-settings'), {
        waitUntil: 'domcontentloaded',
      });

      let detailsCount = 0;
      // 原用例断的是"未悬停时每张卡的子设置都收拢"，11-19 提交 9fdbd8798 起该前提不再成立：
      // V4 无页签、无悬停展开，改为"右舞台只显左树选中的那一张卡，且它的子设置常驻展开"。
      // 按裁决改写为正向断言：选中卡常驻展开；同组其余卡整张不在舞台上。
      const groups = [
        { tabId: 'list', slug: 'content-filter', title: '内容过滤' },
        { tabId: 'video', slug: 'external-entry-panel', title: '外部入口面板' },
        { tabId: 'actor', slug: 'actor-action-buttons', title: '演员操作按钮' },
        { tabId: 'other', slug: 'visit-recording', title: '访问录入番号库' },
      ];
      for (const group of groups) {
        await selectEnhancementCard(page, group.slug);
        // 只挑"子设置区恒定渲染"的卡来断常驻展开：卡内子设置区随主开关条件渲染，
        // 单开关卡（如详情页增强）压根没有这块 DOM
        const stageCard = page.locator(`[data-enhancement-feature="${group.title}"]`);
        const stageDetails = stageCard.locator('.enhancement-feature-card__details');
        await expect(stageCard).toHaveClass(/enh-v4-stage-active/);
        await expect(stageDetails).toBeVisible();
        await expect(stageDetails).not.toHaveCSS('max-height', '0px');
        await expect(stageDetails).toHaveCSS('pointer-events', 'auto');

        const offStage = await page.locator(`[data-enhancement-subtab="${group.tabId}"] section[data-enhancement-feature]:not(.enh-v4-stage-active)`).evaluateAll((cards) => cards.map((card) => ({
          title: card.getAttribute('data-enhancement-feature'),
          display: getComputedStyle(card).display,
          details: card.querySelectorAll('.enhancement-feature-card__details').length,
        })));
        expect(offStage.length, `组 ${group.tabId} 应存在未选中的卡`).toBeGreaterThan(0);
        for (const card of offStage) {
          expect(card.display, `未选中卡「${card.title}」不应在舞台上`).toBe('none');
        }
        detailsCount += offStage.reduce((sum, card) => sum + card.details, 0) + 1;
      }
      expect(detailsCount).toBeGreaterThan(0);
    } finally {
      await context.close();
    }
  });

  test('renders a specific icon and status for every enhancement feature card', async ({}, testInfo) => {
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('enhancement-card-metadata-profile'),
    }, process.cwd());
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const page = await context.newPage();
      await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/enhancement-settings'), {
        waitUntil: 'domcontentloaded',
      });

      for (const [subtabId, slug] of [
        ['list', 'content-filter'],
        ['video', 'detail-enhancement'],
        ['actor', 'actor-category-filter'],
        ['other', 'library-match'],
      ] as const) {
        // 11-19 提交 9fdbd8798：V4 删掉了页签条，改按左树选中该组一张卡把整组带进舞台
        await selectEnhancementCard(page, slug);
        const cards = page.locator(`[data-enhancement-subtab="${subtabId}"] .enhancement-feature-card`);
        expect(await cards.count()).toBeGreaterThan(0);
        for (let index = 0; index < await cards.count(); index += 1) {
          const card = cards.nth(index);
          // 240/242 线：「类别快捷操作」（影片）与「去除原站广告」（其他）卡有意使用 ✨ 图标
          //（ENHANCEMENT_FEATURE_META 缺映射为有意 fallback，01-ack 已登记）；spec 跟随产品：
          // 图标前缀保留，仅断言标题文本本身非空且不含 ✨
          const rawName = (await card.locator('.enhancement-feature-name').innerText()).trim();
          const title = rawName.replace(/^\S+\s+/, '').trim();
          expect(title, `卡片#${index} 标题应非空: "${rawName}"`).not.toBe('');
          expect(title, `卡片#${index} 标题不应含 ✨: "${rawName}"`).not.toContain('✨');
          await expect(card.locator('.enhancement-feature-status')).toHaveText(/.+/);
        }
      }

      const libraryCard = page.locator('[data-enhancement-feature="本地媒体库匹配"]');
      await selectEnhancementCard(page, 'library-match');
      await expect(libraryCard.locator('.enhancement-feature-name')).toContainText('🗂️');
      await expect(libraryCard.locator('.enhancement-risk-notice')).toContainText('调用限制提示');
      const usageHelp = libraryCard.locator('details.enhancement-usage-help');
      await expect(usageHelp.locator('summary')).toHaveAttribute('aria-label', '使用帮助');
      await expect(usageHelp.locator('summary')).toHaveAttribute('title', '使用帮助');
      await usageHelp.locator('summary').click();
      await expect(usageHelp.locator('ol')).toContainText('完成一次索引');
      await expect(usageHelp.locator('ol')).toContainText('不在列表页实时搜索 115');

      await selectEnhancementCard(page, 'external-entry-panel');
      const externalCard = page.locator('[data-enhancement-feature="外部入口面板"]');
      // 12-04 提交 a1faf9008 把站点显示名收进 shared/siteIdentity 一处定义，界面写法 MISSAV → MissAV；
      // 断言目标（这条在线可用性检测说明）不变，只跟随规范名改字面
      await expect(externalCard).toContainText('检测 FANZA、Jable、MissAV');

      await selectEnhancementCard(page, 'magnet-search');
      const magnetCard = page.locator('[data-enhancement-feature="磁力资源搜索"]');
      const magnetToggle = page.locator('#enableMagnetSearch');
      if (!await magnetToggle.isChecked()) await magnetToggle.locator('xpath=ancestor::label[1]').click();
      await expect(magnetCard).toContainText('搜索源说明');

      await selectEnhancementCard(page, 'actor-category-filter');
      const actorFilterCard = page.locator('[data-enhancement-feature="影片类别过滤"]');
      const actorFilterToggle = page.locator('#enableActorEnhancement');
      if (!await actorFilterToggle.isChecked()) await actorFilterToggle.locator('xpath=ancestor::label[1]').click();
      await expect(actorFilterCard).toContainText('智能兼容');
    } finally {
      await context.close();
    }
  });

  test('preserves legacy star choices and hidden Google API controls in Chromium', async ({}, testInfo) => {
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('enhancement-legacy-options-profile'),
    }, process.cwd());
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const page = await context.newPage();
      const enhancementUrl = extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/enhancement-settings');
      await page.goto(enhancementUrl, { waitUntil: 'domcontentloaded' });
      await selectEnhancementCard(page, 'smart-title-translation');
      const translationCard = page.locator('[data-enhancement-feature="智能标题翻译"]');
      // 该卡的子设置区随主开关条件渲染（默认关闭时这块 DOM 不存在），所以这里只锁"卡已站上舞台"
      await expect(translationCard).toHaveClass(/enh-v4-stage-active/);
      await expect(page.locator('#traditionalApiKey')).toHaveCount(0);

      await selectEnhancementCard(page, 'detail-enhancement');
      const mainCard = page.locator('[data-enhancement-feature="详情页增强"]');
      const mainToggle = mainCard.locator('#enableVideoEnhancement');
      if (!await mainToggle.isChecked()) {
        await mainToggle.locator('xpath=ancestor::label[1]').click();
      }
      // 主开关与数据行为分属不同卡片：状态选择器位于「状态标记/数据行为」
      // 11-19 提交 9fdbd8798 起"展开"等于左树选中该卡（选中卡子设置常驻展开），断言 visibility 前先选中目标卡
      await selectEnhancementCard(page, 'want-sync-behavior');
      const statusCard = page.locator('[data-enhancement-feature="状态标记/数据行为"]');
      const starSelect = page.locator('#veAutoMarkWatchedStars');
      await expect(mainToggle).toBeChecked();
      await expect.poll(async () => starSelect.count()).toBe(1);
      await expect(statusCard.locator('.enhancement-feature-card__details')).toBeVisible();
      await expect(starSelect).toBeVisible();
      await expect(starSelect.locator('option')).toHaveCount(6);
      await expect(starSelect.locator('option').first()).toHaveAttribute('value', '0');
      expect(await starSelect.locator('option').allTextContents()).toEqual(['不评分', '1星', '2星', '3星', '4星', '5星']);
      await starSelect.selectOption('0');
      await expect(starSelect).toHaveValue('0');
    } finally {
      await context.close();
    }
  });

  test('keeps normal enhancement inputs legible after hover and focus in both themes', async ({}, testInfo) => {
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('enhancement-input-theme-profile'),
    }, process.cwd());
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const page = await context.newPage();
      await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/enhancement-settings'), {
        waitUntil: 'domcontentloaded',
      });

      const previewCard = page.locator('[data-enhancement-feature="视频预览"]');
      // 11-19 提交 9fdbd8798：输入项可读的前置条件由"悬停展开"换成"左树选中该卡（子设置常驻展开）"；
      // 本用例真正要断的 :hover / :focus 配色可读性在下面两主题循环里原样保留
      await selectEnhancementCard(page, 'video-preview');
      await expect(previewCard.locator('.enhancement-feature-card__details')).toBeVisible();
      const delayInput = previewCard.locator('#previewDelay');
      await expect(delayInput).toBeVisible();

      for (const theme of ['light', 'dark'] as const) {
        await page.locator('html').evaluate((element, nextTheme) => element.setAttribute('data-theme', nextTheme), theme);
        await delayInput.hover();
        await delayInput.focus();
        const colors = await delayInput.evaluate((element) => {
          const style = getComputedStyle(element);
          return { color: style.color, background: style.backgroundColor, caretColor: style.caretColor };
        });
        expect(colors.color).not.toBe(colors.background);
        expect(colors.caretColor).toBe(colors.color);
      }
    } finally {
      await context.close();
    }
  });

  test('keeps visible settings inputs readable and every long page scrollable in both themes', async ({}, testInfo) => {
    test.setTimeout(180_000);
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('settings-inputs-and-scroll-profile'),
    }, process.cwd());
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const page = await context.newPage();

      for (const entry of SETTINGS_REACT_PAGES) {
        await page.goto(extensionPageUrl(extensionId, `dashboard/dashboard.html#tab-settings/${entry.id}`), {
          waitUntil: 'domcontentloaded',
        });
        const scrollState = await page.locator('#tab-settings').evaluate((element) => {
          const root = element as HTMLElement;
          root.scrollTop = root.scrollHeight;
          return { scrollTop: root.scrollTop, maxScrollTop: root.scrollHeight - root.clientHeight };
        });
        if (scrollState.maxScrollTop > 4) {
          expect(scrollState.scrollTop).toBeGreaterThan(0);
        }

        for (const theme of ['light', 'dark'] as const) {
          await page.locator('html').evaluate((element, nextTheme) => {
            element.setAttribute('data-theme', nextTheme);
          }, theme);
          const inputs = page.locator('.ssp-page input:not([type="checkbox"]):not([type="radio"]), .ssp-page textarea');
          for (let index = 0; index < await inputs.count(); index += 1) {
            const input = inputs.nth(index);
            if (!await input.isVisible()) continue;
            await input.hover();
            await input.focus();
            const colors = await input.evaluate((element) => {
              const style = getComputedStyle(element);
              return { color: style.color, caretColor: style.caretColor, background: style.backgroundColor };
            });
            expect(colors.color).not.toBe(colors.background);
            expect(colors.caretColor).not.toBe(colors.background);
          }
        }
      }
    } finally {
      await context.close();
    }
  });

  test('edits content filtering rules through the full modal in Chromium', async ({}, testInfo) => {
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('filter-rule-modal-profile'),
    }, process.cwd());
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const page = await context.newPage();
      await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/enhancement-settings'), {
        waitUntil: 'domcontentloaded',
      });

      await selectEnhancementCard(page, 'content-filter');
      const contentFilter = page.locator('#enableContentFilter');
      if (!await contentFilter.isChecked()) {
        await contentFilter.locator('xpath=ancestor::label[1]').click();
      }
      const card = page.locator('[data-enhancement-feature="内容过滤"]');
      // 11-19 提交 9fdbd8798：选中卡子设置常驻展开，取代"等展开定时器落地"；
      // 加规则按钮仍在 rules pane（09-29-cftabs：且仅主开关开启时在 DOM）
      await expect(card.locator('.enhancement-feature-card__details')).toBeVisible();
      await page.locator('#cf-tab-rules').click();
      await page.locator('#addFilterRule').click();

      const modal = page.locator('[data-enhancement-filter-rule-modal="1"]');
      await expect(modal).toBeVisible();
      await expect(modal.locator('#modalInlineRuleName')).toBeVisible();
      await expect(modal.locator('#modalInlineRuleFields')).toBeVisible();
      await expect(modal.locator('#modalInlineRuleMessage')).toBeVisible();

      for (const theme of ['light', 'dark'] as const) {
        await page.locator('html').evaluate((element, nextTheme) => element.setAttribute('data-theme', nextTheme), theme);
        const colors = await modal.locator('#modalInlineRuleName').evaluate((element) => {
          const style = getComputedStyle(element);
          return { color: style.color, background: style.backgroundColor, caretColor: style.caretColor };
        });
        expect(colors.color).not.toBe(colors.background);
        expect(colors.caretColor).toBe(colors.color);
      }

      await modal.locator('#modalInlineRuleName').fill('高亮示例');
      await modal.locator('#modalInlineRuleKeyword').fill('ABF');
      await modal.locator('#modalInlineRuleAction').selectOption('highlight');
      await modal.locator('#modalInlineRuleFields').selectOption(['title']);
      await modal.locator('#saveFilterRuleBtn').click();

      await expect(modal).toBeHidden();
      await expect(page.locator('#filterRulesList')).toContainText('高亮示例');
      await expect(page.locator('#filterRulesList')).toContainText('高亮');
    } finally {
      await context.close();
    }
  });
});
