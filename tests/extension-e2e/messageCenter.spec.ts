/**
 * @file messageCenter.spec.ts
 * @description 真浏览器验收消息中心：路由桩伪造官方 / 我的云 /v1/messages，
 *   面板打开显示消息 → 未读数字 → 展开正文 → 撤回消息显示「已作废」→ 标记已读数字减少
 * @module tests/extension-e2e
 */
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import path from 'node:path';
import {
  extensionPageUrl,
  launchExtensionContext,
  readExtensionId,
  resolveExtensionHarnessOptions,
  suppressReleaseAnnouncementForTest,
} from '../../scripts/extensionHarness';

const CLOUD_BASE = 'http://127.0.0.1:18080';
const HOUR = 3_600_000;

interface FixtureResult {
  officialMessages: unknown[];
  cloudMessages: unknown[];
}

function buildFixtures(now: number): FixtureResult {
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  const yesterday = startOfToday.getTime() - 12 * HOUR;
  const earlier = startOfToday.getTime() - 3 * 24 * HOUR;

  const officialMessages = [
    {
      id: 'o1',
      revision: 1,
      kind: 'announcement',
      severity: 'important',
      title: '版本 3.0 更新说明',
      body: '第一段：多站点支持与页内播放已经上线。\n\n第二段：批量下载支持断点续传。\n\n第三段：已知问题会在下个版本修复。',
      links: [{ label: '查看更新日志', url: 'https://example.com/changelog' }],
      publishedAt: now - HOUR,
      status: 'active',
    },
    {
      id: 'o2',
      revision: 2,
      kind: 'announcement',
      severity: 'normal',
      title: '误发的测试推送',
      body: '这条消息已经作废。',
      links: [{ label: '查看详情', url: 'https://example.com/void' }],
      publishedAt: now - 3 * HOUR,
      status: 'recalled',
      recallPolicy: 'show',
      recallReason: '误发',
    },
    {
      id: 'o3',
      revision: 1,
      kind: 'announcement',
      severity: 'normal',
      title: '关于 115 网盘维护',
      body: '维护窗口内同步会短暂失败，正文过期后仍可读。',
      links: [{ label: '查看维护进度', url: 'https://example.com/progress' }],
      publishedAt: earlier,
      expiresAt: now - HOUR,
      status: 'active',
    },
    {
      id: 'o4',
      revision: 1,
      kind: 'system',
      severity: 'normal',
      title: '同步任务失败提醒',
      body: '昨天的同步任务失败了，请到同步页查看。',
      publishedAt: yesterday,
      status: 'active',
    },
  ];

  const cloudMessages = [
    {
      id: 'c1',
      revision: 1,
      kind: 'cloud',
      severity: 'important',
      title: '云同步失败',
      body: '你的云同步任务失败，请检查连接。',
      publishedAt: now - 2 * HOUR,
      status: 'active',
    },
  ];

  return { officialMessages, cloudMessages };
}

async function stubMessageRoutes(context: BrowserContext, fixtures: FixtureResult): Promise<string[]> {
  const requested: string[] = [];

  // 后注册的优先匹配：先兜底 abort 其他外站，再精确拦 /v1/messages
  await context.route(/^https?:\/\//, route => route.abort());
  await context.route('**/v1/messages**', async (route) => {
    const url = new URL(route.request().url());
    requested.push(url.toString());
    const isCloud = url.hostname === '127.0.0.1';
    const payload = isCloud
      ? { serverRevision: 1, messages: fixtures.cloudMessages }
      : { serverRevision: 4, messages: fixtures.officialMessages };
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(payload),
    });
  });

  return requested;
}

async function seedMessageCenterState(context: BrowserContext): Promise<void> {
  const worker = context.serviceWorkers().find(candidate => candidate.url().startsWith('chrome-extension://'))
    ?? await context.waitForEvent('serviceworker', { timeout: 15_000 });
  await worker.evaluate(async (cloudBase) => {
    await chrome.storage.local.remove([
      'message_center_read_v1',
      'message_center_hidden_v1',
      'message_center_cache_v1',
    ]);
    await chrome.storage.local.set({
      cloud_sync_settings_v1: {
        baseUrl: cloudBase,
        deviceLabel: 'E2E',
        accountIdentifier: '',
        accountPassword: '',
        deviceId: 'e2e-message-device',
        updatedAt: Date.now(),
      },
      cloud_sync_session_v1: {
        accessToken: 'e2e-cloud-token',
        refreshToken: 'e2e-cloud-refresh',
        userId: 'e2e-user',
        deviceId: 'e2e-message-device',
        savedAt: Date.now(),
      },
    });
  }, CLOUD_BASE);
}

function resolveTestHarnessOptions(userDataDir: string): ReturnType<typeof resolveExtensionHarnessOptions> {
  return resolveExtensionHarnessOptions({
    ...process.env,
    JAVDB_EXTENSION_PROFILE: path.resolve(userDataDir),
  }, process.cwd());
}

