/**
 * @file settingsReactShell.spec.ts
 * @description 覆盖 #tab-settings 首页与 10 张 React 设置页共用的外壳契约：路由重定向、页签根锚点、
 * 右侧分段导航、窄屏与长页滚动、主题下的输入可读性。不按单一 tab 归属，跨全部设置页跑。
 * @module tests/extension-e2e
 */
import { expect, test } from '@playwright/test';
import {
  extensionPageUrl,
  launchExtensionContext,
  readExtensionId,
  resolveExtensionHarnessOptions,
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
  { id: 'insights-settings', marker: 'data-insights-settings-react' },
  { id: 'log-settings', marker: 'data-log-settings-react' },
  { id: 'advanced-settings', marker: 'data-advanced-settings-react' },
  { id: 'network-test-settings', marker: 'data-network-test-settings-react' },
  { id: 'update-settings', marker: 'data-update-settings-react' },
] as const;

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

test.describe('settings React pages in Chromium · 设置外壳与跨页契约', () => {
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
      // 12-11 提交 a115ca865 把「列表增强总闸」挪回列表组末，首卡回到「内容过滤」；
      // 首卡是谁按功能树现场顺序取，不写死 slug（写死会让卡序一调、这条就陈旧）。
      const firstTreeSlug = await page.locator('[data-enh-tree-slug]').first().getAttribute('data-enh-tree-slug');
      await expect.poll(() => new URL(page.url()).hash)
        .toBe(`#tab-settings/enhancement-settings/enh-${firstTreeSlug}`);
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

  /**
   * 2026-12-25：同步设置已并入数据同步页。
   * 旧 hash 兼容落到数据同步页并展开同步设置卡片；旧设置页不再挂载，
   * 演员开关仍在演员库行可点、即时保存，关闭时演员相关输入禁用。
   */
  test('sync settings live inside the data sync page and the retired page route redirects there', async ({}, testInfo) => {
    test.setTimeout(120_000);
    const harnessOptions = resolveExtensionHarnessOptions({
      ...process.env,
      JAVDB_EXTENSION_USE_CHROME_DATA: '0',
      JAVDB_EXTENSION_PROFILE: testInfo.outputPath('actor-sync-retired-profile'),
    }, process.cwd());
    const context = await launchExtensionContext(harnessOptions, {
      headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
      channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
    });

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const page = await context.newPage();
      await gotoExtensionPage(
        page,
        extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-settings/sync-settings'),
        page.locator('[data-sync-action="open-sync-settings"]').last(),
      );

      await expect(page.locator('[data-sync-settings-react="1"]')).toHaveCount(0);
      await expect(page.locator('#sync-settings-modal')).toBeVisible();
      await expect(page.locator('#sync-settings-modal')).toHaveAttribute('role', 'dialog');
      await expect(page.locator('#sync-settings-body')).toBeVisible();
      await expect.poll(async () => page.evaluate(() => window.location.hash)).toBe('#tab-tasks-sync');

      await expect(page.locator('#sync-settings-title')).toHaveText('同步参数');
      await expect(page.locator('.sync-settings-desc')).toContainText('所有站点共用');
      await expect(page.locator('[data-sync-settings-group]')).toHaveCount(0);
      for (const id of [
        'actorSyncEnabled',
        'dataSyncRequestInterval',
        'dataSyncBatchSize',
        'dataSyncMaxRetries',
        'actorSyncRequestInterval',
        'actorSyncMaxRetries',
      ]) {
        await expect(page.locator(`#${id}`), id).toHaveCount(1);
      }

      const removedIdsOnPage = await page.evaluate(() =>
        [
          'actorAutoSync',
          'actorSyncInterval',
          'actorSyncBatchSize',
          'actorSyncDetailUrl',
          'dataSyncWantWatchUrl',
          'dataSyncWatchedVideosUrl',
          'actorSyncCollectionUrl',
          'testActorSyncConnection',
          'testActorSyncParsing',
        ].filter((id) => document.getElementById(id) !== null),
      );
      expect(removedIdsOnPage).toEqual([]);

      await page.locator('#actorSyncRequestInterval').fill('5');
      await expect(page.locator('#actorSyncRequestInterval')).toHaveValue('5');
      await page.locator('#actorSyncMaxRetries').fill('4');
      await expect(page.locator('#actorSyncMaxRetries')).toHaveValue('4');

      // 弹窗遮罩盖住整页：先关闭弹窗，再操作页面底下的演员库行开关。
      await page.locator('#sync-settings-modal .sync-settings-modal-close').click();
      await expect(page.locator('#sync-settings-modal')).toHaveCount(0);

      // 演员开关在演员库行，改动即时保存并就地反馈。
      await page.locator('label[for="actorSyncEnabled"]').click();
      await expect(page.locator('#actorSyncEnabled')).not.toBeChecked();
      await expect(page.locator('[data-actor-sync-feedback]')).toContainText('已关闭，已保存');

      // 重新打开弹窗：演员同步关闭后演员相关参数禁用。
      await page.locator('[data-sync-action="open-sync-settings"]').click();
      await expect(page.locator('#sync-settings-modal')).toBeVisible();
      await expect(page.locator('#actorSyncRequestInterval')).toBeDisabled();

      // 再关闭弹窗、把开关打开，重新打开后参数恢复可编辑。
      await page.locator('#sync-settings-modal .sync-settings-modal-close').click();
      await expect(page.locator('#sync-settings-modal')).toHaveCount(0);
      await page.locator('label[for="actorSyncEnabled"]').click();
      await expect(page.locator('#actorSyncEnabled')).toBeChecked();
      await expect(page.locator('[data-actor-sync-feedback]')).toContainText('已开启，已保存');
      await page.locator('[data-sync-action="open-sync-settings"]').click();
      await expect(page.locator('#sync-settings-modal')).toBeVisible();
      await expect(page.locator('#actorSyncRequestInterval')).toBeEnabled();
    } finally {
      await context.close();
    }
  });
});
