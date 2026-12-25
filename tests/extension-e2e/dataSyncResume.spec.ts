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

/** 测试用页面内桩：外站列表页/详情页 HTML 与账号统计都由页面内 fetch / sendMessage 返回，不出网 */
interface SyncStubConfig {
    email: string;
    wantCount: number;
    watchedCount: number;
    itemCount: number;
    /** 第一条跑时挂住的详情 ID（模拟页面关闭时正在取的那一条） */
    hangDetail?: string;
    /** 第一条跑时返回 Cloudflare 挑战页的详情 ID */
    cfDetail?: string;
    /** 挑战页最多返回几次（与内核默认重试 3 次对齐） */
    cfCount?: number;
    /** 是否 stub 验证标签页相关 API：验证完成后 executeScript 返回正常详情页 HTML */
    verifyHtml?: boolean;
}

function installSyncStubs(config: SyncStubConfig): void {
    const itemIds = Array.from({ length: config.itemCount }, (_, index) => `w${index + 1}`);
    const listHtml = (): string => {
        const items = itemIds.map((id, index) => {
            const real = `W-${String(index + 1).padStart(3, '0')}`;
            return `<div class="item"><a href="/v/${id}"><div class="video-title"><strong>${real}</strong></div></a></div>`;
        }).join('');
        return `<!doctype html><html><head><title>JavDB</title></head><body><div class="movie-list">${items}</div></body></html>`;
    };
    const detailHtml = (id: string): string => {
        const index = itemIds.indexOf(id);
        const real = `W-${String(index + 1).padStart(3, '0')}`;
        return `<!doctype html><html><head><title>${real} E2E Title</title></head><body>`
            + `<div class="video-meta panel-block">${real}</div><h2 class="title is-4"><strong>${real}</strong></h2>`
            + `<div class="panel-block"><strong>日期</strong><span class="value">2026-12-24</span></div></body></html>`;
    };
    const challengeHtml = '<!doctype html><html><head><title>Security Verification</title></head><body>'
        + '<div class="cf-challenge">Please complete the security check</div></body></html>';

    const originalFetch = window.fetch.bind(window);
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const parsed = new URL(url, location.href);
        if (parsed.hostname !== 'javdb.test.invalid') {
            return originalFetch(input, init);
        }
        const allowAll = sessionStorage.getItem('e2e-allow-all') === '1';
        if (parsed.pathname.startsWith('/users/')) {
            return new Response(listHtml(), { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
        }
        if (parsed.pathname.startsWith('/v/')) {
            const id = parsed.pathname.slice(3);
            const requests: string[] = JSON.parse(sessionStorage.getItem('e2e-detail-requests') || '[]');
            requests.push(id);
            sessionStorage.setItem('e2e-detail-requests', JSON.stringify(requests));
            if (!allowAll && config.hangDetail === id) {
                // 永不返回：模拟取这一条详情时页面被关掉
                return new Promise<Response>(() => undefined);
            }
            if (!allowAll && config.cfDetail === id) {
                const shown = Number(sessionStorage.getItem('e2e-cf-count') || '0');
                if (shown < (config.cfCount ?? 3)) {
                    sessionStorage.setItem('e2e-cf-count', String(shown + 1));
                    return new Response(challengeHtml, { status: 403, headers: { 'content-type': 'text/html; charset=utf-8' } });
                }
            }
            return new Response(detailHtml(id), { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
        }
        return originalFetch(input, init);
    }) as typeof window.fetch;

    if (config.verifyHtml) {
        const verifiedTab = { id: 9001, url: 'https://javdb.test.invalid/v/' + (config.cfDetail || 'w3'), title: 'Security Verification' };
        const tabsAny = chrome.tabs as unknown as Record<string, unknown>;
        tabsAny.create = ((createProps: { url?: string }, callback?: (tab: typeof verifiedTab) => void) => {
            const tab = { ...verifiedTab, url: createProps?.url || verifiedTab.url };
            if (typeof callback === 'function') {
                setTimeout(() => callback(tab), 0);
                return undefined;
            }
            return Promise.resolve(tab);
        }) as unknown;
        tabsAny.get = ((_tabId: number, callback?: (tab: typeof verifiedTab) => void) => {
            if (typeof callback === 'function') setTimeout(() => callback(verifiedTab), 0);
        }) as unknown;
        tabsAny.remove = (() => Promise.resolve()) as unknown;
        tabsAny.onRemoved = { addListener: () => undefined, removeListener: () => undefined } as unknown;
        const scriptingAny = chrome.scripting as unknown as Record<string, unknown>;
        scriptingAny.executeScript = (async () => [{ result: detailHtml(config.cfDetail || 'w3') }]) as unknown;
    }

    const originalSendMessage = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage = ((message: unknown, callback?: (response: unknown) => void) => {
        if (message && typeof message === 'object' && (message as { type?: string }).type === 'fetch-user-profile') {
            const response = {
                success: true,
                profile: {
                    email: config.email,
                    username: 'e2e',
                    userType: 'normal',
                    isLoggedIn: true,
                    lastUpdated: Date.now(),
                    serverStats: { wantCount: config.wantCount, watchedCount: config.watchedCount },
                },
            };
            if (typeof callback === 'function') {
                setTimeout(() => callback(response), 0);
                return undefined;
            }
            return Promise.resolve(response);
        }
        return originalSendMessage(message as never, callback as never);
    }) as typeof chrome.runtime.sendMessage;
}

function stubSeeded(now: number, email: string): Record<string, unknown> {
    return {
        settings: {
            cloudSync: { enabled: false },
            newWorks: { enabled: false },
            emby: { enabled: false, mediaServers: [] },
            display: {},
            libraryMatchStatus: {},
            dataSync: {
                requestInterval: 0,
                retryCount: 1,
                retryDelay: 0,
                urls: {
                    wantWatch: 'https://javdb.test.invalid/users/want_watch_videos',
                    watchedVideos: 'https://javdb.test.invalid/users/watched_videos',
                },
            },
        },
        lists: {},
        viewed: {},
        user_profile: { email, username: 'e2e', userType: 'normal', isLoggedIn: true, lastUpdated: now },
        sync_history_v1: [],
    };
}

async function bootStubbed(profile: string, stub: SyncStubConfig): Promise<{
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
    await seedExtensionStorage(context, stubSeeded(Date.now(), stub.email));
    await context.addInitScript(installSyncStubs, stub);
    const page = await context.newPage();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-tasks-sync'), { waitUntil: 'domcontentloaded' });
    await expect(page.locator('.sync-shell')).toBeVisible({ timeout: 40_000 });
    return { context, page };
}

async function readLatestHistory(page: Page): Promise<Record<string, unknown>> {
    return page.evaluate(async () => {
        const all = await chrome.storage.local.get('sync_history_v1');
        const rows = ((all as { sync_history_v1?: Array<Record<string, unknown>> }).sync_history_v1) || [];
        return [...rows].sort((a, b) => Number(b.startedAt) - Number(a.startedAt))[0] || {};
    });
}

async function readViewedRecords(page: Page): Promise<Array<Record<string, unknown>>> {
    return page.evaluate(() => new Promise((resolve) => {
        chrome.runtime.sendMessage({ type: 'DB:VIEWED_GET_ALL' }, (response: unknown) => {
            const records = (response as { records?: Array<Record<string, unknown>> } | undefined)?.records || [];
            resolve(records);
        });
    }));
}

async function readProgressMap(page: Page): Promise<Record<string, Record<string, unknown>>> {
    return page.evaluate(async () => {
        const all = await chrome.storage.local.get('sync_progress_v2');
        return ((all as { sync_progress_v2?: Record<string, Record<string, unknown>> }).sync_progress_v2) || {};
    });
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
        await expect(modal).toContainText('第 4 / 67 页');
        await expect(modal).toContainText('73 个视频');
        await expect(modal.locator('.resume-progress-row', { hasText: '上次中断' })).toContainText('控制台页面关闭或刷新');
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


const REAL_EMAIL = 'realtime@example.test';

test('真实运行到第 3 条时刷新页面：重进看到中断与断点，继续后从第 3 条跑完且不重复', async ({}, info) => {
    test.setTimeout(240_000);
    const stub: SyncStubConfig = {
        email: REAL_EMAIL, wantCount: 6, watchedCount: 0, itemCount: 6, hangDetail: 'w3',
    };
    const { context, page } = await bootStubbed(info.outputPath('profile-real-run'), stub);
    try {
        // 真实入口：页面上的「同步已观看与想看」按钮，不预置任何断点
        const syncButton = page.locator('#sync-site-container .sync-row[data-row="番号库"] [data-sync-action="sync-content"]');
        await expect(syncButton).toHaveText('同步');
        await syncButton.click();

        // 等同步实际跑过前两条并停在取第 3 条详情（进度文案 2/6）
        await expect(page.locator('#syncProgress')).toBeVisible({ timeout: 20_000 });
        await expect(page.locator('#detailsProgressText')).toContainText('同步想看视频 (2/6)', { timeout: 30_000 });
        await expect.poll(async () => {
            const map = await readProgressMap(page);
            return map[`${REAL_EMAIL}::all`]?.currentVideoIndex;
        }, { timeout: 10_000 }).toBe(2);

        // 运行中刷新控制台页：下一次打开允许所有详情正常返回
        await page.evaluate(() => sessionStorage.setItem('e2e-allow-all', '1'));
        await page.reload({ waitUntil: 'domcontentloaded' });
        await expect(page.locator('.sync-shell')).toBeVisible({ timeout: 40_000 });

        // 下次进入：同步记录有一条中途中断，断点还在
        const interruptRow = page.locator('.sync-history-row', { hasText: '中途中断' });
        await expect(interruptRow.first()).toBeVisible({ timeout: 60_000 });
        await expect(interruptRow.first()).toContainText('JavDB · 已观看+想看');
        await expect(interruptRow.first()).toContainText('想看');
        await expect(interruptRow.first()).toContainText('第 1/1 页');
        const beforeResume = await readProgressMap(page);
        expect(beforeResume[`${REAL_EMAIL}::all`]).toMatchObject({
            flowType: 'all', stage: 'want', currentPage: 1, currentVideoIndex: 2, status: 'interrupted',
        });
        await page.screenshot({ path: info.outputPath('05-real-interrupted-history.png'), fullPage: true });

        // 再点真实入口 → 续传弹窗 → 继续同步
        await page.locator('#sync-site-container .sync-row[data-row="番号库"] [data-sync-action="sync-content"]').click();
        const modal = page.locator('.cloudflare-verification-modal');
        await expect(modal).toBeVisible({ timeout: 20_000 });
        await expect(modal).toContainText('已观看+想看 · 想看阶段');
        await expect(modal).toContainText('第 1 / 1 页');
        await expect(modal.locator('.resume-progress-row', { hasText: '页内进度' })).toContainText('第 2 条之后');
        await expect(modal.locator('.resume-progress-row', { hasText: '上次中断' })).toContainText('控制台页面关闭或刷新');
        await page.screenshot({ path: info.outputPath('06-real-resume-modal.png') });
        await modal.locator('.verification-complete-btn').click();

        // 跑到完成：结果条报 6 个，记录为 ok，6 条想看记录都在
        await expect(page.locator('#syncResult')).toBeVisible({ timeout: 60_000 });
        await expect(page.locator('#syncResult')).toContainText('同步 6 个视频');
        await expect.poll(async () => (await readLatestHistory(page)).outcome, { timeout: 20_000 }).toBe('ok');
        const latest = await readLatestHistory(page);
        expect(latest).toMatchObject({ outcome: 'ok', syncedCount: 6 });
        expect(String(latest.label)).toContain('JavDB · 已观看+想看');

        const records = (await readViewedRecords(page)).filter(record => /^W-00[1-6]$/.test(String(record.id)));
        expect(records).toHaveLength(6);
        expect(records.every(record => record.status === 'want')).toBe(true);
        const progressAfter = await readProgressMap(page);
        expect(progressAfter[`${REAL_EMAIL}::all`]).toBeUndefined();

        // 续传不是从第 1 条重来：前两条只取过一次，第 3 条起才在续传里继续
        const requests: string[] = await page.evaluate(() => JSON.parse(sessionStorage.getItem('e2e-detail-requests') || '[]'));
        expect(requests.filter(id => id === 'w1')).toHaveLength(1);
        expect(requests.filter(id => id === 'w2')).toHaveLength(1);
        // 第 3 条在中断那一趟请求过一次（挂住），续传时又被请求一次
        expect(requests.filter(id => id === 'w3')).toHaveLength(2);
        expect(requests.filter(id => id === 'w4')).toHaveLength(1);
        expect(requests.filter(id => id === 'w5')).toHaveLength(1);
        expect(requests.filter(id => id === 'w6')).toHaveLength(1);
        await page.screenshot({ path: info.outputPath('07-real-run-finished.png'), fullPage: true });
    } finally {
        await context.close();
    }
});

test('真实 Cloudflare 挑战弹窗取消后：保留页内索引，续传从失败的那一条跑完', async ({}, info) => {
    test.setTimeout(240_000);
    const stub: SyncStubConfig = {
        email: REAL_EMAIL, wantCount: 5, watchedCount: 0, itemCount: 5, cfDetail: 'w3', cfCount: 3,
    };
    const { context, page } = await bootStubbed(info.outputPath('profile-cf-run'), stub);
    try {
        await page.locator('#sync-site-container .sync-row[data-row="番号库"] [data-sync-action="sync-content"]').click();
        await expect(page.locator('#syncProgress')).toBeVisible({ timeout: 20_000 });

        // 内核默认重试 3 次：每次遇到挑战页都会走真实确认弹窗，逐次取消
        for (let attempt = 0; attempt < 3; attempt++) {
            const cancelBtn = page.locator('.cloudflare-verification-modal .verification-cancel-btn');
            await expect(cancelBtn).toBeVisible({ timeout: 20_000 });
            await expect(page.locator('.cloudflare-verification-modal')).toContainText('检测到 Cloudflare 人机验证');
            await cancelBtn.click();
            await expect(page.locator('.cloudflare-verification-modal')).toHaveCount(0, { timeout: 10_000 });
        }

        // 同步以失败收尾：断点停在失败的第 3 条（索引 2），原因记为 cloudflare
        await expect(page.locator('#syncProgress')).toBeHidden({ timeout: 30_000 });
        await expect.poll(async () => (await readLatestHistory(page)).outcome, { timeout: 20_000 }).toBe('failed');
        const failedRecord = await readLatestHistory(page);
        expect(String(failedRecord.message)).toContain('Cloudflare 人机验证未完成');
        expect(failedRecord).toMatchObject({ lastPage: 1, totalPages: 1, stageName: '想看' });
        const progress = await readProgressMap(page);
        expect(progress[`${REAL_EMAIL}::all`]).toMatchObject({
            flowType: 'all', stage: 'want', currentVideoIndex: 2, reasonCode: 'cloudflare', status: 'interrupted',
        });

        // 再点入口 → 续传弹窗带上次中断原因与页内进度
        await page.locator('#sync-site-container .sync-row[data-row="番号库"] [data-sync-action="sync-content"]').click();
        const modal = page.locator('.cloudflare-verification-modal');
        await expect(modal).toBeVisible({ timeout: 20_000 });
        await expect(modal.locator('.resume-progress-row', { hasText: '页内进度' })).toContainText('第 2 条之后');
        await expect(modal).toContainText('Cloudflare 人机验证未完成');
        await modal.locator('.verification-complete-btn').click();

        await expect(page.locator('#syncResult')).toBeVisible({ timeout: 60_000 });
        await expect(page.locator('#syncResult')).toContainText('同步 5 个视频');
        await expect.poll(async () => (await readLatestHistory(page)).outcome, { timeout: 20_000 }).toBe('ok');
        const records = (await readViewedRecords(page)).filter(record => /^W-00[1-5]$/.test(String(record.id)));
        expect(records).toHaveLength(5);

        // 前两条只成功取过一次；第 3 条是挑战失败后重新取的；4、5 只取一次
        const requests: string[] = await page.evaluate(() => JSON.parse(sessionStorage.getItem('e2e-detail-requests') || '[]'));
        expect(requests.filter(id => id === 'w1')).toHaveLength(1);
        expect(requests.filter(id => id === 'w2')).toHaveLength(1);
        expect(requests.filter(id => id === 'w3')).toHaveLength(4);
        expect(requests.filter(id => id === 'w4')).toHaveLength(1);
        expect(requests.filter(id => id === 'w5')).toHaveLength(1);
        await page.screenshot({ path: info.outputPath('08-real-cf-resumed.png'), fullPage: true });
    } finally {
        await context.close();
    }
});


test('Cloudflare 真实验证完成后自动继续：直接使用验证页内容，不再二次请求', async ({}, info) => {
    test.setTimeout(240_000);
    const stub: SyncStubConfig = {
        email: REAL_EMAIL, wantCount: 5, watchedCount: 0, itemCount: 5,
        // 一直返回挑战页：如果验证完成后还去二次请求，会再次被拦住
        cfDetail: 'w3', cfCount: 99, verifyHtml: true,
    };
    const { context, page } = await bootStubbed(info.outputPath('profile-cf-verified'), stub);
    try {
        await page.locator('#sync-site-container .sync-row[data-row="番号库"] [data-sync-action="sync-content"]').click();
        await expect(page.locator('#syncProgress')).toBeVisible({ timeout: 20_000 });

        // 第一条挑战：真实确认弹窗 → 开始验证 → 验证中弹窗 → 验证完成
        const confirmModal = page.locator('.cloudflare-verification-modal');
        await expect(confirmModal).toBeVisible({ timeout: 20_000 });
        await expect(confirmModal).toContainText('需要人机验证');
        await confirmModal.locator('.verification-complete-btn').click();

        const promptModal = page.locator('.cloudflare-verification-modal .verification-prompt');
        await expect(promptModal).toBeVisible({ timeout: 10_000 });
        await expect(promptModal).toContainText('正在进行人机验证');
        await promptModal.locator('.verification-complete-btn').click();

        // 不取消、不再点任何东西：同步应自动继续并跑完
        await expect(page.locator('#syncResult')).toBeVisible({ timeout: 60_000 });
        await expect(page.locator('#syncResult')).toContainText('同步 5 个视频');
        await expect.poll(async () => (await readLatestHistory(page)).outcome, { timeout: 20_000 }).toBe('ok');
        const latest = await readLatestHistory(page);
        expect(latest).toMatchObject({ outcome: 'ok', syncedCount: 5 });
        expect(String(latest.label)).toContain('JavDB · 已观看+想看');

        const records = (await readViewedRecords(page)).filter(record => /^W-00[1-5]$/.test(String(record.id)));
        expect(records).toHaveLength(5);
        expect((await readProgressMap(page))[`${REAL_EMAIL}::all`]).toBeUndefined();

        // 验证页返回的 HTML 被直接使用：w3 的详情只发过挑战那一次请求，验证后没有再走网络
        const requests: string[] = await page.evaluate(() => JSON.parse(sessionStorage.getItem('e2e-detail-requests') || '[]'));
        expect(requests.filter(id => id === 'w1')).toHaveLength(1);
        expect(requests.filter(id => id === 'w2')).toHaveLength(1);
        expect(requests.filter(id => id === 'w3')).toHaveLength(1);
        expect(requests.filter(id => id === 'w4')).toHaveLength(1);
        expect(requests.filter(id => id === 'w5')).toHaveLength(1);
        await page.screenshot({ path: info.outputPath('09-real-cf-verified-done.png'), fullPage: true });
    } finally {
        await context.close();
    }
});
