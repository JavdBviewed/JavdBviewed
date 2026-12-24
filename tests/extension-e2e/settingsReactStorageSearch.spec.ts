/**
 * @file settingsReactStorageSearch.spec.ts
 * @description 覆盖存储与检索类设置页（webdav-settings、network-test-settings、search-engine-settings、
 * privacy-settings）：兼容锚点、代理包装、弹窗表单与保存后的重载往返。
 * @module tests/extension-e2e
 */
import { expect, test } from '@playwright/test';
import {
  extensionPageUrl,
  launchExtensionContext,
  readExtensionId,
  resolveExtensionHarnessOptions,
  seedExtensionStorage,
  suppressReleaseAnnouncementForTest,
} from '../../scripts/extensionHarness';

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

test.describe('settings React pages in Chromium · WebDAV / 网络 / 搜索引擎 / 隐私设置页', () => {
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
      // 12-24 WebDAV 优化稿：下次同步时间只在自动上传开启且已有排程时渲染，
      // 关闭时改由间隔字段的说明交代「下次同步时间不计算」。
      await expect(page.locator('#webdav-next-sync-time')).toHaveCount(0);
      await expect(page.locator('#webdav-sync-interval')).toBeVisible();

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
      // 优化稿：测试连接是次操作（白底描边），保存才是主操作
      expect(modalStyle.testBackground).toBe('rgb(255, 255, 255)');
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
});
