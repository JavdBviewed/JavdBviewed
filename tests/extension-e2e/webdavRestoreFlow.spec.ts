/**
 * @file webdavRestoreFlow.spec.ts
 * @description 真浏览器 + 真 WebDAV 容器（docker bytemark/webdav @127.0.0.1:18081）：
 *   上传备份 → 打开恢复弹窗 → 文件列表 → 预览统计 → 开始恢复 → 结果弹窗。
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

const DAV_URL = 'http://127.0.0.1:18081/';
const DAV_USER = 'test';
const DAV_PASS = 'test';
const AUTH = 'Basic ' + Buffer.from(`${DAV_USER}:${DAV_PASS}`).toString('base64');

async function clearDav(): Promise<void> {
  const res = await fetch(DAV_URL, {
    method: 'PROPFIND',
    headers: { Authorization: AUTH, Depth: '1' },
  });
  const xml = await res.text();
  const hrefs = Array.from(xml.matchAll(/<D:href>([^<]+)<\/D:href>/g))
    .map((m) => decodeURIComponent(m[1]))
    .filter((h) => h !== '/' && !h.endsWith('/'));
  for (const h of hrefs) {
    await fetch('http://127.0.0.1:18081' + (h.startsWith('/') ? h : '/' + h), {
      method: 'DELETE',
      headers: { Authorization: AUTH },
    });
  }
}

function seeded(password: string = DAV_PASS): Record<string, unknown> {
  const now = Date.now();
  return {
    settings: {
      webdav: {
        enabled: true,
        autoSync: false,
        syncInterval: 30,
        retentionDays: 10,
        warningDays: 7,
        backupRange: { coreData: true, actorData: true, newWorksData: false, systemConfig: true, logsData: false },
        configs: [
          {
            id: 'e2e-webdav-local',
            name: '本地测试 WebDAV',
            url: DAV_URL,
            username: DAV_USER,
            password,
            provider: 'custom',
            createdAt: now - 86400000,
            updatedAt: now - 3600000,
            lastSync: null,
          },
        ],
        activeConfigId: 'e2e-webdav-local',
        url: DAV_URL,
        username: DAV_USER,
        password,
        clientId: 'e2e-client-local',
        deviceLabel: 'E2E 本机',
      },
      // 本地数据：给恢复一个可对比的本地基线
      viewed: [{ id: 'E2E-001', title: 'E2E 记录', status: 'viewed', createdAt: now - 100000 }],
    },
  };
}

test('WebDAV 真容器：上传备份 → 恢复弹窗 → 预览 → 开始恢复 → 结果', async ({}, info) => {
  test.setTimeout(300_000);
  await clearDav();

  const harness = resolveExtensionHarnessOptions(
    { ...process.env, JAVDB_EXTENSION_USE_CHROME_DATA: '0', JAVDB_EXTENSION_PROFILE: info.outputPath('profile-flow') } as never,
    process.cwd(),
  );
  const context = await launchExtensionContext(harness, { headless: true });
  try {
    // 只放行本地 WebDAV 容器，其余外站一律中止
    await context.route(/^https?:\/\//, route => {
      const u = new URL(route.request().url());
      if (u.hostname === '127.0.0.1' || u.hostname === 'localhost') return route.continue();
      return route.abort();
    });
    const extensionId = await readExtensionId(context);
    await suppressReleaseAnnouncementForTest(context);
    await seedExtensionStorage(context, seeded());

    const page = await context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-tasks-backup'), {
      waitUntil: 'domcontentloaded',
    });
    await expect(page.locator('#syncDown')).toBeVisible({ timeout: 40_000 });

    // 1) 通过真实后台消息触发上传，容器里产生一个真实备份 zip
    const uploadResp = await page.evaluate(() => new Promise<Record<string, unknown>>((resolve) => {
      chrome.runtime.sendMessage({ type: 'webdav-upload' }, (resp: Record<string, unknown>) => resolve(resp || {}));
    }));
    console.log('uploadResp', JSON.stringify(uploadResp).slice(0, 400));
    expect(uploadResp?.success).toBeTruthy();

    // 2) 打开恢复弹窗，应能列出容器里的备份文件
    await page.locator('#syncDown').click();
    const modal = page.locator('#webdavRestoreModal');
    await expect(modal).toBeVisible({ timeout: 20_000 });
    await expect(modal.locator('#webdavFileList .webdav-file-item')).toHaveCount(1, { timeout: 30_000 });
    await expect(modal.locator('#webdavRestoreSteps .restore-step.active')).toHaveAttribute('data-step', '1');

    // 3) 选中文件后应加载预览统计
    await modal.locator('#webdavFileList .webdav-file-item').first().click();
    await expect(modal.locator('#webdavDataPreview')).toBeVisible({ timeout: 30_000 });
    await expect(modal.locator('#webdavRestoreConfirm')).toBeVisible({ timeout: 10_000 });
    await expect(modal.locator('#webdavRestoreSteps .restore-step.active')).toHaveAttribute('data-step', '2');
    await page.screenshot({ path: info.outputPath('01-restore-preview.png'), fullPage: false });

    // 交互：全选/反选按钮把可用类别全取消，再点一次全选回来
    const readVisibleCheckboxes = () => page.evaluate(() => {
      const toggle = document.querySelector('#webdavRestoreCategoryToggle');
      const section = toggle ? toggle.closest('.restore-options-section') : document;
      return Array.from((section || document).querySelectorAll('.form-group-checkbox input[type=checkbox]'))
        .filter((e) => !(e as HTMLInputElement).disabled && (e as HTMLElement).getClientRects().length > 0)
        .map((e) => (e as HTMLInputElement).checked);
    });
    await modal.locator('#webdavRestoreCategoryToggle').click();
    expect((await readVisibleCheckboxes()).every(v => v === false)).toBe(true);
    await modal.locator('#webdavRestoreCategoryToggle').click();
    expect((await readVisibleCheckboxes()).every(v => v === true)).toBe(true);

    // 4) 开始恢复 → 结果弹窗
    await modal.locator('#webdavRestoreConfirm').click();
    // 确认恢复策略弹窗
    await expect(page.locator('#confirmOk')).toBeVisible({ timeout: 15_000 });
    await page.screenshot({ path: info.outputPath('05-restore-confirm.png'), fullPage: false });
    await page.locator('#confirmOk').click();
    const results = page.locator('#restoreResultsContainer');
    await expect(results).toBeVisible({ timeout: 60_000 });
    await expect(results).toContainText('恢复完成');
    await expect(modal.locator('#webdavRestoreSteps .restore-step.active')).toHaveAttribute('data-step', '4');
    await page.screenshot({ path: info.outputPath('02-restore-result.png'), fullPage: false });
  } finally {
    await context.close();
  }
});

test('WebDAV 真容器：空目录打开恢复弹窗给出明确提示', async ({}, info) => {
  test.setTimeout(240_000);
  await clearDav();
  const harness = resolveExtensionHarnessOptions(
    { ...process.env, JAVDB_EXTENSION_USE_CHROME_DATA: '0', JAVDB_EXTENSION_PROFILE: info.outputPath('profile-empty') } as never,
    process.cwd(),
  );
  const context = await launchExtensionContext(harness, { headless: true });
  try {
    await context.route(/^https?:\/\//, route => {
      const u = new URL(route.request().url());
      if (u.hostname === '127.0.0.1' || u.hostname === 'localhost') return route.continue();
      return route.abort();
    });
    const extensionId = await readExtensionId(context);
    await suppressReleaseAnnouncementForTest(context);
    await seedExtensionStorage(context, seeded());
    const page = await context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-tasks-backup'), { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#syncDown')).toBeVisible({ timeout: 40_000 });
    await page.locator('#syncDown').click();
    const modal = page.locator('#webdavRestoreModal');
    await expect(modal).toBeVisible({ timeout: 20_000 });
    await expect(modal.locator('#webdavRestoreError')).toBeVisible({ timeout: 30_000 });
    await expect(modal.locator('#webdavRestoreErrorMessage')).toContainText('在云端未找到任何备份文件');
    await expect(modal.locator('#webdavRestoreError h4')).toContainText('云端还没有备份');
    await page.screenshot({ path: info.outputPath('03-restore-empty.png'), fullPage: false });
  } finally {
    await context.close();
  }
});

test('WebDAV 真容器：密码错误时恢复弹窗给出错误提示', async ({}, info) => {
  test.setTimeout(240_000);
  await clearDav();
  const harness = resolveExtensionHarnessOptions(
    { ...process.env, JAVDB_EXTENSION_USE_CHROME_DATA: '0', JAVDB_EXTENSION_PROFILE: info.outputPath('profile-badpass') } as never,
    process.cwd(),
  );
  const context = await launchExtensionContext(harness, { headless: true });
  try {
    await context.route(/^https?:\/\//, route => {
      const u = new URL(route.request().url());
      if (u.hostname === '127.0.0.1' || u.hostname === 'localhost') return route.continue();
      return route.abort();
    });
    const extensionId = await readExtensionId(context);
    await suppressReleaseAnnouncementForTest(context);
    await seedExtensionStorage(context, seeded('wrong-password'));
    const page = await context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-tasks-backup'), { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#syncDown')).toBeVisible({ timeout: 40_000 });
    await page.locator('#syncDown').click();
    const modal = page.locator('#webdavRestoreModal');
    await expect(modal).toBeVisible({ timeout: 20_000 });
    await expect(modal.locator('#webdavRestoreError')).toBeVisible({ timeout: 30_000 });
    const errText = await modal.locator('#webdavRestoreErrorMessage').innerText();
    console.log('wrong-pass error:', errText);
    expect(errText.length).toBeGreaterThan(0);
    await page.screenshot({ path: info.outputPath('04-restore-badpass.png'), fullPage: false });
  } finally {
    await context.close();
  }
});
