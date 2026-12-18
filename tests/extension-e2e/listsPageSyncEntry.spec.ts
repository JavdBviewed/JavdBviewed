/**
 * @file listsPageSyncEntry.spec.ts
 * @description 真浏览器：收藏中心每一屏那枚「重新拉一遍」点下去确实派发到本屏那一份，且当场有动静
 * @module tests/extension-e2e
 *
 * 立约原因（12-08 第一件）：清单页五句空态把人指向数据同步页里三枚 12-01 起就不存在的按钮，
 * 顶部那枚「去同步」也只是个传送门。修法是把入口放回清单页每一屏。
 * 这一步为什么必须真浏览器：`sync-requested` 的监听器长在数据同步页的初始化里
 * （`initDataSyncSection()` ← `SyncTab.initSyncTab()` ← 只有激活过 #tab-sync 才会跑），
 * jsdom 里点按钮看得到事件、看不到"有没有人接"。12-08 实测过这一形状：
 * 停在 #tab-lists 派发 series 时页面**零反应**——没有进度节点、没有一句提示、没有一条记录。
 *
 * 本用例看四件事：
 * 1. 每一屏那一枚按钮真在（含顶部那枚），文案与同源表一致；
 * 2. 点下去派发的是本屏那一份类型，不是清一色 'all'；
 * 3. 派发后当场有动静：进度节点被点亮（或已存在的同步被明确回绝），绝不是一片安静；
 * 4. 五句空态不再指向不存在的按钮。
 *
 * 不截图、不读像素：断言只看文字、属性与拦到的事件。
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

function seeded(): Record<string, unknown> {
  const now = Date.now();
  return {
    settings: {
      cloudSync: { enabled: false },
      newWorks: { enabled: false },
      actorSync: { enabled: true, autoSync: false, syncInterval: 1440, requestInterval: 0, batchSize: 20, maxRetries: 1, urls: {} },
      emby: { enabled: false, mediaServers: [] },
      display: {},
      libraryMatchStatus: {},
    },
    // 一份本机清单都不放：让五屏都落到空态，顺带验空态文案
    lists: {},
    viewed: {},
  };
}

/** 记录每一次 `sync-requested` 的 detail（addInitScript 的运行时 JS，不能带 TS 语法）。 */
const PROBE = `window.__syncProbe = [];
document.addEventListener('sync-requested', function (event) {
  window.__syncProbe.push(event.detail);
});`;

const PANELS: Array<{ panel: string; subtab: string; syncType: string; label: string }> = [
  { panel: 'lists', subtab: 'lists', syncType: 'lists', label: '把这份清单重新拉一遍' },
  { panel: 'series', subtab: 'series', syncType: 'series', label: '把收藏的系列重新拉一遍' },
  { panel: 'labels', subtab: 'labels', syncType: 'labels', label: '把收藏的番号重新拉一遍' },
  { panel: 'makers', subtab: 'makers', syncType: 'makers', label: '把收藏的片商重新拉一遍' },
  { panel: 'directors', subtab: 'directors', syncType: 'directors', label: '把收藏的導演重新拉一遍' },
];

