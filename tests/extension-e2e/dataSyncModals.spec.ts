/**
 * @file dataSyncModals.spec.ts
 * @description 真浏览器：数据同步页两个模态框按合并后的设计稿呈现——
 *   发现未完成的同步（续传确认）与 Cloudflare 人机验证（确认 → 进行中）。
 *   种子只走 chrome.storage.local（与既有 e2e 同一套种子手法），外站请求全部由 route 拦截。
 * @module tests/extension-e2e
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  extensionPageUrl,
  launchExtensionContext,
  readExtensionId,
  resolveExtensionHarnessOptions,
  seedExtensionStorage,
  suppressReleaseAnnouncementForTest,
} from '../../scripts/extensionHarness';

const EMAIL = 'e2e@example.test';
const VERIFY_URL = 'https://verify.example.test/challenge';
const CHALLENGE_HTML = '<!doctype html><html><head><title>Security Verification</title></head><body>challenge</body></html>';

const RESUME_SYNC_SEED = {
  type: 'want',
  userEmail: EMAIL,
  currentPage: 12,
  currentVideoIndex: 0,
  totalPages: 48,
  videoCount: 186,
  syncedCount: 186,
  errorCount: 0,
  newRecords: 24,
  updatedRecords: 162,
  mode: 'full',
};

function seeded(now: number): Record<string, unknown> {
  return {
    settings: {
      cloudSync: { enabled: false },
      newWorks: { enabled: false },
      actorSync: { enabled: true, autoSync: false, syncInterval: 1440, requestInterval: 0, batchSize: 20, maxRetries: 1, urls: {} },
      emby: { enabled: false, mediaServers: [] },
      display: {},
      libraryMatchStatus: {},
    },
    lists: {},
    viewed: {},
    user_profile: { email: EMAIL, username: 'e2e', userType: 'normal', isLoggedIn: true, lastUpdated: now },
    sync_progress: { ...RESUME_SYNC_SEED, timestamp: now - 3 * 60 * 1000 },
  };
}

async function boxOf(locator: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const box = await locator.boundingBox();
  expect(box, '模态框没有渲染出可测量的盒子').not.toBeNull();
  return box as { x: number; y: number; width: number; height: number };
}

async function snapshot(page: Page, file: string): Promise<string> {
  const target = page.locator('.cloudflare-verification-modal .verification-content');
  await expect(target).toBeVisible();
  const path = await page.screenshot({ path: file });
  return path;
}

test('数据同步两个模态框按设计稿呈现：续传确认、Cloudflare 确认与进行中', async ({}, info) => {
  test.setTimeout(240_000);
  const now = Date.now();
  const harness = resolveExtensionHarnessOptions(
    { ...process.env, JAVDB_EXTENSION_USE_CHROME_DATA: '0', JAVDB_EXTENSION_PROFILE: info.outputPath('profile-modals') } as never,
    process.cwd(),
  );
  const context = await launchExtensionContext(harness, { headless: true });
  try {
    await context.route(/^https?:\/\//, route => {
      const url = new URL(route.request().url());
      if (url.hostname === 'verify.example.test' && url.pathname === '/challenge') {
        return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: CHALLENGE_HTML });
      }
      return route.abort();
    });
    const extensionId = await readExtensionId(context);
    await suppressReleaseAnnouncementForTest(context);
    await seedExtensionStorage(context, seeded(now));

    const page = await context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-tasks-sync'), { waitUntil: 'domcontentloaded' });
    await expect(page.locator('.sync-shell')).toBeVisible({ timeout: 40_000 });

    // —— 1. 续传确认：派发 sync-requested，命中种子进度后先弹「发现未完成的同步」
    await page.evaluate(() => {
      document.dispatchEvent(new CustomEvent('sync-requested', { detail: { type: 'want' } }));
    });
    const resumeModal = page.locator('.cloudflare-verification-modal .verification-content');
    await expect(resumeModal).toBeVisible({ timeout: 20_000 });
    await expect(resumeModal).toContainText('发现未完成的同步');
    await expect(resumeModal).toContainText('检测到上次同步未完成，可从上次中断的位置继续。');
    await expect(resumeModal).toContainText('第 12 / 48 页');
    await expect(resumeModal).toContainText('186 个视频');
    await expect(resumeModal).toContainText('24 个 / 162 个');
    await expect(resumeModal).toContainText('继续同步将从上次中断位置继续，已同步的 186 个视频不会重复处理。');
    await expect(resumeModal.locator('.resume-progress-row')).toHaveCount(5);
    await expect(resumeModal.locator('.resume-progress-fill')).toHaveAttribute('style', /width:\s*25%/);
    await expect(resumeModal.locator('.verification-cancel-btn')).toHaveText('重新开始');
    await expect(resumeModal.locator('.verification-complete-btn')).toHaveText('继续同步');
    await expect(resumeModal).toHaveCSS('border-radius', '16px');
    await expect(resumeModal).toHaveCSS('max-width', '560px');
    await expect(resumeModal.locator('.verification-complete-btn')).toHaveCSS('background-color', 'rgb(59, 130, 246)');
    const resumeBox = await boxOf(resumeModal);
    expect(resumeBox.width).toBeLessThanOrEqual(560);
    expect(resumeBox.y).toBeGreaterThanOrEqual(0);
    expect(resumeBox.y + resumeBox.height).toBeLessThanOrEqual(900);
    await snapshot(page, info.outputPath('01-resume-modal.png'));

    // ESC 关掉续传确认（不进入实际同步）
    await page.keyboard.press('Escape');
    await expect(resumeModal).toHaveCount(0);

    // —— 2. Cloudflare 确认：从 SW 发消息，走真实 onMessage 链路
    const worker = context.serviceWorkers().find(w => w.url().startsWith('chrome-extension://'))
      ?? await context.waitForEvent('serviceworker');
    await worker.evaluate((url: string) => { void chrome.runtime.sendMessage({ type: 'cloudflare-verification-request', url }); }, VERIFY_URL);
    const confirmModal = page.locator('.cloudflare-verification-modal .verification-content');
    await expect(confirmModal).toBeVisible({ timeout: 20_000 });
    await expect(confirmModal).toContainText('需要人机验证');
    await expect(confirmModal).toContainText('检测到 Cloudflare 人机验证');
    await expect(confirmModal).toContainText('点击「开始验证」打开验证页面');
    await expect(confirmModal).toContainText('返回此窗口点击「验证完成」');
    await expect(confirmModal).toContainText('验证页面：verify.example.test');
    await expect(confirmModal.locator('.verification-step-num')).toHaveText(['1', '2', '3', '4']);
    await expect(confirmModal.locator('.verification-cancel-btn')).toHaveText('取消同步');
    await expect(confirmModal.locator('.verification-complete-btn')).toHaveText('开始验证');
    await expect(confirmModal.locator('.verification-header')).toHaveCSS('background-color', 'rgb(248, 250, 252)');
    await expect(confirmModal).toHaveCSS('border-radius', '16px');
    await expect(confirmModal).toHaveCSS('max-width', '520px');
    const confirmBox = await boxOf(confirmModal);
    expect(confirmBox.width).toBeLessThanOrEqual(520);
    expect(confirmBox.y + confirmBox.height).toBeLessThanOrEqual(900);
    await snapshot(page, info.outputPath('02-cloudflare-confirm.png'));

    // —— 3. 点「开始验证」→ 开验证标签页 → 进行中模态（等待验证中）
    await confirmModal.locator('.verification-complete-btn').click();
    const promptModal = page.locator('.cloudflare-verification-modal .verification-content');
    await expect(promptModal).toBeVisible({ timeout: 20_000 });
    await expect(promptModal).toContainText('正在进行人机验证');
    await expect(promptModal).toContainText('请在新标签页中完成验证');
    await expect(promptModal).toContainText('验证标签页已打开，请按以下步骤操作：');
    await expect(promptModal).toContainText('重要提示');
    await expect(promptModal).toContainText('不要手动关闭验证标签页');
    await expect(promptModal).toContainText('等待验证中...');
    await expect(promptModal.locator('.verification-step-num')).toHaveText(['1', '2', '3', '4']);
    await expect(promptModal.locator('.verification-tips li')).toHaveCount(3);
    await expect(promptModal.locator('.verification-complete-btn')).toHaveText('验证完成');
    await expect(promptModal.locator('.verification-cancel-btn')).toHaveText('取消同步');
    await expect(promptModal.locator('.verification-close')).toHaveCount(1);
    await expect(promptModal).toHaveCSS('max-width', '520px');
    const promptBox = await boxOf(promptModal);
    expect(promptBox.width).toBeLessThanOrEqual(520);
    expect(promptBox.y).toBeGreaterThanOrEqual(0);
    expect(promptBox.y + promptBox.height).toBeLessThanOrEqual(900);
    await snapshot(page, info.outputPath('03-cloudflare-prompt.png'));

    // 取消验证，模态应关闭
    await promptModal.locator('.verification-cancel-btn').click();
    await expect(page.locator('.cloudflare-verification-modal')).toHaveCount(0);
  } finally {
    await context.close();
  }
});
