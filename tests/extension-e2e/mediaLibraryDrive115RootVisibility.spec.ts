/**
 * @file mediaLibraryDrive115RootVisibility.spec.ts
 * @description 媒体库页只计入已启用的 115 片库根目录；停用根目录后其索引从条目与总数中消失
 * @module tests/extension-e2e
 */
import { expect, test, type Page } from '@playwright/test';
import {
  extensionPageUrl,
  launchExtensionContext,
  readExtensionId,
  resolveExtensionHarnessOptions,
  suppressReleaseAnnouncementForTest,
} from '../../scripts/extensionHarness';

async function seedStorage(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const entry = (rootCid: string, key: string, code: string) => ({
      key,
      code,
      title: `${code} 标题`,
      folderCid: `folder-${key}`,
      folderName: code,
      rootCid,
      videoFileId: `video-${key}`,
      pickCode: `pick-${key}`,
      fileName: `${code}.mp4`,
      fileSize: 1024,
      updatedAt: 1,
    });
    const settings = await chrome.storage.local.get('settings');
    const current = settings.settings && typeof settings.settings === 'object' ? settings.settings : {};
    await chrome.storage.local.set({
      settings: {
        ...current,
        emby: {
          enabled: true,
          libraryEnabled: true,
          mediaServers: [{
            id: 'emby-home',
            type: 'emby',
            name: 'Emby-home',
            url: 'http://emby.home:8096',
            enabled: true,
          }],
        },
        drive115: {
          enabled: true,
          mediaLibraryRoots: [
            { cid: 'root-on', name: '启用片库', path: '/MV/启用片库', enabled: true },
            { cid: 'root-off', name: '停用片库', path: '/MV/停用片库', enabled: false },
          ],
        },
      },
      emby_library_state: {
        updatedAt: 200,
        entries: {
          'EBM-001': [{
            serverType: 'emby',
            serverName: 'Emby-home',
            serverUrl: 'http://emby.home:8096',
            itemId: 'emby-1',
            itemName: 'EBM-001 标题',
            updatedAt: 200,
          }],
        },
      },
      drive115_library_state: {
        version: 1,
        updatedAt: 300,
        stats: { roots: 2, foldersSeen: 2, indexed: 2, skipped: 0, unrecognized: 0, apiCalls: 2, truncatedFolders: 0 },
        entries: [
          entry('root-on', 'on-1', 'ON-001'),
          entry('root-off', 'off-1', 'OFF-001'),
        ],
      },
    });
  });
}

async function openMediaPage(page: Page, id: string): Promise<void> {
  await page.goto(extensionPageUrl(id, 'dashboard/dashboard.html#tab-media-library'), { waitUntil: 'domcontentloaded' });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('[data-media-page]')).toBeVisible({ timeout: 25_000 });
}

test('媒体库只显示已启用 115 根目录的条目，停用开关后条目与总数同步扣除', async ({}, testInfo) => {
  test.setTimeout(120_000);
  const harness = resolveExtensionHarnessOptions({
    ...process.env,
    JAVDB_EXTENSION_USE_CHROME_DATA: '0',
    JAVDB_EXTENSION_PROFILE: testInfo.outputPath('profile-115-root-visibility'),
  }, process.cwd());
  const context = await launchExtensionContext(harness, {
    headless: process.env.JAVDB_EXTENSION_HEADLESS !== '0',
    channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium',
  });
  try {
    const id = await readExtensionId(context);
    await suppressReleaseAnnouncementForTest(context);
    const page = await context.newPage();

    await page.goto(extensionPageUrl(id, 'dashboard/dashboard.html'), { waitUntil: 'domcontentloaded' });
    await seedStorage(page);
    await openMediaPage(page, id);

    await expect(page.locator('.ml-view-summary-count')).toHaveText('2 项', { timeout: 25_000 });
    await expect(page.locator('.ml-view-summary')).toContainText('索引 2');
    const firstText = await page.locator('[data-media-page]').innerText();
    expect(firstText).toContain('EBM-001');
    expect(firstText).toContain('ON-001');
    expect(firstText).not.toContain('OFF-001');

    await page.goto(extensionPageUrl(id, 'dashboard/dashboard.html#tab-settings/drive-settings/115'), {
      waitUntil: 'domcontentloaded',
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    const rootCheckbox = page.getByRole('checkbox', { name: '启用片库目录：启用片库' });
    await expect(rootCheckbox).toBeVisible({ timeout: 25_000 });
    await expect(rootCheckbox).toBeChecked();
    await rootCheckbox.click();
    await expect(rootCheckbox).not.toBeChecked();
    await expect.poll(async () => page.evaluate(async () => {
      const stored = await chrome.storage.local.get('settings');
      const roots = stored?.settings?.drive115?.mediaLibraryRoots || [];
      return roots.find((root: { cid?: string }) => root.cid === 'root-on')?.enabled;
    }), { timeout: 15_000 }).toBe(false);

    await openMediaPage(page, id);
    await expect(page.locator('.ml-view-summary-count')).toHaveText('1 项', { timeout: 25_000 });
    await expect(page.locator('.ml-view-summary')).toContainText('索引 1');
    const secondText = await page.locator('[data-media-page]').innerText();
    expect(secondText).toContain('EBM-001');
    expect(secondText).not.toContain('ON-001');
    expect(secondText).not.toContain('OFF-001');

    await page.locator('.ml-source-trigger').click();
    await expect(page.locator('.ml-source-panel')).not.toContainText('115 片库');
  } finally {
    await context.close();
  }
});
