/**
 * @file siteSyncRowHonesty.spec.ts
 * @description 真浏览器：数据同步页单站视图逐行点一次，记录"跑了什么、结果条与同步记录写了什么"，证明行名与行为一致
 * @module tests/extension-e2e
 *
 * 立约原因（12-08）：单站视图每一行都画一枚「同步」，而派发一律走站点级——
 * 点「演员库」实际拉的是已观看 + 想看，一个字都不碰演员库。jsdom 用例能钉住渲染，
 * 但"这一行点下去真跑了那条流程"要在真浏览器里看：派发经 `sync-requested`
 * → `dataSync/index.ts` 的 `handleSyncRequest` → `SyncManagerFactory.executeSync`，
 * 中间还有登录态拦截与同步记录写入，这一段不在 jsdom 里跑。
 *
 * 本用例做四件事，逐条对应"名字与行为一致"：
 * 1. 每一行的按钮/说明形状：JavDB 演员库与番号库有行级「同步」，新作品队列与增强信息只有那句人话，
 *    一个灰按钮都没有；站点级主按钮已移除，获取登录态在站点头部；
 * 2. 点演员库：`sync-requested` 收到的 detail.type 必须是 `'actors'`（不是 `'all'`）——
 *    这是行名与行为一致最硬的一条证据；点番号库：派发 `'all'`；页面没有对外请求，整场掐掉网络；
 * 3. 顶部不再有云端批量核对/逐站取登录态按钮，只有「同步设置」入口；
 * 4. 两趟真跑到了执行者：同步记录里落下演员与「已观看 + 想看」两笔。
 *
 * 不截图、不读像素：断言只看文字、属性与拦到的事件。
 */
import { expect, test } from '@playwright/test';
import { extensionPageUrl, launchExtensionContext, readExtensionId, resolveExtensionHarnessOptions, seedExtensionStorage, suppressReleaseAnnouncementForTest } from '../../scripts/extensionHarness';

/** 现场只需要一份能让这一页画出四行的本机数据：一站三类内容 + 演员若干。 */
function seeded(): Record<string, unknown> {
  const now = Date.now();
  return {
    settings: {
      cloudSync: { enabled: false },
      newWorks: { enabled: false },
      // 旧的演员同步预开关已退役：即使存储里还是 false，行级「同步」也应能直接跑演员流程
      actorSync: { enabled: false, requestInterval: 3, maxRetries: 1, urls: { collectionActors: 'https://javdb.test.invalid/users/collection_actors' } },
      emby: { enabled: false, mediaServers: [] },
      display: {},
      libraryMatchStatus: {},
    },
    viewed: {
      'e2e-row-1': { id: 'e2e-row-1', videoCode: 'ABC-123', title: 'E2E-假标题-never-echo', status: 'viewed', createdAt: now, updatedAt: now },
    },
  };
}

/** 在页面里装一个探针，把每一次 `sync-requested` 的 detail 收集起来（不改产品代码）。 */
// 注意：这段是 addInitScript 的**运行时 JS**，不能带任何 TypeScript 语法
// （写成 `(event as CustomEvent)` 会让整段脚本抛错，探针就永远是空数组）。
const PROBE = `window.__syncProbe = [];
document.addEventListener('sync-requested', function (event) {
  window.__syncProbe.push(event.detail);
});`;

