/**
 * @file siteFavoritesCenter.spec.ts
 * @description 真浏览器：收藏中心「各站的拓展收藏」读得到、按组取消得掉，旧收藏地址落在这一类上
 * @module tests/extension-e2e
 *
 * 立约原因（12-07 补回缺口二）：站点详情页与列表卡片上的"收藏到拓展"一直在，
 * 汇总视图却随「来源资料」页整页删除一起没了——用户在 MissAV / JavBus 上收藏了片，
 * 之后在任何地方都看不到自己收藏了什么，也没法在那里取消。番号库那颗「我的收藏」
 * 读的是旧库 viewedRecords.isFavorite，盖不住这些新站来源的记录。
 *
 * 这一条走的是真界面：进收藏中心 → 点「各站收藏」→ 读到那一行 → 点「取消收藏」→
 * 同一部片的其它来源一起被取消（`group.token` 那条语义），界面回到空态。
 * 数据来源全部合成，站点身份用已注册的 javbus，不访问真站。
 */
import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import path from 'node:path';
import { rm, writeFile } from 'node:fs/promises';
import { launchExtensionContext, resolveExtensionHarnessOptions, readExtensionId, extensionPageUrl, suppressReleaseAnnouncementForTest } from '../../scripts/extensionHarness';
import { seedSourceLibrary as seed, queryExtensionFavorites } from './helpers/sourceLibrarySeed';
import { send } from './helpers/sourceSubscriptionFixture';
import { advanceSourceMovie } from '../../apps/extension/src/features/workMetadata/sourceMovieModel';
import { siteMovieKey, sourceWriteExpectation, type SiteMovieRef } from '../../apps/extension/src/shared/protocols/siteMovie';

const options = (profile: string) => resolveExtensionHarnessOptions(
  { ...process.env, JAVDB_EXTENSION_PROFILE: path.resolve(profile), JAVDB_EXTENSION_USE_CHROME_DATA: '0' },
  process.cwd(),
);
const ref = (externalId: string): SiteMovieRef => ({ siteId: 'javbus', kind: 'movie', externalId });
const refs = [ref('ABC-001'), ref('abc-001'), ref('XYZ-002')];

/** 三条来源：前两条番号写法不同但同码（会被认成同一部片），第三条独立且已收藏。 */
function fixture() {
  const sources = refs.map((item, index) => {
    const code = index < 2 ? 'ABC-001' : item.externalId;
    const input = {
      ref: item, sourceUrl: `https://www.javbus.com/${item.externalId}`, localeHint: 'und',
      fields: { code: { value: code, coverage: 'complete' as const }, title: { value: `Synthetic ${item.externalId}`, coverage: 'complete' as const } },
      identity: { scheme: 'av-catalog', code, facts: [{ name: 'javbus.uc', value: '0' }] },
    };
    const head = advanceSourceMovie(undefined, input, 1)!;
    return { head, observation: { key: [head.key, 1], headKey: head.key, revision: 1, observedAt: 1, input } };
  });
  return {
    format: 'javdb-source-library', version: 5, exportedAt: 1,
    sourceHeads: sources.map(x => x.head), sourceObservations: sources.map(x => x.observation),
    sourceSubscriptions: [], sourceWorks: [],
    movieStates: refs.map((item, index) => ({
      key: siteMovieKey(item), schemaVersion: 1, ref: item, status: index === 2 ? 'viewed' : 'untracked',
      ...(index === 2 ? { statusChoice: 'viewed', isFavorite: true, favoritedAt: 1 } : {}),
      updatedAt: index === 2 ? 1 : 0, bindingRevision: 0,
    })),
  };
}

async function hub(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`${extensionPageUrl(await readExtensionId(context), 'dashboard/dashboard.html')}#tab-records`);
  await expect(page.locator('.records-page')).toBeVisible({ timeout: 30_000 });
  return page;
}
async function openLists(context: BrowserContext, hash: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`${extensionPageUrl(await readExtensionId(context), 'dashboard/dashboard.html')}${hash}`);
  await expect(page.locator('.lists-page')).toBeVisible({ timeout: 30_000 });
  return page;
}
const block = (page: Page) => page.locator('[data-site-favorites]');

