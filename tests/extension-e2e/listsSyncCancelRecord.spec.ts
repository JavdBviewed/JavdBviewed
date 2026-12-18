/**
 * @file listsSyncCancelRecord.spec.ts
 * @description 真浏览器：清单同步在变更确认框被点掉时，同步记录那一笔必须是"没跑成"，不能是"跑完了"
 * @module tests/extension-e2e
 *
 * 立约原因（12-08 第二件）：`listsSync.ts` 原先一律写死 `result = { success: true }`，
 * 而 `syncUserLists` 在用户在变更确认框点「取消」时是**返回** `success:false`（不抛异常），
 * 于是 `dataSync/index.ts` 那句 `run.finish(result.success ? 'ok' : 'failed')`
 * 把一次根本没发生的同步记成"跑完了"，结果条还配一句「清单同步完成：同步 0 个影片」。
 *
 * 为什么必须在真浏览器里看：确认框是页面内 modal、派发经 `sync-requested` → `handleSyncRequest`
 * → `SyncManagerFactory` → 内核，落账写进 `sync_history_v1`；这一段没有一环在 jsdom 里跑。
 *
 * 一场两拍，页面由用例代答，不碰真站：
 *  - 取消：确认框点「取消」→ 结果条与同步记录都不许出现"完成"，本机两份清单原样在；
 *  - 确认：确认框点「确认同步」→ 照旧跑完（既有语义没被这次修复碰坏）。
 *
 * 不截图、不读像素：断言只看结果条文字、同步记录与本机清单表。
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

/** 站点上读到的一份新清单 → 与本机两份都不同 → 确认框一定会弹（有新增也有待删）。 */
const SITE_ONE_LIST = `<html><head><title>JavDB 成人影片數據庫</title></head><body>
  <div class="section"><ul id="lists">
    <li class="list-item" id="list-L-site-1">
      <a href="/lists/L-site-1" title="站点新清单">站点新清单</a>
      <span class="meta">2 部影片，點擊了 0 次</span>
    </li>
  </ul></div></body></html>`;

/** 翻到底：正面写着没有清单（终止翻页，避免这一场真去翻 50 页） */
const SITE_EMPTY = `<html><head><title>JavDB 成人影片數據庫</title></head><body>
  <div class="section"><ul id="lists"></ul>
  <div class="section-container"><div class="message">還沒有創建清單</div></div></div></body></html>`;

const LOCAL_LISTS: Record<string, unknown> = {
  'L-local-1': { id: 'L-local-1', type: 'mine', name: 'E2E-本机清单甲', source: 'javdb', createdAt: 1_700_000_000_000, updatedAt: 1_700_000_000_000 },
  'L-local-2': { id: 'L-local-2', type: 'favorite', name: 'E2E-本机清单乙', source: 'javdb', createdAt: 1_700_000_000_000, updatedAt: 1_700_000_000_000 },
};

function seeded(): Record<string, unknown> {
  return {
    settings: {
      cloudSync: { enabled: false },
      newWorks: { enabled: false },
      emby: { enabled: false, mediaServers: [] },
      display: {},
      libraryMatchStatus: {},
      dataSync: { requestInterval: 0, urls: { wantWatch: 'https://javdb.test.invalid' } },
    },
    // 清单同步在门口就要求已登录，否则抛的是"未登录"那条路（不是本次要验的形状）
    user_profile: { username: 'e2e-cancel', email: 'e2e@cancel.invalid', isLoggedIn: true },
  };
}