async function openDashboard(context: BrowserContext, extensionId: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html'), {
    waitUntil: 'domcontentloaded',
  });
  await page.waitForFunction(() => Boolean(document.querySelector('#jdb-msgc-bell')));
  return page;
}

test.describe('消息中心', () => {
  test('铃铛角标 → 面板 → 展开正文 → 撤回作废 → 标记已读数字减少', async ({}, testInfo) => {
    const context = await launchExtensionContext(
      resolveTestHarnessOptions(testInfo.outputPath('profile')),
      { headless: false, channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium' },
    );

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);

      const fixtures = buildFixtures(Date.now());
      const requested = await stubMessageRoutes(context, fixtures);
      await seedMessageCenterState(context);

      const page = await openDashboard(context, extensionId);

      const bell = page.locator('#jdb-msgc-bell');
      const badge = bell.locator('.jdb-msgc-badge');
      const panel = page.locator('[data-msgc-panel]');

      // 页面打开即拉一次，角标 = 两个来源未读之和（o1 / o4 / c1）
      await expect(badge).toBeVisible();
      await expect(badge).toHaveText('3');

      await bell.click();
      await expect(panel).toBeVisible();
      await expect(page.locator('[data-msgc-unread]')).toHaveText('5 条 · 3 条未读');

      // 来源 chip：全部 / 未读 / 官方 / 我的云
      await expect(page.locator('[data-msgc-chip="all"]')).toHaveText('全部 5');
      await expect(page.locator('[data-msgc-chip="unread"]')).toHaveText('未读 3');
      await expect(page.locator('[data-msgc-chip="official"]')).toHaveText('官方 4');
      await expect(page.locator('[data-msgc-chip="cloud"]')).toHaveText('我的云 1');

      // 列表：来源小标签 + 今天/昨天/更早分组
      await expect(page.locator('[data-msgc-key]')).toHaveCount(5);
      await expect(page.locator('[data-msgc-key="official:o1"] [data-msgc-source-tag="official"]')).toHaveText('官方');
      await expect(page.locator('[data-msgc-key="cloud:c1"] [data-msgc-source-tag="cloud"]')).toHaveText('我的云');
      await expect(panel).toContainText('今天');
      await expect(panel).toContainText('昨天');
      await expect(panel).toContainText('更早');

      // 撤回 show：条目保留并标「该消息已作废」
      const recalled = page.locator('[data-msgc-key="official:o2"]');
      await expect(recalled.locator('[data-msgc-item-status="void"]')).toHaveText('该消息已作废');

      // 过期：列表标「已过期」
      await expect(page.locator('[data-msgc-key="official:o3"] [data-msgc-item-status="expired"]')).toHaveText('已过期');

      // 展开正文（就地展开、三段正文、展开同时标记已读 → 未读数减少）
      const firstItem = page.locator('[data-msgc-key="official:o1"]');
      await firstItem.click();
      const detail = page.locator('[data-msgc-detail="official:o1"]');
      await expect(detail).toBeVisible();
      await expect(detail).toContainText('第一段：多站点支持与页内播放已经上线。');
      await expect(detail).toContainText('第三段：已知问题会在下个版本修复。');
      await expect(detail.locator('a')).toHaveAttribute('href', 'https://example.com/changelog');
      await expect(page.locator('[data-msgc-unread]')).toHaveText('5 条 · 2 条未读');
      await expect(badge).toHaveText('2');

      // 展开撤回条目：链接禁用
      await recalled.click();
      const recalledDetail = page.locator('[data-msgc-detail="official:o2"]');
      await expect(recalledDetail).toBeVisible();
      await expect(recalledDetail.locator('[data-msgc-link]')).toHaveAttribute('aria-disabled', 'true');

      // 全部已读：未读清零、角标隐藏
      await page.locator('[data-msgc-action="mark-all"]').click();
      await expect(page.locator('[data-msgc-unread]')).toHaveText('5 条 · 0 条未读');
      await expect(badge).toBeHidden();

      // Esc 关闭面板
      await page.keyboard.press('Escape');
      await expect(panel).toBeHidden();

      // 面板底部「查看全部消息」→ 全屏列表 → 返回（面板保持关闭）
      await bell.click();
      await expect(panel).toBeVisible();
      const openAll = page.locator('[data-msgc-panel] [data-msgc-action="open-all"]');
      await expect(openAll).toHaveText('查看全部消息 ›');
      await openAll.click();
      const allView = page.locator('[data-msgc-all]');
      await expect(allView).toBeVisible();
      await expect(panel).toBeHidden();
      await expect(allView.locator('[data-msgc-key]')).toHaveCount(5);
      await expect(allView.locator('[data-msgc-all-chip="all"]')).toHaveText('全部 5');
      await allView.locator('[data-msgc-all-action="back"]').click();
      await expect(page.locator('#jdb-msgc-all-overlay')).toBeHidden();
      await expect(panel).toBeHidden();

      // 两个来源都走 /v1/messages?since=0（官方与我的云各自一次）
      expect(requested.some(url => url.includes('/v1/messages?since=0'))).toBe(true);
      expect(requested.some(url => url.startsWith(CLOUD_BASE))).toBe(true);
      expect(requested.some(url => !url.startsWith(CLOUD_BASE))).toBe(true);
    } finally {
      await context.close();
    }
  });

  test('我的云没连上：官方照常显示，仅一行淡字', async ({}, testInfo) => {
    const context = await launchExtensionContext(
      resolveTestHarnessOptions(testInfo.outputPath('profile')),
      { headless: false, channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium' },
    );

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);

      const fixtures = buildFixtures(Date.now());
      await stubMessageRoutes(context, fixtures);
      // 不写 cloud session → 我的云失败
      const worker = context.serviceWorkers().find(candidate => candidate.url().startsWith('chrome-extension://'))
        ?? await context.waitForEvent('serviceworker', { timeout: 15_000 });
      await worker.evaluate(async () => {
        await chrome.storage.local.remove([
          'cloud_sync_session_v1',
          'message_center_read_v1',
          'message_center_hidden_v1',
          'message_center_cache_v1',
        ]);
      });

      const page = await openDashboard(context, extensionId);
      await page.locator('#jdb-msgc-bell').click();
      const panel = page.locator('[data-msgc-panel]');
      await expect(panel).toBeVisible();

      await expect(panel).toContainText('我的云没连上');
      await expect(page.locator('[data-msgc-key="official:o1"]')).toBeVisible();
      await expect(page.locator('[data-msgc-key^="cloud:"]')).toHaveCount(0);
      expect(await panel.locator('[data-msgc-banner="stale"]').isHidden()).toBe(true);
    } finally {
      await context.close();
    }
  });

  test('列表行快捷删除：面板与全部消息页都能一键删本地消息，不展开正文', async ({}, testInfo) => {
    const context = await launchExtensionContext(
      resolveTestHarnessOptions(testInfo.outputPath('profile')),
      { headless: false, channel: process.env.JAVDB_EXTENSION_CHANNEL ?? 'chromium' },
    );

    try {
      const extensionId = await readExtensionId(context);
      await suppressReleaseAnnouncementForTest(context);
      const fixtures = buildFixtures(Date.now());
      await stubMessageRoutes(context, fixtures);
      await seedMessageCenterState(context);

      const page = await openDashboard(context, extensionId);
      const panel = page.locator('[data-msgc-panel]');
      await page.locator('#jdb-msgc-bell').click();
      await expect(panel).toBeVisible();
      await expect(page.locator('[data-msgc-key="official:o1"]')).toBeVisible();
      // 本机消息等其他来源可能同时存在：按删除前的未读数做相对断言，不依赖固定总数
      const unreadBefore = Number(await page.locator('[data-msgc-unread]').getAttribute('data-msgc-unread-count'));

      // 未展开时列表行就有快捷删除按钮；点它只删除本地、不触发展开/已读
      const quickDelete = page.locator('[data-msgc-key="official:o1"] [data-msgc-focus="quick-delete:official:o1"]');
      await expect(quickDelete).toBeVisible();
      await expect(quickDelete).toHaveAttribute('aria-label', '删除本地消息');
      await page.screenshot({ path: '/tmp/msgc/msgc-quickdelete-panel.png' });
      await quickDelete.click();
      await expect(page.locator('[data-msgc-key="official:o1"]')).toHaveCount(0);
      await expect(page.locator('[data-msgc-unread]')).toHaveAttribute('data-msgc-unread-count', String(unreadBefore - 1));
      await expect(page.locator('[data-msgc-detail="official:o1"]')).toHaveCount(0);

      // 全屏列表同样支持行内快捷删除
      await page.locator('[data-msgc-panel] [data-msgc-action="open-all"]').click();
      const allView = page.locator('[data-msgc-all]');
      await expect(allView).toBeVisible();
      await expect(allView.locator('[data-msgc-key]')).not.toHaveCount(0);
      await expect(allView.locator('[data-msgc-key="cloud:c1"]')).toBeVisible();
      const allUnreadBefore = Number(await page.locator('[data-msgc-all-unread]').getAttribute('data-msgc-unread-count'));
      await allView.locator('[data-msgc-key="cloud:c1"] [data-msgc-focus="quick-delete:cloud:c1"]').click();
      await expect(allView.locator('[data-msgc-key="cloud:c1"]')).toHaveCount(0);
      await expect(page.locator('[data-msgc-all-unread]')).toHaveAttribute('data-msgc-unread-count', String(allUnreadBefore - 1));
    } finally {
      await context.close();
    }
  });
});