test('the collection center lists site favorites and cancels them across the whole source group', async ({}, info) => {
  test.setTimeout(240000);
  const profile = info.outputPath('profile');
  const context = await launchExtensionContext(options(profile), { headless: true });
  const readings: Record<string, unknown> = { synthetic: true };
  try {
    await context.route(/^https?:\/\//, route => route.abort());
    await suppressReleaseAnnouncementForTest(context);
    const panel = await hub(context);
    await seed(panel, fixture());
    // 先把第三条并到第一条上：此后这三条来源共用一份状态，收藏这一条等于收藏这一组。
    const current = (await send(panel, { type: 'SITE_MOVIE:GET', ref: refs[2] })).movie;
    const target = (await send(panel, { type: 'SITE_MOVIE:GET', ref: refs[0] })).movie;
    const bound = await send(panel, {
      type: 'SITE_MOVIE:BIND_SOURCE', ref: refs[2], targetRef: refs[0],
      expectedBindingRevision: current.bindingRevision, expectedTargetBindingRevision: target.bindingRevision, ...sourceWriteExpectation(current),
    });
    expect(bound.success, bound.error).toBe(true);
    expect(bound.movie.group.count).toBe(3);
    // 收藏走产品消息（带这一组的令牌）：写的是"这一组一起收藏"，不是只写眼前这一行。
    const afterBind = bound.movie;
    expect((await send(panel, {
      type: 'SITE_MOVIE:SET_FAVORITE', ref: refs[2], isFavorite: true,
      expectedBindingRevision: afterBind.bindingRevision, ...sourceWriteExpectation(afterBind),
    })).success).toBe(true);
    const listedBefore = await queryExtensionFavorites(panel);
    expect(listedBefore.items.length, `收藏后消息侧读到 ${listedBefore.items.length} 条，界面不可能读得出东西`).toBeGreaterThan(0);

    // 从旧地址进：地址应被改写成收藏中心那一类，并且真的把这块画出来。
    const page = await openLists(context, '#tab-sources/favorites');
    await expect.poll(() => new URL(page.url()).hash, { timeout: 15_000 }).toBe('#tab-info-lists/favorites');
    await expect(block(page)).toBeVisible({ timeout: 30_000 });
    await expect(block(page)).toContainText('XYZ-002');
    // 组语义要在界面上说人话：这一组有几个来源、取消会一起生效。
    await expect(block(page)).toContainText('3 个同作品来源 · 取消会应用到这组来源');
    const shown = await block(page).textContent();
    readings.listedGroupRow = shown?.includes('本页') === true;

    // 点界面那颗取消：取消的是这一组，不是只有眼前这一行。
    await block(page).getByRole('button', { name: '取消收藏 XYZ-002', exact: true }).click();
    await expect(block(page)).toContainText('还没有收藏影片', { timeout: 30_000 });
    const listed = await queryExtensionFavorites(panel);
    readings.itemsAfterCancel = listed.items.length;
    expect(listed.items).toHaveLength(0);
    for (const item of refs) {
      const view = await send(panel, { type: 'SITE_MOVIE:GET', ref: item });
      expect(view.movie.isFavorite, `${item.externalId} 的收藏没被一起取消`).toBe(false);
    }
    readings.groupWideCancel = true;

    // 再收藏一条，确认界面回到列表；并从「各站收藏」页签本身进一次（不靠地址）。
    const solo = (await send(panel, { type: 'SITE_MOVIE:GET', ref: refs[1] })).movie;
    expect((await send(panel, {
      type: 'SITE_MOVIE:SET_FAVORITE', ref: refs[1], isFavorite: true,
      expectedBindingRevision: solo.bindingRevision, ...sourceWriteExpectation(solo),
    })).success).toBe(true);
    const fresh = await openLists(context, '#tab-lists');
    await fresh.locator('button[data-subtab="favorites"]').click();
    await expect(block(fresh)).toBeVisible({ timeout: 30_000 });
    await expect(block(fresh)).toContainText('abc-001');
    await expect(block(fresh)).toContainText('JavBus · abc-001');
    readings.reachableFromSubTab = true;

    // 翻页与续读：只有 1 条时下一页该是禁用态，别给一个点了没反应的按钮。
    await expect(block(fresh).getByRole('button', { name: '下一页', exact: true })).toBeDisabled();
    await writeFile(info.outputPath('favorites-center.json'), JSON.stringify(readings, null, 2));
    await fresh.close();
  } finally {
    await context.close();
    await rm(profile, { recursive: true, force: true });
  }
});
