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
 * 1. 每一行的按钮/说明形状：只有演员库有按钮，其余三行是那句人话，一个灰按钮都没有；
 * 2. 点演员库：`sync-requested` 收到的 detail.type 必须是 `'actors'`（不是 `'all'`）——
 *    这是行名与行为一致最硬的一条证据；页面没有对外请求，整场掐掉网络；
 * 3. 顶部那枚与站点卡上那枚做的是两件事：前者记 `kind:'cloud'`，后者派发账号拉取，
 *    两个按钮的名字互相能区分（不再都叫「立即同步」）；
 * 4. 单站视图里那一枚站点级按钮点下去派发 `'all'`，与行级的 `'actors'` 不同。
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
      // 演员同步这条链要能真跑起来，设置里的开关必须是开的（内核读同一份设置）
      actorSync: { enabled: true, requestInterval: 0, maxRetries: 1, urls: { collectionActors: 'https://javdb.test.invalid/users/collection_actors' } },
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

test('数据同步页逐行点一次：演员库派发 actors，其余三行没有按钮，顶部与站点那两枚做的是两件事', async ({}, testInfo) => {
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

    // —— 1. 顶部那枚与卡片上那枚：两个名字，两件不同的事
    const cloudButton = page.locator('#sync-site-overview [data-sync-action="sync-all"]');
    await expect(cloudButton).toBeVisible({ timeout: 40_000 });
    const cloudLabel = (await cloudButton.innerText()).trim();
    const fetchAllLabel = (await page.locator('#sync-site-overview [data-sync-action="fetch-all"]').innerText()).trim();
    readings.overviewLabels = [cloudLabel, fetchAllLabel];
    expect(cloudLabel).toContain('云端');
    expect(cloudLabel).not.toContain('立即同步');

    const javdbCard = page.locator('[data-site-card="javdb"]');
    await expect(javdbCard).toBeVisible();
    const cardButton = javdbCard.locator('[data-sync-action="sync-site"]');
    const cardLabel = (await cardButton.innerText()).trim();
    readings.cardLabel = cardLabel;
    // 12-09（35192a05a）起 JavDB 卡按钮改成写清"这一趟带回什么"：「同步已观看与想看」。
    // 断言钉语义（已观看 + 想看两样都点到），不再钉某句旧文案的前缀，免得文案一改测试就红。
    expect(cardLabel).toContain('已观看');
    expect(cardLabel).toContain('想看');
    expect(cardLabel).not.toBe(cloudLabel);
    expect(cardLabel.includes('立即同步')).toBe(false);
    // 两个名字互不为子串：摆在一起时不会读成"同一件事的全部版与单站版"
    expect(cloudLabel.includes(cardLabel)).toBe(false);
    expect(cardLabel.includes(cloudLabel)).toBe(false);

    // —— 2. 点整张卡，在卡片行下方展开那一站的容器，逐行看形状
    // 12-13：整张卡就是入口（卡上的「进入该站点」按钮已删），点开的容器在卡片行下方 16px
    await javdbCard.locator('.sync-card-hint').click();
    await expect(page.locator('#sync-site-container')).toHaveClass(/is-open/);
    await expect(page.locator('#sync-site-container')).toHaveAttribute('data-open-site', 'javdb');

    const rowNames = await page.locator('#sync-site-container .sync-row').evaluateAll(
      rows => rows.map(row => row.getAttribute('data-row') ?? ''),
    );
    readings.rows = rowNames;
    expect(rowNames).toEqual(['演员库', '番号库', '新作品队列', '增强信息']);

    const actorRow = page.locator('#sync-site-container .sync-row[data-row="演员库"]');
    await expect(actorRow.locator('[data-sync-action="sync-content"]')).toBeVisible();
    for (const name of ['番号库', '新作品队列', '增强信息']) {
      const row = page.locator(`#sync-site-container .sync-row[data-row="${name}"]`);
      expect(await row.locator('button').count(), `${name} 这一行不该有按钮（含灰按钮）`).toBe(0);
      const note = (await row.locator('.sync-row-handled').innerText()).trim();
      expect(note, `${name} 行尾少了那句"在哪儿做"`).not.toBe('');
      readings[`note_${name}`] = note;
    }
    // 容器动作条里那一枚站点级按钮在，行里那句「上面那一次」才指得到东西
    const detailButton = page.locator('#sync-site-container .sync-site-container-actions [data-sync-action="sync-site"]');
    await expect(detailButton).toBeVisible();
    expect((await detailButton.innerText()).trim()).toBe(cardLabel);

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

    // —— 4. 单站视图那枚站点级按钮：派发的是账号拉取（all），与行级不同
    await page.evaluate(() => { (window as unknown as { __syncProbe: unknown[] }).__syncProbe = []; });
    await detailButton.click();
    await expect.poll(async () => {
      const probe = await page.evaluate(() => (window as unknown as { __syncProbe?: unknown[] }).__syncProbe ?? []);
      return probe.length;
    }, { timeout: 20_000 }).toBeGreaterThan(0);
    const siteDispatched = await page.evaluate(() => (window as unknown as { __syncProbe: Array<{ type?: string }> }).__syncProbe);
    readings.siteDispatch = siteDispatched;
    expect(siteDispatched.map(entry => entry.type)).toEqual(['all']);

    // —— 5. 那一趟真跑到了执行者：收起容器，同步记录里落下的是演员那一笔（不是「同步全部」）。
    //     这一页本来就不再整页切换，按 Esc 收起容器即可——它监听同步结束事件重画，
    //     不用刷新，刷新反而把探针与在飞的流程一起清掉。
    await page.keyboard.press('Escape');
    await expect(page.locator('#sync-site-container')).not.toHaveClass(/is-open/);
    await expect.poll(async () => page.locator('#sync-site-overview .sync-history-row').count(), { timeout: 40_000 })
      .toBeGreaterThan(0);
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