test('数据同步页逐行点一次：演员库派发 actors，番号库派发 all，行级按钮与同步记录能对上', async ({}, testInfo) => {
  test.setTimeout(240_000);
  const harness = resolveExtensionHarnessOptions(
    { ...process.env, JAVDB_EXTENSION_USE_CHROME_DATA: '0', JAVDB_EXTENSION_PROFILE: testInfo.outputPath('profile-sync-rows') } as never,
    process.cwd(),
  );
  let context: Awaited<ReturnType<typeof launchExtensionContext>> | undefined;
  const readings: Record<string, unknown> = {};
  try {
    context = await launchExtensionContext(harness, { headless: false, channel: 'chromium', extraArgs: ['--no-proxy-server'] });
    // 这一场只看在页面里点了什么，任何对外请求一律掐掉
    await context.route(/^https?:\/\//, route => route.abort());
    const extensionId = await readExtensionId(context);
    await suppressReleaseAnnouncementForTest(context);
    await seedExtensionStorage(context, seeded());

    const page = await context.newPage();
    await page.addInitScript(PROBE);
    await page.goto(extensionPageUrl(extensionId, 'dashboard/dashboard.html#tab-sync'), { waitUntil: 'domcontentloaded' });

    // —— 1. 页面不再提供云端核对/逐站取登录态的批量动作，页头只留「同步设置」入口
    await expect(page.locator('#sync-site-overview [data-sync-action="sync-all"]')).toHaveCount(0);
    await expect(page.locator('#sync-site-overview [data-sync-action="fetch-all"]')).toHaveCount(0);
    await expect(page.locator('#sync-site-overview [data-sync-action="open-sync-settings"]')).toBeVisible();
    expect(await page.locator('#sync-site-overview').innerText()).not.toContain('把全部数据与云端核对一遍');
    expect(await page.locator('#sync-site-overview').innerText()).not.toContain('逐站取登录态');

    const javdbCard = page.locator('[data-site-card="javdb"]');
    await expect(javdbCard).toBeVisible();
    // 站点级主按钮已移除；获取登录态主按钮在站点头部
    await expect(page.locator('#sync-site-container [data-sync-action="sync-site"]')).toHaveCount(0);
    const fetchButton = page.locator('#sync-site-container .sync-site-head [data-sync-action="fetch-session"]');
    await expect(fetchButton).toBeVisible();
    await expect(fetchButton).toHaveText('获取登录态');
    await expect(fetchButton).toHaveClass(/sync-btn-primary/);
    await expect(page.locator('#sync-site-container .sync-site-container-actions button')).toHaveCount(0);

    // —— 2. 默认选中第一站 JavDB，右侧同步区逐行看形状
    await expect(page.locator('#sync-site-container')).toHaveAttribute('data-open-site', 'javdb');

    const rowNames = await page.locator('#sync-site-container .sync-row').evaluateAll(
      rows => rows.map(row => row.getAttribute('data-row') ?? ''),
    );
    readings.rows = rowNames;
    expect(rowNames).toEqual(['演员库', '番号库', '新作品队列', '增强信息']);

    const actorRow = page.locator('#sync-site-container .sync-row[data-row="演员库"]');
    const recordRow = page.locator('#sync-site-container .sync-row[data-row="番号库"]');
    await expect(actorRow.locator('[data-sync-action="sync-content"]')).toHaveText('同步');
    await expect(recordRow.locator('[data-sync-action="sync-content"]')).toHaveText('同步');
    for (const name of ['新作品队列', '增强信息']) {
      const row = page.locator(`#sync-site-container .sync-row[data-row="${name}"]`);
      expect(await row.locator('button').count(), `${name} 这一行不该有按钮（含灰按钮）`).toBe(0);
      const note = (await row.locator('.sync-row-handled').innerText()).trim();
      expect(note, `${name} 行尾少了那句"在哪儿做"`).not.toBe('');
      readings[`note_${name}`] = note;
    }

    // —— 3. 点演员库：派发的必须是 actors，不是 all
    await page.evaluate(() => { (window as unknown as { __syncProbe: unknown[] }).__syncProbe = []; });
    await actorRow.locator('[data-sync-action="sync-content"]').click();
    await expect.poll(async () => {
      const probe = await page.evaluate(() => (window as unknown as { __syncProbe?: Array<{ type?: string }> }).__syncProbe ?? []);
      return probe.length;
    }, { timeout: 20_000 }).toBeGreaterThan(0);
    const dispatched = await page.evaluate(() => (window as unknown as { __syncProbe: Array<{ type?: string }> }).__syncProbe);
    readings.actorDispatch = dispatched;
    expect(dispatched.map(entry => entry.type), '点「演员库」派发到的不是演员那条流程').toEqual(['actors']);

    // —— 4. 点番号库：派发的是账号拉取（all），与行级演员不同
    await page.evaluate(() => { (window as unknown as { __syncProbe: unknown[] }).__syncProbe = []; });
    await recordRow.locator('[data-sync-action="sync-content"]').click();
    await expect.poll(async () => {
      const probe = await page.evaluate(() => (window as unknown as { __syncProbe?: unknown[] }).__syncProbe ?? []);
      return probe.length;
    }, { timeout: 20_000 }).toBeGreaterThan(0);
    const recordDispatched = await page.evaluate(() => (window as unknown as { __syncProbe: Array<{ type?: string }> }).__syncProbe);
    readings.recordDispatch = recordDispatched;
    expect(recordDispatched.map(entry => entry.type)).toEqual(['all']);

    // —— 5. 两趟真跑到了执行者：同步记录里落下演员与已观看+想看两笔（不是光秃秃的「全部」）。
    //     这一页监听同步结束事件重画，不用刷新；刷新反而把探针与在飞的流程一起清掉。
    await expect.poll(async () => {
      const labels = await page.locator('#sync-site-overview .sync-history-label').evaluateAll(
        nodes => nodes.map(node => (node.textContent ?? '').trim()),
      );
      return labels.some(label => label.includes('演员'))
        && labels.some(label => label.includes('已观看') && label.includes('想看'));
    }, { timeout: 40_000 }).toBe(true);
    const historyLabels = await page.locator('#sync-site-overview .sync-history-label').evaluateAll(
      nodes => nodes.map(node => (node.textContent ?? '').trim()),
    );
    const historyText = await page.locator('#sync-site-overview .sync-history-row').first().innerText();
    readings.historyLabels = historyLabels;
    readings.historyFirstRow = historyText.replace(/\s+/g, ' ').trim();
    expect(historyLabels.some(label => label.includes('演员')), `同步记录里没有演员那一笔：${historyLabels.join(' | ')}`).toBe(true);
    expect(historyLabels, '同步记录里出现光秃秃的「全部」就分不清哪条是拉账号').not.toContain('全部');
    expect(historyLabels.some(label => label.includes('已观看') && label.includes('想看')))
      .toBe(true);

    console.log('READINGS ' + JSON.stringify(readings));
    await testInfo.attach('sync-row-readings.json', { body: JSON.stringify(readings, null, 2), contentType: 'application/json' });
    await page.close();
  } finally {
    await context?.close();
  }
});
