/**
 * @file collectionMirrorEmptyGuard.spec.ts
 * @description 真浏览器：收藏整替读到 0 条时的空结果保护——没证据不许删本机存量，页面正面写着空态才许清掉
 * @module tests/extension-e2e
 *
 * 为什么要在真浏览器里看这一段（12-08）：
 * jsdom 那两头（`tests/extension/dataSyncCollectionEmptyGuard.test.ts` 与其源码锁）证明的是
 * "保护在不在、删不删"。但这条链上还有三件不在 jsdom 里成立的事：
 *  1. `DB:LISTS_GET_ALL` / `DB:LISTS_DELETE` 是真经 background 的 IndexedDB 消息走的（本机存量到底动没动）；
 *  2. 那句原因要经 `同步管理器 → 结果条 → 同步记录` 一路原样到达，中间任何一层把它播成"同步完成"都是说谎；
 *  3. 同步记录里那一笔的成与败（`没跑成` / `跑完了`）由 `result.success` 决定，这段在 `dataSync/index.ts`。
 * 事故形状本身就是"跑完了：共 0 个"而本机那一型收藏已经空了，所以成/败与文案必须在真页面里对一次。
 *
 * 两场各拍一次片商收藏同步（页面由用例代答，不碰真站）：
 *  - 无证据：首页是一个没有片商容器的页面（改版 / 被挡 / 被踢回登录页都长这样）→
 *    本机原有的片商必须还在，结果条与同步记录必须说"没跑成 + 本机已有的收藏没有动"；
 *  - 有证据：首页是 10-06 真机锁定的空态形状（容器在、里面只一枚写着「暫無內容」的盒）→
 *    照旧整替：本机原有片商被清掉，记录是"跑完了 · 片商同步完成：共 0 个"。
 *
 * 不截图、不读像素：断言只看本机收藏表、结果条文字与同步记录。
 */
import { expect, test } from '@playwright/test';
import { extensionPageUrl, launchExtensionContext, readExtensionId, resolveExtensionHarnessOptions, seedExtensionStorage, suppressReleaseAnnouncementForTest } from '../../scripts/extensionHarness';

/** 顶部导航骨架：真机上恒有，且带 /makers/ 的 ID 段（旧整页回退会被它骗成"有条目"） */
const NAV = `<nav class="navbar"><a href="/makers/uncensored">無碼</a><a href="/makers/N73g?f=download">麻豆傳媒映畫</a></nav>`;

/** 无证据：页面正常 200，但没有任何片商容器（改版 / 被挡 / 被踢回登录页的共同形状） */
const NO_EVIDENCE_PAGE = `<html><head><title>JavDB 成人影片數據庫</title></head><body>${NAV}
  <main class="column"><h2>請先登入</h2><a href="/users/sign_in">登入</a></main></body></html>`;

/** 有证据：10-06 真机锁定的空态——容器在、里面只一枚写着「暫無內容」的盒，没有实体链接 */
const EMPTY_STATE_PAGE = `<html><head><title>JavDB 成人影片數據庫</title></head><body>${NAV}
  <div class="columns user-container"><div class="column is-10">
    <div class="section-container" id="makers"><div class="box"><a href="/login">暫無內容</a></div></div>
  </div></div></body></html>`;

/** 本机原有的那一枚片商收藏（写进真 IndexedDB 的 lists 表） */
const LOCAL_MAKER = {
  id: 'maker:E2EKEEP',
  externalId: 'E2EKEEP',
  type: 'maker',
  name: 'E2E-本机原有片商',
  source: 'javdb',
  url: 'https://javdb.test.invalid/makers/E2EKEEP',
  moviesCount: 3,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
};

function seeded(): Record<string, unknown> {
  return {
    settings: {
      cloudSync: { enabled: false },
      newWorks: { enabled: false },
      emby: { enabled: false, mediaServers: [] },
      display: {},
      libraryMatchStatus: {},
      // 片商收藏页的取数域由 wantWatch 推出来，这里指到一个由用例代答的假域
      dataSync: { requestInterval: 0, urls: { wantWatch: 'https://javdb.test.invalid' } },
    },
    // 同步链要求"已登录"，否则 makersSync 在门口就 throw 了（那条路径不是本次要验的形状）
    user_profile: { username: 'e2e-guard', email: 'e2e@test.invalid', isLoggedIn: true },
  };
}

