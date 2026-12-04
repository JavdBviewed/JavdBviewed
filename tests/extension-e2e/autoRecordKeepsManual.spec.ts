/**
 * @file autoRecordKeepsManual.spec.ts
 * @description 手动标已看后，打开同作品组另一来源详情页不得把该成员刷回已浏览（录入子开关保持默认开）
 * @module tests/extension-e2e
 */
import { test, expect, type Page, type BrowserContext } from '@playwright/test';
import { rm, writeFile } from 'node:fs/promises';
import { launchExtensionContext, suppressReleaseAnnouncementForTest, readExtensionId, extensionPageUrl, seedExtensionStorage } from '../../scripts/extensionHarness';
import { options, send } from './helpers/sourceSubscriptionFixture';
import { siteMovieKey, type SiteMovieRecord } from '../../apps/extension/src/shared/protocols/siteMovie';

const ref = (externalId: string) => ({ siteId: 'javbus', kind: 'movie' as const, externalId });
const refs = [ref('ABC-001'), ref('abc-001')];

// 两条来源同一作品依据（番号同为 ABC-001、gid/uc 相同），详情页打开后落进同一个自动作品组。
function detailHtml(id: string): string {
  return `<!doctype html><html><body><div class="container"><h3>ABC-001 Synthetic ${id}</h3><div class="movie"><a class="bigImage"><img src="/cover.jpg"></a><div class="info"><p><span class="header">ID:</span> ABC-001</p></div></div></div><script id="movie-data">var gid = 123; var uc = 0; var img = 'https://www.javbus.com/cover.jpg';</script></body></html>`;
}

async function rows(page: Page): Promise<Map<string, SiteMovieRecord>> {
  const result = await send(page, { type: 'SOURCE_BACKUP:EXPORT' });
  expect(result.success, result.error).toBe(true);
  const list = JSON.parse(result.text as string).movieStates as SiteMovieRecord[];
  return new Map(list.map(row => [row.key, row]));
}

async function openSource(context: BrowserContext, externalId: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`https://www.javbus.com/${externalId}`);
  await expect(page.locator('[data-site-movie-status]')).toBeVisible();
  return page;
}

async function pressed(page: Page, statusValue: string): Promise<boolean> {
  return page.locator(`[data-site-movie-status] [data-status="${statusValue}"]`)
    .evaluate((el: HTMLButtonElement) => el.getAttribute('aria-pressed') === 'true');
}

test('auto-record on a sibling source keeps a manually marked member untouched', async ({}, info) => {
  const profile = info.outputPath('profile');
  const context = await launchExtensionContext(options(profile), { headless: true });
  try {
    await suppressReleaseAnnouncementForTest(context);
    // 只预置「来源资料面板」这一项：2026-11-22 起它默认关，而关掉就没人采集 sourceHeads、自动作品组根本不成形（实测 sourceHeads 为空数组、两条成员各自独立，缺陷无从发生）。
    // 「进入详情页即录入已浏览」子开关一律不预置，保持默认开——那正是本用例要验的路径。
    await seedExtensionStorage(context, { settings: { userExperience: { enableSourceInfoPanel: true } } });
    const dashboard = await context.newPage();
    await dashboard.goto(extensionPageUrl(await readExtensionId(context), 'dashboard/dashboard.html') + '#tab-sources');
    await expect(dashboard.locator('[data-source-library-page]')).toBeVisible();
    await context.route('https://www.javbus.com/**', route => {
      const id = new URL(route.request().url()).pathname.slice(1);
      if (!['ABC-001', 'abc-001'].includes(id)) {
        return route.abort();
      }
      return route.fulfill({ contentType: 'text/html', body: detailHtml(id) });
    });
    // 第一条来源进入详情页按自身规则录入，然后用户明确点「已看」；此后该成员状态行 updatedAt>0。
    const first = await openSource(context, 'ABC-001');
    await first.locator('[data-site-movie-status] [data-status="viewed"]').click();
    await expect(first.locator('[data-site-movie-status] [data-status="viewed"]')).toHaveAttribute('aria-pressed', 'true');
    const marked = await rows(dashboard);
    const manualRow = marked.get(siteMovieKey(refs[0]));
    if (!manualRow) {
      throw new Error('手动标记后第一条来源的状态行缺失');
    }
    expect(manualRow.status).toBe('viewed');
    // 第二条来源：默认配置下「进入详情页即录入已浏览」开着，打开它的详情页不得改写第一条已写过的成员。
    const second = await openSource(context, 'abc-001');
    await expect(second.locator('[data-site-movie-status]')).toContainText('已识别 2 个同作品来源');
    // 等第二条来源这次自动录入落库（它自己那行的状态出现即视为落地），再判整组结果。
    await expect.poll(async () => (await rows(dashboard)).get(siteMovieKey(refs[1]))?.status, { timeout: 20000 }).toBe('browsed');
    const after = await rows(dashboard);
    const stillManual = after.get(siteMovieKey(refs[0]));
    const sibling = after.get(siteMovieKey(refs[1]));
    if (!stillManual || !sibling) {
      throw new Error('第二条来源打开后整组状态行缺失');
    }
    // 整组不被刷回已浏览：第一条成员原样保留（同一时间戳、同一选择、同一状态版本）。
    expect(stillManual.status).toBe('viewed');
    expect(stillManual.statusChoice).toBe('viewed');
    expect(stillManual.updatedAt).toBe(manualRow.updatedAt);
    expect(stillManual.stateRevision).toBe(manualRow.stateRevision);
    // 第二条来源按自身规则录入已浏览。
    expect(sibling.status).toBe('browsed');
    expect(sibling.statusChoice).toBe('browsed');
    // 两个成员各有各的选择后，页面按既有契约报分歧，而不是把用户手点的已看显示成已浏览。
    await expect(first.locator('[data-site-movie-status]')).toContainText('观看状态存在不同选择');
    expect(await pressed(first, 'browsed')).toBe(false);
    await expect(second.locator('[data-site-movie-status]')).toContainText('观看状态存在不同选择');
    expect(await pressed(second, 'browsed')).toBe(false);
    console.log(`READING manual=${stillManual.status}/${stillManual.statusChoice}@${stillManual.updatedAt} rev=${stillManual.stateRevision} sibling=${sibling.status}/${sibling.statusChoice}@${sibling.updatedAt} untouched=${stillManual.updatedAt === manualRow.updatedAt}`);
    await writeFile(info.outputPath('result.json'), JSON.stringify({
      syntheticPage: true,
      realMV3: true,
      realIDB: true,
      defaultAutoRecordOn: true,
      manualMemberStatus: stillManual.status,
      manualMemberUpdatedAt: stillManual.updatedAt,
      manualMemberUntouched: stillManual.updatedAt === manualRow.updatedAt,
      siblingStatus: sibling.status,
    }, null, 2));
  } finally {
    await context.close();
    await rm(profile, { recursive: true, force: true });
  }
});