test('清单同步被用户取消：结果条与同步记录都不许写成跑完了', async ({}, testInfo) => {
  test.setTimeout(300_000);
  const harness = resolveExtensionHarnessOptions(
    { ...process.env, JAVDB_EXTENSION_USE_CHROME_DATA: '0', JAVDB_EXTENSION_PROFILE: testInfo.outputPath('profile-cancel-record') } as never,
    process.cwd(),
  );
  let context: Awaited<ReturnType<typeof launchExtensionContext>> | undefined;
  const readings: Record<string, unknown> = {};

  const localLists = async (page: import('@playwright/test').Page): Promise<string[]> => page.evaluate(async () => {
    const resp = await chrome.runtime.sendMessage({ type: 'DB:LISTS_GET_ALL', payload: {} });
    const records = ((resp as any)?.records) || [];
    return records
      .filter((r: any) => !r.deletedAt && (r.type === 'mine' || r.type === 'favorite'))
      .map((r: any) => String(r.id))
      .sort();
  });

  /** 同步记录里最新那一笔清单同步（与界面同一份存储） */
  const lastListsRun = async (page: import('@playwright/test').Page) => page.evaluate(async () => {
    const stored = await chrome.storage.local.get('sync_history_v1');
    const rows = ((stored as any).sync_history_v1) || [];
    const mine = rows.filter((row: any) => typeof row.label === 'string' && row.label.includes('清单'));
    return mine.sort((a: any, b: any) => b.startedAt - a.startedAt)[0] || {};
  });

  const openConfirm = async (page: import('@playwright/test').Page): Promise<void> => {
    await page.evaluate(() => {
      document.dispatchEvent(new CustomEvent('sync-requested', { detail: { type: 'lists' } }));
    });
    await expect.poll(async () => {
      const seen = await page.evaluate(() => {
        const boxes = Array.from(document.querySelectorAll('.list-sync-confirm-modal'));
        const box = boxes[boxes.length - 1];
        return box ? (box.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 200) : '';
      });
      return seen;
    }, { timeout: 45_000, intervals: [500] }).not.toBe('');
  };

  const clickConfirmButton = async (page: import('@playwright/test').Page, want: '取消' | '确认同步'): Promise<void> => {
    const clicked = await page.evaluate((text: string) => {
      const modals = Array.from(document.querySelectorAll('.list-sync-confirm-modal'));
      const currentModal = modals[modals.length - 1];
      const scope = currentModal?.closest('.modal, [class*="modal"]') || document;
      const btn = Array.from(scope.querySelectorAll('button'))
        .filter(b => (b.textContent || '').trim() === text).pop();
      if (btn) (btn as HTMLElement).click();
      return !!btn;
    }, want);
    expect(clicked, `确认框里找不到「${want}」那枚按钮`).toBe(true);
  };

  /** 等这一趟把结果条写出来 */
  const waitResult = async (page: import('@playwright/test').Page): Promise<string> => {
    await expect.poll(async () => {
      const box = page.locator('#syncResult');
      if (!(await box.isVisible().catch(() => false))) return '';
      return (await box.innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
    }, { timeout: 60_000, intervals: [500] }).not.toBe('');
    return (await page.locator('#syncResult').innerText()).replace(/\s+/g, ' ').trim();
  };

  try {
    context = await launchExtensionContext(harness, { headless: false, channel: 'chromium', extraArgs: ['--no-proxy-server'] });
    await context.route(/^https?:\/\//, route => route.abort());
    await context.route(/javdb\.test\.invalid\/users\/(lists|favorite_lists)/, route => {
      const url = route.request().url();
      const page = Number(new URL(url).searchParams.get('page') || '1');
      const body = page === 1 && url.includes('/users/lists') ? SITE_ONE_LIST : SITE_EMPTY;
      return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body });
    });
    const extensionId = await readExtensionId(context);
    await suppressReleaseAnnouncementForTest(context);
    await seedExtensionStorage(context, seeded());

    const page = await context.newPage();
    await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-sync'), { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#sync-site-overview')).toBeVisible({ timeout: 40_000 });

    // 本机先存两份清单：清单表的真身在 IndexedDB，必须经 background 的消息写进去（storage 里那份不算）
    await page.evaluate(async (records) => {
      await chrome.runtime.sendMessage({ type: 'DB:LISTS_BULK_PUT', payload: { records } });
    }, Object.values(LOCAL_LISTS));
    readings.listsBefore = await localLists(page);
    expect(readings.listsBefore).toEqual(['L-local-1', 'L-local-2']);

    // —— 取消那一笔
    await openConfirm(page);
    readings.modalText = await page.evaluate(() =>
      (document.querySelector('.list-sync-confirm-modal')?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 160));
    await clickConfirmButton(page, '取消');
    readings.cancelResultText = await waitResult(page);
    readings.cancelRecord = await lastListsRun(page);

    expect(readings.cancelResultText, '取消之后结果条还写着"完成"').not.toMatch(/完成/);
    const rec = readings.cancelRecord as Record<string, unknown>;
    expect(rec.outcome, `取消的那一笔记成了 ${rec.outcome}`).not.toBe('ok');
    expect(String(rec.message), '同步记录里那句还写着"完成"').not.toMatch(/完成/);
    readings.listsAfterCancel = await localLists(page);
    expect(readings.listsAfterCancel, '用户点了取消，本机清单却被动过').toEqual(['L-local-1', 'L-local-2']);

    // —— 确认那一笔：既有语义不许被这次修复碰坏
    // 取消后弹窗 300ms 才从 DOM 移除；等它退净再开第二场，避免把上一场的节点当成新弹窗。
    await expect(page.locator('.list-sync-confirm-modal')).toHaveCount(0);
    await page.evaluate(() => {
      const box = document.getElementById('syncResult');
      if (box) box.style.display = 'none';
    });
    await openConfirm(page);
    await clickConfirmButton(page, '确认同步');
    readings.okResultText = await waitResult(page);
    readings.okRecord = await lastListsRun(page);
    const okRec = readings.okRecord as Record<string, unknown>;
    expect(okRec.outcome, '确认跑完的那一笔没记成 ok').toBe('ok');
    expect(String(okRec.message)).toMatch(/完成/);
  } finally {
    console.log('[listsSyncCancelRecord] ' + JSON.stringify(readings));
    await context?.close();
  }
});