test('片商收藏整替 · 无证据的 0 条不许清空本机，有正面空态才照旧清掉', async ({}, testInfo) => {
  test.setTimeout(300_000);
  const harness = resolveExtensionHarnessOptions(
    { ...process.env, JAVDB_EXTENSION_USE_CHROME_DATA: '0', JAVDB_EXTENSION_PROFILE: testInfo.outputPath('profile-mirror-guard') } as never,
    process.cwd(),
  );
  let context: Awaited<ReturnType<typeof launchExtensionContext>> | undefined;
  const readings: Record<string, unknown> = {};
  /** 这一场由用例代答片商收藏页；每跑一次同步前换成要给它的那一页 */
  let makersPage = NO_EVIDENCE_PAGE;

  /**
   * 读本机还"看得见"的片商收藏（真 IndexedDB，经 background 的消息）。
   *
   * 删这一型收藏走的是软删（`indexedDb.ts:635-638` 原样返回全表，墓碑带 `deletedAt`，
   * 云端要靠它知道"删过了"），所以这里按 deletedAt 过滤：用户看没看到，以有没有墓碑为准。
   */
  const localMakers = async (page: import('@playwright/test').Page): Promise<string[]> => page.evaluate(async () => {
    const resp = await chrome.runtime.sendMessage({ type: 'DB:LISTS_GET_ALL', payload: {} });
    const records = (resp && (resp as any).records) || [];
    return records
      .filter((r: any) => r.type === 'maker' && !r.deletedAt)
      .map((r: any) => String(r.id))
      .sort();
  });

  /** 读同步记录里最新那一笔（与界面同一份存储，不是另编的数） */
  const lastRun = async (page: import('@playwright/test').Page): Promise<{ label?: string; outcome?: string; message?: string }> => page.evaluate(async () => {
    const stored = await chrome.storage.local.get('sync_history_v1');
    const rows = (stored as any).sync_history_v1 || [];
    const mine = rows.filter((row: any) => typeof row.label === 'string' && row.label.includes('片商'));
    return mine.sort((a: any, b: any) => b.startedAt - a.startedAt)[0] || {};
  });

  /** 派发一次片商收藏同步，并等结果条给出这一趟的那句话 */
  const runMakersSync = async (page: import('@playwright/test').Page): Promise<string> => {
    await page.evaluate(() => {
      document.dispatchEvent(new CustomEvent('sync-requested', { detail: { type: 'makers' } }));
    });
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
    await context.route(/javdb\.test\.invalid\/users\/collection_makers/, route => route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: makersPage,
    }));
    const extensionId = await readExtensionId(context);
    await suppressReleaseAnnouncementForTest(context);
    await seedExtensionStorage(context, seeded());

    const page = await context.newPage();
    await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-sync'), { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#sync-site-overview')).toBeVisible({ timeout: 60_000 });

    // 本机先存一枚片商收藏：这两场要争的就是它到底会不会被抹掉
    await page.evaluate(async (record) => {
      await chrome.runtime.sendMessage({ type: 'DB:LISTS_BULK_PUT', payload: { records: [record] } });
    }, LOCAL_MAKER);
    readings.seeded = await localMakers(page);
    expect(readings.seeded).toEqual(['maker:E2EKEEP']);

    // —— 1. 无证据的 0 条：本机一条不许动，这一趟记"没跑成"并带上原因
    makersPage = NO_EVIDENCE_PAGE;
    const bannerNoEvidence = await runMakersSync(page);
    readings.banner_no_evidence = bannerNoEvidence;
    readings.makers_after_no_evidence = await localMakers(page);
    readings.run_no_evidence = await lastRun(page);
    expect(readings.makers_after_no_evidence, '读到 0 条又把本机片商收藏抹掉了').toEqual(['maker:E2EKEEP']);
    expect(bannerNoEvidence).toContain('一个片商收藏都没读到，又不能确定账号里真的没有，本机已有的收藏没有动');
    expect(bannerNoEvidence).not.toContain('同步完成');
    expect(String(readings.run_no_evidence?.outcome ?? ''), '同步记录没把这一笔算成没跑成').toBe('failed');
    expect(String(readings.run_no_evidence?.message ?? '')).toContain('本机已有的收藏没有动');

    // —— 2. 页面正面写着空态的 0 条：整替语义不动，照旧清掉，记录是跑完了
    makersPage = EMPTY_STATE_PAGE;
    const bannerConfirmedEmpty = await runMakersSync(page);
    readings.banner_confirmed_empty = bannerConfirmedEmpty;
    readings.makers_after_confirmed_empty = await localMakers(page);
    readings.run_confirmed_empty = await lastRun(page);
    expect(bannerConfirmedEmpty).toContain('片商同步完成：共 0 个');
    expect(readings.makers_after_confirmed_empty, '页面正面写着空态时该清掉本机存量（整替语义不许被改成只增不删）').toEqual([]);
    expect(String(readings.run_confirmed_empty?.outcome ?? '')).toBe('ok');

    console.log('READINGS ' + JSON.stringify(readings));
    await testInfo.attach('collection-mirror-empty-guard.json', { body: JSON.stringify(readings, null, 2), contentType: 'application/json' });
    await page.close();
  } finally {
    await context?.close();
  }
});
