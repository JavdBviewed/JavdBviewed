/**
 * @file dataSyncResume.spec.ts
 * @description 真浏览器：页面关掉留下的未收尾断点——下次进页补记一条中断记录且不重复；
 *   「已观看+想看」停在想看阶段时从想看继续（不重跑已观看）；「重新开始」只清本流程断点；
 *   进度面板带真实提示与日志入口。外站请求全部由 route 拦截。
 * @module tests/extension-e2e
 */
import { expect, test, type Page } from '@playwright/test';
import {
  extensionPageUrl,
  launchExtensionContext,
  readExtensionId,
  resolveExtensionHarnessOptions,
  seedExtensionStorage,
  suppressReleaseAnnouncementForTest,
} from '../../scripts/extensionHarness';

const EMAIL = 'resume@example.test';
const NOW = Date.now();

function staleProgress(now: number): Record<string, unknown> {
  return {
    type: 'want',
    userEmail: EMAIL,
    currentPage: 4,
    currentVideoIndex: 73,
    totalPages: 67,
    videoCount: 1334,
    syncedCount: 73,
    errorCount: 0,
    newRecords: 24,
    updatedRecords: 49,
    timestamp: now - 5 * 60 * 1000,
    mode: 'full',
    flowType: 'all',
    stage: 'want',
    status: 'running',
    runStartedAt: now - 6 * 60 * 1000,
    heartbeatAt: now - 2 * 60 * 1000,
  };
}

function seeded(now: number, withStandaloneWant = false): Record<string, unknown> {
  const profile = { email: EMAIL, username: 'e2e', userType: 'normal', isLoggedIn: true, lastUpdated: now };
  const progress: Record<string, unknown> = { [`${EMAIL}::all`]: staleProgress(now) };
  if (withStandaloneWant) {
    progress[`${EMAIL}::want`] = {
      type: 'want',
      userEmail: EMAIL,
      currentPage: 9,
      currentVideoIndex: 4,
      totalPages: 20,
      videoCount: 400,
      syncedCount: 170,
      errorCount: 0,
      newRecords: 0,
      updatedRecords: 0,
      timestamp: now - 60_000,
      mode: 'full',
      status: 'interrupted',
    };
  }
  return {
    settings: {
      cloudSync: { enabled: false },
      newWorks: { enabled: false },
      emby: { enabled: false, mediaServers: [] },
      display: {},
      libraryMatchStatus: {},
      dataSync: { requestInterval: 0, urls: { wantWatch: 'https://javdb.test.invalid/users/want_watch_videos', watchedVideos: 'https://javdb.test.invalid/users/watched_videos' } },
    },
    lists: {},
    viewed: {},
    user_profile: profile,
    sync_progress_v2: progress,
    sync_history_v1: [],
  };
}

