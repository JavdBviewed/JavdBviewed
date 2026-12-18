/**
 * @file siteMovieLists.spec.ts @description 新站清单选择、混合成员、关联与重启的真实MV3验收 @module tests/extension-e2e
 *
 * 12-06：清单混看这段从已撤下入口的「来源资料」页搬到收藏中心（信息库 → 收藏中心 → 按站点）。
 * 用例一条没删、判据一条没放宽：改的只是打开哪一个落点与地址里的落点串，
 * 等的仍是同一段界面（[data-source-lists]）、点的仍是同几个按钮、验的仍是同一批消息。
 * 另加三条断言钉住新的站点归拢：两类分面、各站计数、旧库那一条仍单列。
 */
import { test, expect, type Page, type BrowserContext } from '@playwright/test';
import path from 'node:path';
import { rm, writeFile } from 'node:fs/promises';
import { launchExtensionContext, resolveExtensionHarnessOptions, suppressReleaseAnnouncementForTest, readExtensionId, extensionPageUrl } from '../../scripts/extensionHarness';
const ref = { siteId: 'javbus', kind: 'movie', externalId: 'ABC-001' };
const options = (profile: string) => resolveExtensionHarnessOptions({ ...process.env, JAVDB_EXTENSION_PROFILE: path.resolve(profile), JAVDB_EXTENSION_USE_CHROME_DATA: '0' }, process.cwd());
async function send(page: Page, request: Record<string, unknown>): Promise<any> { return page.evaluate(body => new Promise((resolve, reject) => chrome.runtime.sendMessage(body, response => chrome.runtime.lastError ? reject(new Error(chrome.runtime.lastError.message)) : resolve(response))), request); }
async function setup(context: BrowserContext) {
 await context.route(/^https?:\/\//, route => route.request().url().startsWith('https://www.javbus.com/') ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div class="container"><h3>ABC-001 Synthetic movie</h3><div class="movie"><div class="info"><p><span class="header">ID:</span> <span>ABC-001</span></p></div></div></div></body></html>' }) : route.abort());
 await suppressReleaseAnnouncementForTest(context);const dash = await context.newPage();await dash.goto(`${extensionPageUrl(await readExtensionId(context), 'dashboard/dashboard.html')}#tab-lists`);await expect(dash.locator('.lists-subtab[data-subtab="sites"]')).toBeVisible();
 // 关闭访问录入：详情页进入即录入会把新行写成 browsed（ad2ce25ea），本 spec 验证「清单绑定不改状态」，须先排除自动录入时序，令 :23/:39 的 untracked 断言只测绑定纯度
 await dash.evaluate(() => new Promise<void>(resolve => chrome.storage.local.get('settings', (stored) => { const next = ((stored && stored.settings) || {}) as Record<string, any>; next.userExperience = { ...(next.userExperience || {}), enableVisitRecording: false }; chrome.storage.local.set({ settings: next }, () => resolve()); })));
return dash;
}
test('uses existing lists from content and Dashboard, preserves independent choices through binding and restart', async ({}, info) => {
 const profile=info.outputPath('profile');let context=await launchExtensionContext(options(profile), { headless: true });
 try {
  let dash=await setup(context);
  const list={ id: 'local-test', name: 'Synthetic list', source: 'local', type: 'local', createdAt: 1, updatedAt: 1 };
  expect((await send(dash,{type:'DB:LISTS_PUT',payload:{record:list}})).success).toBe(true);
  const old={id:'old-record',title:'Old synthetic movie',status:'viewed',listIds:['local-test'],notes:'keep',createdAt:1,updatedAt:1};
  expect((await send(dash,{type:'DB:VIEWED_PUT',payload:{record:old}})).success).toBe(true);
  const page=await context.newPage();await page.goto('https://www.javbus.com/ABC-001');const picker=page.locator('[data-site-movie-lists]');
  await picker.getByRole('button',{name:'本地清单',exact:true}).click();await picker.getByLabel('Synthetic list').check();await expect(picker.getByLabel('Synthetic list')).toBeChecked();
  expect(await send(dash,{type:'SITE_MOVIE:GET',ref})).toMatchObject({movie:{listIds:['local-test'],status:'untracked'}});
  // 原来这一段靠从别的页切进收藏中心触发重绘；setup 现在已经停在收藏中心，同一文档导航不会重画，
  // 所以显式刷新一次，让刚写进去的本地清单出现在清单列表里。点的仍是同一个按钮、等的仍是同一段界面。
  await dash.reload();
  await dash.getByRole('button',{name:'查看全部影片 Synthetic list',exact:true}).click();await expect(dash.locator('[data-source-lists] article')).toHaveCount(2);
  // 落点是收藏中心的「按站点」：这一站的清单里有哪些片，在这页就能看完并逐条撤出。
  expect(dash.url()).toContain('#tab-info-lists/sites/local-test');await expect(dash.locator('[data-source-lists] [data-site-group]')).toHaveCount(2);
  await expect(dash.locator('[data-source-lists] [data-site-group="javbus"]')).toContainText('JavBus · 1 部');
  await expect(dash.locator('[data-source-lists] [data-site-group="番号库"]')).toContainText('Old synthetic movie');
  await expect(dash.locator('[data-source-lists] [data-site-group="javbus"]')).toContainText('javbus · ABC-001');
  await dash.reload();await expect(dash.locator('[data-source-lists] article')).toHaveCount(2);
  expect((await send(dash,{type:'SITE_MOVIE:BIND',ref,legacyRecordId:'old-record',expectedBindingRevision:0})).success).toBe(true);
  await dash.getByRole('button',{name:'刷新清单',exact:true}).click();await expect(dash.locator('[data-source-lists] article')).toHaveCount(1);
  await page.reload();await picker.getByRole('button',{name:'本地清单',exact:true}).click();await expect(picker.getByLabel('Synthetic list')).toBeChecked();
  await picker.getByLabel('Synthetic list').uncheck();await expect(picker.getByLabel('Synthetic list')).not.toBeChecked();
  expect((await send(dash,{type:'DB:VIEWED_GET',payload:{id:old.id}})).record).toMatchObject({status:'viewed',notes:'keep',listIds:[]});
  expect((await send(dash,{type:'SITE_MOVIE:UNBIND',ref,expectedBindingRevision:1})).success).toBe(true);
  await dash.getByRole('button',{name:'刷新清单',exact:true}).click();await expect(dash.locator('[data-source-lists] article')).toHaveCount(1);await expect(dash.locator('[data-source-lists]')).toContainText('javbus');
  await dash.setViewportSize({width:390,height:844});await dash.screenshot({path:info.outputPath('members-mobile.png'),fullPage:true});expect(await dash.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await context.close();context=await launchExtensionContext(options(profile),{headless:true});dash=await setup(context);
  await dash.goto(`${extensionPageUrl(await readExtensionId(context),'dashboard/dashboard.html')}#tab-info-lists/sites/local-test`);await expect(dash.locator('[data-source-lists] article')).toHaveCount(1);
  await dash.getByRole('button',{name:'移出清单 ABC-001',exact:true}).click();await expect(dash.locator('[data-source-lists] article')).toHaveCount(0);
  expect((await send(dash,{type:'SITE_MOVIE:GET',ref})).movie.status).toBe('untracked');
  const failurePage=await context.newPage();await failurePage.goto('https://www.javbus.com/ABC-001');const failurePicker=failurePage.locator('[data-site-movie-lists]');await failurePicker.getByRole('button',{name:'本地清单',exact:true}).click();
  const worker=context.serviceWorkers()[0];await worker.evaluate(()=>{const original=IDBObjectStore.prototype.put;(globalThis as any).restoreListPut=()=>{IDBObjectStore.prototype.put=original;};IDBObjectStore.prototype.put=function(...args:Parameters<IDBObjectStore['put']>){if(this.name==='movieStates')throw new DOMException('Synthetic write failure','QuotaExceededError');return original.apply(this,args);};});
  await failurePicker.getByLabel('Synthetic list').click();await expect(failurePicker).toContainText('失败');await expect(failurePicker.getByLabel('Synthetic list')).not.toBeChecked();expect((await send(dash,{type:'SITE_MOVIE:GET',ref})).movie.listIds).toEqual([]);
  await worker.evaluate(()=>{(globalThis as any).restoreListPut();});
  expect((await send(dash,{type:'DB:LISTS_DELETE',payload:{id:list.id}})).success).toBe(true);
  expect((await send(dash,{type:'SITE_MOVIE:SET_LIST',ref,listId:list.id,included:true,expectedBindingRevision:2})).success).toBe(false);
  await writeFile(info.outputPath('result.json'),JSON.stringify({syntheticPage:true,realMV3:true,realIDB:true,mixedMembers:2,boundDeduplicated:1,unlinkRestored:1,restartMembers:1,removedWithoutStateChange:true,deletedListRejected:true,injectedWriteFailurePreserved:true}));
 }finally{await context.close();await rm(profile,{recursive:true,force:true});}
});
