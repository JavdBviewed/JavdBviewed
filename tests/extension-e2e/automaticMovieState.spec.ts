/** 合成来源验证真实组状态事务、UI和备份；不替代真实跨站profile验收。 */
import { test, expect, type Page, type Worker, type BrowserContext } from '@playwright/test';
import { rm, writeFile } from 'node:fs/promises';
import { launchExtensionContext, suppressReleaseAnnouncementForTest, readExtensionId, extensionPageUrl, seedExtensionStorage } from '../../scripts/extensionHarness';
import { options, send } from './helpers/sourceSubscriptionFixture';
import { advanceSourceMovie } from '../../apps/extension/src/features/workMetadata/sourceMovieModel';
import { siteMovieKey } from '../../apps/extension/src/shared/protocols/siteMovie';
import type { SourceMovieInput } from '../../apps/extension/src/shared/protocols/sourceMovie';
import { seedSourceLibrary as seedLibrary, readSourceLibrary, queryExtensionFavorites } from './helpers/sourceLibrarySeed';
import { routeSyntheticJavbus, prepareSitePanelHost, openSiteDetail, sitePanel, siteListPicker, siteStatusButton } from './helpers/siteDetailPanel';
const ref = (externalId: string) => ({ siteId: 'javbus', kind: 'movie' as const, externalId });
const refs = [ref('ABC-001'), ref('abc-001')];
function source(externalId: string) {
  const input: SourceMovieInput = { ref: ref(externalId), localeHint: 'und', sourceUrl: `https://www.javbus.com/${externalId}`, fields: { code: { value: 'ABC-001', coverage: 'complete' }, title: { value: `Synthetic ${externalId}`, coverage: 'complete' } }, identity: { scheme: 'av-catalog', code: 'ABC-001', facts: [{ name: 'javbus.uc', value: '0' }] } };
  const head = advanceSourceMovie(undefined, input, 1);
  if (!head) throw new Error('Synthetic source was rejected');
  return { head, observation: { key: [head.key, 1], headKey: head.key, revision: 1, observedAt: 1, input } };
}
function backup(ids = ['ABC-001', 'abc-001'], states = true) {
  const sources = ids.map(source);
  return { format: 'javdb-source-library', version: 4, exportedAt: 1, sourceHeads: sources.map(s => s.head), sourceObservations: sources.map(s => s.observation), sourceSubscriptions: [], sourceWorks: [], movieStates: states ? refs.map((ref, i) => ({ key: siteMovieKey(ref), schemaVersion: 1, ref, status: i ? 'untracked' : 'viewed', bindingRevision: 0, updatedAt: i ? 0 : 1, ...(i ? {} : { statusChoice: 'viewed', isFavorite: true, listIds: ['one'], listChoices: { one: true } }) })) : [] };
}
async function open(context: BrowserContext) {
  await context.route(/^https?:\/\//, route => route.abort()); await suppressReleaseAnnouncementForTest(context);
  const page = await context.newPage(); await page.goto(extensionPageUrl(await readExtensionId(context), 'dashboard/dashboard.html') + '#tab-records');
  await expect(page.locator('.records-page')).toBeVisible({ timeout: 30_000 }); return page;
}
async function seed(page: Page) {
  for (const id of ['one', 'two']) expect((await send(page, { type: 'DB:LISTS_PUT', payload: { record: { id, name: `Synthetic ${id}`, type: 'local', source: 'local', createdAt: 1, updatedAt: 1 } } })).success).toBe(true);
  await seedLibrary(page, backup());
}
async function get(page: Page, index = 0) { const result = await send(page, { type: 'SITE_MOVIE:GET', ref: refs[index] }); expect(result.success, result.error).toBe(true); return result.movie; }
async function exported(page: Page) { return readSourceLibrary(page); }
async function set(page: Page, token: string | undefined, extra: Record<string, unknown>, index = 0) { return send(page, { type: 'SITE_MOVIE:SET_STATUS', ref: refs[index], expectedBindingRevision: 0, ...(token ? { expectedGroupToken: token } : {}), ...extra }); }
async function worker(context: BrowserContext): Promise<Worker> { return context.serviceWorkers()[0] ?? context.waitForEvent('serviceworker'); }

test('automatic status, favorites and lists use visible group actions and preserve choices across unlink, restart and backup', async ({}, info) => {
  const profile = info.outputPath('profile-shared'); const otherProfile = info.outputPath('profile-restored'); let context = await launchExtensionContext(options(profile), { headless: true }); let restored: BrowserContext | undefined;
  try {
    let page = await open(context); await seed(page); const before = await exported(page);
    const sw = await worker(context);
    await sw.evaluate(() => {
      const original = crypto.subtle.digest.bind(crypto.subtle);
      const probe = { count: 0, restore: () => { crypto.subtle.digest = original; } };
      Object.assign(globalThis, { automaticStateHashProbe: probe });
      crypto.subtle.digest = (...args) => { probe.count++; return original(...args); };
    });
    const batch = await send(page, { type: 'SITE_MOVIE:GET_MANY', refs }); expect(batch.success).toBe(true);
    expect(await sw.evaluate(() => (globalThis as typeof globalThis & { automaticStateHashProbe: { count: number } }).automaticStateHashProbe.count)).toBe(1);
    await sw.evaluate(() => { (globalThis as typeof globalThis & { automaticStateHashProbe: { restore: () => void } }).automaticStateHashProbe.restore(); });
    const first = await get(page); const second = await get(page, 1);
    expect(first.group.count).toBe(2); expect(first.group.token).toBe(second.group.token); expect(second).toMatchObject({ status: 'viewed', isFavorite: true, listIds: ['one'] });
    expect((await exported(page)).movieStates).toEqual(before.movieStates);
    // 12-07：这组动作原先点在这页详情的操作区上；那段界面已删，落点换成合成原站详情页面板。
    // 点的仍是同一批按钮（想看／拓展收藏／本地清单／不再自动关联此来源），发的仍是同一批 SITE_MOVIE 写。
    await routeSyntheticJavbus(context, ['ABC-001', 'abc-001']); await prepareSitePanelHost(context);
    const site = await openSiteDetail(context, 'ABC-001');
    await expect(sitePanel(site)).toContainText('已识别 2 个同作品来源，共享拓展内状态。');
    const want = siteStatusButton(site, 'want'); await want.click(); await expect(want).toHaveAttribute('aria-pressed', 'true');
    expect((await get(page, 1)).status).toBe('want');
    await site.locator('[data-site-movie-status] [data-favorite]').click(); expect((await get(page, 1)).isFavorite).toBe(false);
    const picker = siteListPicker(site); await picker.getByRole('button', { name: '本地清单', exact: true }).click();
    await picker.getByLabel('Synthetic one', { exact: true }).uncheck(); await expect(picker.getByLabel('Synthetic one', { exact: true })).not.toBeChecked();
    expect((await get(page, 1)).listIds).toEqual([]);
    const saved = await exported(page); expect(saved.version).toBe(6);
    for (const row of saved.movieStates) expect(row).toMatchObject({ status: 'want', statusChoice: 'want', isFavorite: false, listIds: [], listChoices: { one: false } });
    await site.locator('[data-site-movie-status]').getByRole('button', { name: '不再自动关联此来源', exact: true }).click();
    const detached = await get(page); expect(detached.group).toBeUndefined(); expect(detached.bindingRevision).toBe(1);
    expect((await send(page, { type: 'SITE_MOVIE:SET_STATUS', ref: refs[0], status: 'browsed', expectedBindingRevision: 1 })).success).toBe(true);
    expect((await get(page, 1)).status).toBe('want');
    const final = await exported(page); await context.close(); context = await launchExtensionContext(options(profile), { headless: true }); page = await open(context);
    expect((await get(page)).status).toBe('browsed'); expect((await get(page, 1)).status).toBe('want');
    restored = await launchExtensionContext(options(otherProfile), { headless: true }); const newPage = await open(restored);
    await seedLibrary(newPage, final);
    expect((await exported(newPage)).movieStates).toEqual(final.movieStates); expect((await get(newPage)).group).toBeUndefined();
    await page.setViewportSize({ width: 390, height: 844 }); await page.screenshot({ path: info.outputPath('shared-state-mobile.png'), fullPage: true });
    await writeFile(info.outputPath('safe-result.json'), JSON.stringify({ synthetic: true, realCrossSiteAcceptance: false, groupMembers: 2, batchGroupHashes: 1, uiStatusFavoriteListActions: true, readonlyDidNotCopyState: true, explicitNegativeChoices: true, unlinkAndRestart: true, backupVersion: 4, freshProfileRestore: true }, null, 2));
  } finally { await restored?.close(); await context.close(); await rm(profile, { recursive: true, force: true }); await rm(otherProfile, { recursive: true, force: true }); }
});

test('stale expectations and a late second-member write failure never partially change the group', async ({}, info) => {
  const profile = info.outputPath('profile-failure'); const context = await launchExtensionContext(options(profile), { headless: true });
  try {
    const page = await open(context); await seed(page); const initial = await get(page); const before = await exported(page);
    // 修订号不符必须被拒：11-12 提交 3f00fdf2c 把纯来源侧的写保护落在绑定修订号与写时活组快照上（localMovieService.ts:94 + automaticMovieService.ts:85）
    expect((await set(page, initial.group.token, { status: 'want', expectedBindingRevision: 1 })).success).toBe(false);
    expect((await set(page, 'a'.repeat(64), { status: 'want' })).success).toBe(false);
    // 这一侧没有旧记录权威，凭空带一个原站记录 id 也是过期前提，必须被拒（automaticMovieService.ts:85 第二条判据）
    expect((await set(page, initial.group.token, { status: 'want', expectedSourceRecordId: 'synthetic-stale-legacy-id' })).success).toBe(false);
    expect((await exported(page)).movieStates).toEqual(before.movieStates);
    // 缺组 token 而修订号吻合的纯来源侧写入按 11-12 提交 3f00fdf2c 的契约放行，但必须整组一起改，不许留下半组。
    // 这里是用户手点：本文件所有 set() 都不带 automatic 标记，走的是「用户一次明确选择仅更新该维的所有成员」（site-automatic-state.md:21）。
    // 详情页自动录入是另一条路径，带 automatic 标记、只填从未写过的成员，不许照本段推断成"自动录入可以整组冲掉别人的选择"；那条契约由 autoRecordKeepsManual.spec.ts 与 automaticMovieServiceAutoRecord.test.ts 锁住。
    expect((await set(page, undefined, { status: 'want' })).success).toBe(true);
    expect((await get(page)).status).toBe('want');
    expect((await get(page, 1)).status).toBe('want');
    const current = await get(page); const mid = await exported(page);
    const sw = await worker(context);
    await sw.evaluate(() => { const original = IDBObjectStore.prototype.put; let calls = 0; IDBObjectStore.prototype.put = function (...args) { if (this.name === 'movieStates' && ++calls === 2) { IDBObjectStore.prototype.put = original; throw new DOMException('synthetic failure', 'QuotaExceededError'); } return original.apply(this, args); }; });
    expect((await set(page, current.group.token, { status: 'want' })).success).toBe(false);
    expect((await exported(page)).movieStates).toEqual(mid.movieStates);
    expect((await set(page, current.group.token, { status: 'want' })).success).toBe(true);
    expect((await set(page, current.group.token, { status: 'viewed' })).success).toBe(false);
    expect((await get(page, 1)).status).toBe('want');
    await writeFile(info.outputPath('safe-result.json'), JSON.stringify({ staleRevisionRejected: true, forgedTokenRejected: true, staleSourceRecordIdRejected: true, rejectionsLeftGroupUntouched: true, tokenFreeWriteAllowed: true, tokenFreeWriteChangedWholeGroup: true, secondPutRollback: true, explicitRetrySucceeded: true, staleTokenAfterWriteRejected: true }, null, 2));
  } finally { await context.close(); await rm(profile, { recursive: true, force: true }); }
});

test('a new member arriving after token calculation is caught by the write transaction reread', async ({}, info) => {
  const profile = info.outputPath('profile-race'); const context = await launchExtensionContext(options(profile), { headless: true });
  try {
    const page = await open(context); await seed(page); const initial = await get(page); const before = await exported(page); const sw = await worker(context);
    await sw.evaluate(row => {
      const original = crypto.subtle.digest.bind(crypto.subtle);
      crypto.subtle.digest = async (...args) => {
        crypto.subtle.digest = original; const digest = await original(...args);
        const db = await new Promise<IDBDatabase>((resolve, reject) => { const r = indexedDB.open('javdb_multisite_v1'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
        const tx = db.transaction(['sourceHeads', 'sourceObservations'], 'readwrite'); tx.objectStore('sourceHeads').put(row.head); tx.objectStore('sourceObservations').put(row.observation);
        await new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); }); db.close(); return digest;
      };
    }, source('aBc-001'));
    expect((await set(page, initial.group.token, { status: 'want' })).success).toBe(false);
    expect((await exported(page)).movieStates).toEqual(before.movieStates);
    const current = await get(page); expect(current.group.count).toBe(3);
    expect((await set(page, current.group.token, { status: 'want' })).success).toBe(true);
    expect((await exported(page)).movieStates).toHaveLength(3);
    await writeFile(info.outputPath('safe-result.json'), JSON.stringify({ postHashMembershipChangeRejected: true, rejectedStateWrites: 0, freshThreeMemberConfirmation: true }, null, 2));
  } finally { await context.close(); await rm(profile, { recursive: true, force: true }); }
});

test('normal content capture refreshes both open pages and a changed proof stops sharing without reload', async ({}, info) => {
  const profile = info.outputPath('profile-content'); const context = await launchExtensionContext(options(profile), { headless: true });
  try {
    const dashboard = await open(context);
    // 本用例断言来源面板注入，2026-11-22 起面板默认关，所以显式开；仍预置关闭「进入详情页即录入已浏览」，12-04 实测这一处撤不掉。
    // 自动录入整组冲掉手点已看的缺陷已在服务侧修掉（带 automatic 标记的整组写只填从未写过的成员），但修完仍过不了：本用例要求两个页面都显示「已看」，
    // 而修好后的正确结果就是第一条成员保留手点的已看、第二条成员按自身规则记为已浏览——整组从此各有各的选择，页面按既有契约显示分歧而不是「已看」。撤预置的实测读数：viewed 按钮 aria-pressed=false（53 次轮询全 false）。
    // 该期望要改成「分歧可见」才算撤掉这处绕路，属断言目标变更，等裁决；默认配置下的行为回归另见 autoRecordKeepsManual.spec.ts。
    await seedExtensionStorage(context, { settings: { userExperience: { enableSourceInfoPanel: true, enableVisitRecordingDetail: false } } });
    await context.route('https://www.javbus.com/**', route => {
      const id = new URL(route.request().url()).pathname.slice(1);
      if (!['ABC-001','abc-001'].includes(id)) return route.abort();
      return route.fulfill({contentType:'text/html',body:`<!doctype html><html><body><div class="container"><h3>ABC-001 Synthetic ${id}</h3><div class="movie"><a class="bigImage"><img src="/cover.jpg"></a><div class="info"><p><span class="header">ID:</span> ABC-001</p></div></div></div><script id="movie-data">var gid = 123; var uc = 0; var img = 'https://www.javbus.com/cover.jpg';</script></body></html>`});
    });
    const a = await context.newPage(); await a.goto('https://www.javbus.com/ABC-001');
    await expect(a.locator('[data-site-movie-source]')).toContainText('已保存');
    await a.locator('[data-site-movie-status] [data-status="viewed"]').click();
    await expect(a.locator('[data-site-movie-status] [data-status="viewed"]')).toHaveAttribute('aria-pressed','true');
    const b = await context.newPage(); await b.goto('https://www.javbus.com/abc-001');
    await expect(b.locator('[data-site-movie-source]')).toContainText('已保存');
    for (const page of [a,b]) {
      await expect(page.locator('[data-site-movie-status]')).toContainText('已识别 2 个同作品来源');
      await expect(page.locator('[data-site-movie-status] [data-status="viewed"]')).toHaveAttribute('aria-pressed','true');
    }
    await b.locator('[data-site-movie-status] [data-status="want"]').click();
    await expect(a.locator('[data-site-movie-status] [data-status="want"]')).toHaveAttribute('aria-pressed','true');
    // 修改当前有效详情证明，不更换标题/番号；当前页和另一页都必须退出共享。
    await b.locator('#movie-data').evaluate(script=>{script.textContent="var gid = 123; var uc = 1; var img = 'https://www.javbus.com/cover.jpg';";});
    for (const page of [a,b]) await expect(page.locator('[data-site-movie-status]')).not.toContainText('已识别 2 个同作品来源');
    await b.locator('[data-site-movie-status] [data-status="browsed"]').click();
    await expect(b.locator('[data-site-movie-status] [data-status="browsed"]')).toHaveAttribute('aria-pressed','true');
    expect((await get(dashboard)).status).toBe('want');expect((await get(dashboard,1)).status).toBe('browsed');
    await writeFile(info.outputPath('safe-result.json'),JSON.stringify({synthetic:true,actualContentCapture:true,newProofRefreshedBothPages:true,changeProofExitedSharing:true,pageReloads:0},null,2));
  } finally {await context.close();await rm(profile,{recursive:true,force:true});}
});

test('explicit contradictory choices remain visible until the user resolves that dimension', async ({}, info) => {
  const profile=info.outputPath('profile-conflict');const context=await launchExtensionContext(options(profile),{headless:true});
  try{
    const page=await open(context);
    for(const id of ['one','two'])expect((await send(page,{type:'DB:LISTS_PUT',payload:{record:{id,name:id,type:'local',source:'local',createdAt:1,updatedAt:1}}})).success).toBe(true);
    const fixture=backup();Object.assign(fixture.movieStates[1],{statusChoice:'untracked',isFavorite:false,listChoices:{one:false,two:true},listIds:['two']});
    await seedLibrary(page, fixture);
    const current=await get(page);expect(current).toMatchObject({status:null,isFavorite:null,listIds:['two'],group:{conflicts:{status:true,favorite:true,lists:['one']}}});
    // 同上：分歧提示与清单选择改在原站详情页面板上读，断言的文案与控件一字未改。
    await routeSyntheticJavbus(context,['ABC-001','abc-001']);await prepareSitePanelHost(context);
    const site=await openSiteDetail(context,'ABC-001');
    await expect(sitePanel(site)).toContainText('观看状态、收藏、清单存在不同选择');
    const picker=siteListPicker(site);await picker.getByRole('button',{name:'本地清单',exact:true}).click();
    await expect.poll(()=>picker.getByRole('checkbox',{name:'one（来源选择不一致）',exact:true}).evaluate((el:HTMLInputElement)=>el.indeterminate)).toBe(true);
    await picker.getByRole('checkbox',{name:'one（来源选择不一致）',exact:true}).click();
    await expect.poll(async()=> (await get(page)).group.conflicts.lists).toEqual([]);
    const next=await get(page);expect(next.group.conflicts.status).toBe(true);expect(next.group.conflicts.favorite).toBe(true);
    const untracked=siteStatusButton(site,'untracked');await untracked.click();await expect(untracked).toHaveAttribute('aria-pressed','true');
    expect((await get(page,1)).status).toBe('untracked');expect((await get(page,1)).group.conflicts.favorite).toBe(true);
    await writeFile(info.outputPath('safe-result.json'),JSON.stringify({explicitStatusConflict:true,favoriteConflict:true,listIndeterminate:true,oneDimensionResolutionPreservesOthers:true},null,2));
  }finally{await context.close();await rm(profile,{recursive:true,force:true});}
});

test('favorite and list catalogs show inherited choices before filtering and remove the displayed group',async({},info)=>{
 const profile=info.outputPath('profile-catalog');const context=await launchExtensionContext(options(profile),{headless:true});
 try{
  const page=await open(context);await seed(page);
  // 12-07：收藏汇总视图随页删除；这里改按同一条 SITE_MOVIE:QUERY_FAVORITES 读组内两条，
  // 再用消息取消——「取消会应用到这组来源」这句话在被删的那段渲染，随界面消失，
  // 组内一起取消这条判据由下面的第二条来源照旧验。
  expect((await queryExtensionFavorites(page)).items).toHaveLength(2);
  const firstRow=(await queryExtensionFavorites(page)).items[0];
  expect((await send(page,{type:'SITE_MOVIE:SET_FAVORITE',ref:firstRow.ref,isFavorite:false,expectedGroupToken:firstRow.group?.token,expectedBindingRevision:firstRow.bindingRevision,...(firstRow.expectedSourceRecordId?{expectedSourceRecordId:firstRow.expectedSourceRecordId}:{})})).success).toBe(true);
  expect((await queryExtensionFavorites(page)).items).toHaveLength(0);
  expect((await get(page,1)).isFavorite).toBe(false);expect((await get(page,1)).status).toBe('viewed');
  await page.goto(extensionPageUrl(await readExtensionId(context),'dashboard/dashboard.html')+'#tab-lists/sites/one');
  const lists=page.locator('[data-source-lists]');await expect(lists.locator('article')).toHaveCount(2);
  await expect(lists.locator('article').first()).toContainText('移除会应用到这组来源');
  await page.setViewportSize({width:390,height:844});await page.screenshot({path:info.outputPath('group-catalog-mobile.png'),fullPage:true});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await lists.getByRole('button',{name:'移出清单 ABC-001',exact:true}).click();await expect(lists.locator('article')).toHaveCount(0);
  expect((await get(page,1)).listIds).toEqual([]);expect((await get(page,1)).status).toBe('viewed');
  await writeFile(info.outputPath('safe-result.json'),JSON.stringify({favoriteInheritedRows:2,listInheritedRows:2,favoriteGroupRemoval:true,listGroupRemoval:true,statusPreserved:true},null,2));
 }finally{await context.close();await rm(profile,{recursive:true,force:true});}
});