async function boot(profile: string): Promise<{
    context: Awaited<ReturnType<typeof launchExtensionContext>>;
    page: Page;
}> {
    const harness = resolveExtensionHarnessOptions(
        { ...process.env, JAVDB_EXTENSION_USE_CHROME_DATA: '0', JAVDB_EXTENSION_PROFILE: profile } as never,
        process.cwd(),
    );
    const context = await launchExtensionContext(harness, { headless: true });
    await context.route(/^https?:\/\//, route => route.abort());
    const extensionId = await readExtensionId(context);
    await suppressReleaseAnnouncementForTest(context);
    const page = await context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-tasks-sync'), { waitUntil: 'domcontentloaded' });
    await expect(page.locator('.sync-shell')).toBeVisible({ timeout: 40_000 });
    return { context, page };
}

test('页面关掉留下的断点：下次进页补记一条中途中断，重进不重复', async ({}, info) => {
    test.setTimeout(240_000);
    const { context, page } = await boot(info.outputPath('profile-history'));
    try {
        await seedExtensionStorage(context, seeded(NOW));

        // 重新打开一次让种子生效后再核对（种子在页面加载前写入）
        await page.reload({ waitUntil: 'domcontentloaded' });
        await expect(page.locator('.sync-shell')).toBeVisible({ timeout: 40_000 });

        const row = page.locator('.sync-history-row', { hasText: '中途中断' });
        await expect(row.first()).toBeVisible({ timeout: 30_000 });
        await expect(row.first()).toContainText('JavDB · 已观看+想看');
        await expect(row.first()).toContainText('想看');
        await expect(row.first()).toContainText('第 4/67 页');
        await expect(row.first()).toContainText('控制台页面关闭或刷新');

        // 中断记录写进了同步记录，并带上断点标记，重复打开不会叠第二条
        const stored = await page.evaluate(async () => {
            const all = await chrome.storage.local.get(['sync_history_v1', 'sync_progress_v2']);
            return (all as { sync_history_v1?: Array<Record<string, unknown>>; sync_progress_v2?: Record<string, Record<string, unknown>> });
        });
        const interrupted = (stored.sync_history_v1 || []).filter(item => item.outcome === 'interrupted');
        expect(interrupted).toHaveLength(1);
        expect(interrupted[0]).toMatchObject({ kind: 'records', siteId: 'javdb', stageName: '想看', lastPage: 4, totalPages: 67 });
        expect(stored.sync_progress_v2?.[`${EMAIL}::all`]).toMatchObject({ status: 'interrupted' });

        await page.reload({ waitUntil: 'domcontentloaded' });
        await expect(page.locator('.sync-shell')).toBeVisible({ timeout: 40_000 });
        await page.waitForTimeout(1500);
        const afterReload = await page.evaluate(async () => {
            const all = await chrome.storage.local.get('sync_history_v1');
            const rows = ((all as { sync_history_v1?: Array<Record<string, unknown>> }).sync_history_v1) || [];
            return rows.filter(item => item.outcome === 'interrupted').length;
        });
        expect(afterReload, '重复进页又记了一条中断').toBe(1);
        await page.screenshot({ path: info.outputPath('01-interrupted-history.png'), fullPage: true });
    } finally {
        await context.close();
    }
});

test('续传弹窗：已观看+想看停在想看阶段，继续时不重跑已观看，进度面板带提示', async ({}, info) => {
    test.setTimeout(240_000);
    const harness = resolveExtensionHarnessOptions(
        { ...process.env, JAVDB_EXTENSION_USE_CHROME_DATA: '0', JAVDB_EXTENSION_PROFILE: info.outputPath('profile-resume') } as never,
        process.cwd(),
    );
    const context = await launchExtensionContext(harness, { headless: true });
    try {
        await context.route(/^https?:\/\//, route => route.abort());
        const extensionId = await readExtensionId(context);
        await suppressReleaseAnnouncementForTest(context);
        await seedExtensionStorage(context, seeded(Date.now()));
        const page = await context.newPage();
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-tasks-sync'), { waitUntil: 'domcontentloaded' });
        await expect(page.locator('.sync-shell')).toBeVisible({ timeout: 40_000 });

        // 记录进度面板里的每一句文案，用来判断有没有重跑已观看阶段
        await page.evaluate(() => {
            const seen: string[] = [];
            (window as unknown as { __progressSeen: string[] }).__progressSeen = seen;
            const box = document.getElementById('syncProgress');
            if (box) {
                new MutationObserver(() => seen.push((box.textContent || '').replace(/\s+/g, ' ').trim()))
                    .observe(box, { subtree: true, childList: true, characterData: true });
            }
        });

        await page.evaluate(() => {
            document.dispatchEvent(new CustomEvent('sync-requested', { detail: { type: 'all' } }));
        });
        const modal = page.locator('.cloudflare-verification-modal');
        await expect(modal).toBeVisible({ timeout: 20_000 });
        await expect(modal).toContainText('发现未完成的同步');
        await expect(modal).toContainText('已观看+想看 · 想看阶段');
        await expect(modal).toContainText('第 4/67 页');
        await expect(modal).toContainText('73 个视频');
        await expect(modal).toContainText('上次中断：控制台页面关闭或刷新');
        await page.screenshot({ path: info.outputPath('02-resume-modal.png') });

        await modal.locator('.verification-complete-btn').click();
        await expect(page.locator('#syncProgress')).toBeVisible({ timeout: 10_000 });
        await expect(page.locator('#syncProgressHint')).toContainText('同步期间请保持控制台页面打开；中断后下次可继续');
        await expect(page.locator('#syncProgressLogBtn')).toHaveText('在日志中心查看同步日志');
        await page.screenshot({ path: info.outputPath('03-progress-hint.png') });

        // 外站被拦截，这一趟会因账号信息拿不到而失败收尾；收尾记录必须停在想看阶段，不能出现已观看阶段
        await expect(page.locator('#syncProgress')).toBeHidden({ timeout: 30_000 });
        const readLatestRecord = async (): Promise<Record<string, unknown>> => page.evaluate(async () => {
            const all = await chrome.storage.local.get('sync_history_v1');
            const rows = ((all as { sync_history_v1?: Array<Record<string, unknown>> }).sync_history_v1) || [];
            return rows.sort((a, b) => Number(b.startedAt) - Number(a.startedAt))[0] || {};
        });
        await expect.poll(readLatestRecord, { timeout: 20_000 }).toMatchObject({ outcome: 'failed', stageName: '想看' });
        const latestRecord = await readLatestRecord();
        expect(String(latestRecord.message)).toContain('想看');
        await page.screenshot({ path: info.outputPath('04-resume-result.png'), fullPage: true });
    } finally {
        await context.close();
    }
});

test('重新开始只清本流程断点：独立想看的断点保留', async ({}, info) => {
    test.setTimeout(240_000);
    const harness = resolveExtensionHarnessOptions(
        { ...process.env, JAVDB_EXTENSION_USE_CHROME_DATA: '0', JAVDB_EXTENSION_PROFILE: info.outputPath('profile-restart') } as never,
        process.cwd(),
    );
    const context = await launchExtensionContext(harness, { headless: true });
    try {
        await context.route(/^https?:\/\//, route => route.abort());
        const extensionId = await readExtensionId(context);
        await suppressReleaseAnnouncementForTest(context);
        await seedExtensionStorage(context, seeded(Date.now(), true));
        const page = await context.newPage();
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-tasks-sync'), { waitUntil: 'domcontentloaded' });
        await expect(page.locator('.sync-shell')).toBeVisible({ timeout: 40_000 });

        await page.evaluate(() => {
            document.dispatchEvent(new CustomEvent('sync-requested', { detail: { type: 'all' } }));
        });
        const modal = page.locator('.cloudflare-verification-modal');
        await expect(modal).toBeVisible({ timeout: 20_000 });
        await modal.locator('.verification-cancel-btn').click();
        await page.waitForTimeout(1200);

        const stored = await page.evaluate(async () => {
            const all = await chrome.storage.local.get('sync_progress_v2');
            return (all as { sync_progress_v2?: Record<string, Record<string, unknown>> }).sync_progress_v2 || {};
        });
        const allFlow = stored[`${EMAIL}::all`];
        const standaloneWant = stored[`${EMAIL}::want`];
        expect(standaloneWant, '重新开始把独立想看的断点清掉了').toMatchObject({ currentPage: 9, currentVideoIndex: 4 });
        // all 换成这一趟从已观看第 1 页重新开始，不再停在原来的想看第 4 页
        expect(allFlow).toMatchObject({ flowType: 'all', stage: 'viewed', currentPage: 1 });
        await page.locator('#cancelSyncBtn').click({ timeout: 3000 }).catch(() => undefined);
    } finally {
        await context.close();
    }
});