test('收藏中心每一屏的重新拉取入口：派发到本屏那一份，且点了有动静', async ({}, testInfo) => {
  test.setTimeout(240_000);
  const harness = resolveExtensionHarnessOptions(
    { ...process.env, JAVDB_EXTENSION_USE_CHROME_DATA: '0', JAVDB_EXTENSION_PROFILE: testInfo.outputPath('profile-lists-entry') } as never,
    process.cwd(),
  );
  let context: Awaited<ReturnType<typeof launchExtensionContext>> | undefined;
  const readings: Record<string, unknown> = {};
  try {
    context = await launchExtensionContext(harness, { headless: false, channel: 'chromium', extraArgs: ['--no-proxy-server'] });
    // 这一场只看点了什么、界面有没有反应；对外请求一律掐掉
    await context.route(/^https?:\/\//, route => route.abort());
    const extensionId = await readExtensionId(context);
    await suppressReleaseAnnouncementForTest(context);
    await seedExtensionStorage(context, seeded());

    const page = await context.newPage();
    await page.addInitScript(PROBE);
    // 关键前提：直接落在 #tab-lists，全程不先访问数据同步页——
    // 这才是"监听器还没绑上、进度节点还没挂"的真实起点。
    await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-lists'), { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#listsGoSyncBtn')).toBeVisible({ timeout: 40_000 });

    readings.startHash = await page.evaluate(() => location.hash);
    // 起点必须是"同步页还没挂上"，否则这条用例就白跑（也证明不了接接收端那段有用）
    readings.syncNodeBeforeMount = await page.evaluate(() => !!document.getElementById('syncProgress'));
    expect(readings.syncNodeBeforeMount, '数据同步页一开始就是挂着的，这条用例没测到点上').toBe(false);

    // —— 1. 顶部那枚：从传送门变成真按钮，派发 lists
    const topButton = page.locator('[data-lists-sync-panel="lists"]');
    await expect(topButton).toBeVisible();
    readings.topLabel = (await topButton.innerText()).trim();
    expect(readings.topLabel).toBe(PANELS[0].label);
    expect(readings.topLabel).not.toBe('去同步');

    await page.evaluate(() => { window.__syncProbe = []; });
    await page.evaluate(() => {
      (document.querySelector('[data-lists-sync-panel="lists"]') as HTMLElement).click();
    });
    await expect.poll(async () => {
      const probe = await page.evaluate(() => (window as unknown as { __syncProbe?: Array<{ type?: string }> }).__syncProbe ?? []);
      return probe.map(entry => entry.type);
    }, { timeout: 20_000 }).toEqual(['lists']);

    // —— 2. 点了必须有动静：派发后进度节点要么被挂上并点亮，要么同步真在跑
    await expect.poll(async () => {
      const state = await page.evaluate(() => ({
        hash: location.hash,
        hasProgress: !!document.getElementById('syncProgress'),
        progressShown: (document.getElementById('syncProgress') as HTMLElement | null)?.style?.display || '',
        busy: /正在进行中|已收到|准备同步|已开始|交给数据同步|没有登录|未登录/.test(document.body.innerText || ''),
      }));
      return state.hasProgress && (state.progressShown !== 'none' || state.busy || state.hash.includes('tab-sync'));
    }, { timeout: 20_000 }).toBe(true);

    readings.afterTopClick = await page.evaluate(() => ({
      hash: location.hash,
      hasProgress: !!document.getElementById('syncProgress'),
      hasCancelBtn: !!document.getElementById('cancelSyncBtn'),
    }));
    // 接收端接上了：进度节点与取消按钮都该存在（这是"点了没动静"那一条的反面证据）
    expect(readings.afterTopClick.hasProgress, '派发后数据同步页的进度节点仍不存在').toBe(true);
    expect(readings.afterTopClick.hasCancelBtn, '派发后取消按钮不存在，跑起来停不掉').toBe(true);
    expect(String(readings.afterTopClick.hash), '派发后没把人带到看得见进度的那一页').toContain('tab-tasks-sync');

    // —— 3. 四个收藏面板各自那一枚：派发各自那一份
    // 每点一枚都会真的把人带到 #tab-sync（这是本用例要的行为），
    // 所以这里用 DOM 直调点击、再切回来：避开 Playwright 动作可达性等待与被 toast 盖住的死等。
    for (const spec of PANELS.slice(1)) {
      await page.evaluate(() => { location.hash = '#tab-lists'; });
      await page.waitForTimeout(800);
      const shown = await page.evaluate((panel: string) => {
        const sub = document.querySelector(`.lists-subtab[data-subtab="${panel}"]`);
        if (sub) (sub as HTMLElement).click();
        const btn = document.querySelector(`[data-lists-sync-panel="${panel}"]`);
        if (!btn) return null;
        const cs = getComputedStyle(btn);
        const rect = (btn as HTMLElement).getBoundingClientRect();
        return {
          label: (btn.textContent || '').trim(),
          visible: cs.display !== 'none' && cs.visibility !== 'hidden' && rect.width > 0,
        };
      }, spec.subtab);
      expect(shown, `${spec.panel} 这一屏没画出按钮`).not.toBeNull();
      expect(shown!.visible, `${spec.panel} 的按钮在界面上看不见`).toBe(true);
      expect(shown!.label, `${spec.panel} 按钮文案与同源表不一致`).toBe(spec.label);

      await page.evaluate(() => { window.__syncProbe = []; });
      await page.evaluate((panel: string) => {
        (document.querySelector(`[data-lists-sync-panel="${panel}"]`) as HTMLElement).click();
      }, spec.panel);
      await expect.poll(async () => {
        const probe = await page.evaluate(() => (window as unknown as { __syncProbe?: Array<{ type?: string }> }).__syncProbe ?? []);
        return probe.map(entry => entry.type);
      }, { timeout: 20_000, intervals: [300, 700, 1500] }).toEqual([spec.syncType]);
      readings[`dispatch_${spec.panel}`] = spec.syncType;
    }
    const lastProbe = await page.evaluate(() => (window as unknown as { __syncProbe?: Array<{ type?: string }> }).__syncProbe ?? []);
    expect(lastProbe.map(entry => entry.type)).not.toContain('all');

    // —— 4. 空态文案不再指向不存在的按钮
    const emptyTexts = await page.evaluate(() => Array.from(
      document.querySelectorAll('.lists-empty, .lists-empty-tip'),
    ).map(el => (el.textContent || '').trim()).filter(Boolean));
    readings.emptyTexts = emptyTexts;
    for (const text of emptyTexts) {
      expect(text, '空态还在让人去数据同步页找那枚按钮').not.toMatch(/请先到[""]?数据同步/);
    }
  } finally {
    console.log('[listsPageSyncEntry] ' + JSON.stringify(readings));
    await context?.close();
  }
});
