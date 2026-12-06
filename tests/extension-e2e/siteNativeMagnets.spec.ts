/** @file siteNativeMagnets.spec.ts @description 实际MV3下原生磁链的迟到、复制、设置与切页 @module tests/extension-e2e */
import {test,expect,type Page} from '@playwright/test';
import path from 'node:path';
import {rm,writeFile} from 'node:fs/promises';
import {launchExtensionContext,resolveExtensionHarnessOptions,suppressReleaseAnnouncementForTest,readExtensionId,extensionPageUrl,seedExtensionStorage} from '../../scripts/extensionHarness';
const row=(n:number,subtitle=false)=>`<tr><td><a href="magnet:?xt=urn:btih:${String(n).repeat(40)}">ABC-001 ${subtitle?'中文字幕':'HD'}</a></td><td>${n} GB</td><td>2026-01-01</td></tr>`;
async function send(page:Page,body:Record<string,unknown>):Promise<any>{return page.evaluate(message=>new Promise((resolve,reject)=>chrome.runtime.sendMessage(message,result=>chrome.runtime.lastError?reject(new Error(chrome.runtime.lastError.message)):resolve(result))),body);}
test('keeps native actions intact through late rows, copy, filtering, table replacement and settings',async({},info)=>{
 const profile=info.outputPath('profile');const context=await launchExtensionContext(resolveExtensionHarnessOptions({...process.env,JAVDB_EXTENSION_PROFILE:path.resolve(profile),JAVDB_EXTENSION_USE_CHROME_DATA:'0'},process.cwd()),{headless:true});
 let nativeWrites=0;let providerCalls=0;let otherBlockedWrites=0;
 try{
  await context.route(/^https?:\/\//,route=>{
   const url=new URL(route.request().url());if(url.hostname.includes('115.com'))providerCalls++;
   if(!['GET','HEAD'].includes(route.request().method())){if(['www.javbus.com','javbus.com','javdb.com','javdb575.com','javdb570.com','javdb36.com'].includes(url.hostname))nativeWrites++;else otherBlockedWrites++;return route.abort();}
   if(url.origin==='https://www.javbus.com')return route.fulfill({contentType:'text/html',body:'<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div class="container"><h3>ABC-001 Synthetic movie</h3><div class="movie"><div class="info"><p><span class="header">ID:</span>ABC-001</p></div></div></div><table id="magnet-table"><tbody><tr><td>Loading</td></tr></tbody></table></body></html>'});return route.abort();
  });
  await suppressReleaseAnnouncementForTest(context);await seedExtensionStorage(context,{settings:{userExperience:{enableVisitRecordingDetail:false}}}); // 预置关闭「进入详情页即录入已浏览」（2026-11-16 提交 65987d0c7 起默认开）：本用例打开作品页只为验原生磁链工具，该行为会抢先把 ABC-001 的状态行写成 browsed，把本用例末尾「磁链操作不改站点状态」的期望撞红。只关这个子开关——关主开关 enableVisitRecording 会连来源资料采集一起停掉（同族实测不可用）
  const dash=await context.newPage();await dash.goto(extensionPageUrl(await readExtensionId(context),'dashboard/dashboard.html')+'#tab-records');await expect(dash.locator('.records-page')).toBeVisible({ timeout: 30_000 });
  const configure=async(enabled:boolean)=>dash.evaluate(async value=>{const {settings={}}=await chrome.storage.local.get('settings');const next={...settings,userExperience:{...settings.userExperience,enableMagnetSearch:value}};await chrome.storage.local.set({settings:next});for(const tab of await chrome.tabs.query({url:'https://www.javbus.com/*'}))if(tab.id)await chrome.tabs.sendMessage(tab.id,{type:'settings-updated',settings:next});},enabled);
  await configure(true);
  const ref={siteId:'javbus',kind:'movie',externalId:'ABC-001'};const old={id:'old-magnet',title:'Old record',status:'want',videoCode:'ABC-001',notes:'keep',createdAt:1,updatedAt:1};expect((await send(dash,{type:'DB:VIEWED_PUT',payload:{record:old}})).success).toBe(true);
  const page=await context.newPage();await page.goto('https://www.javbus.com/ABC-001');const panel=page.locator('[data-site-native-magnets]');await expect(panel).toHaveCount(1);await panel.getByRole('button',{name:'磁链工具 · 0 条'}).click();await expect(panel).toContainText('当前未读到磁链');
  const rows=row(1)+row(2,true);await page.locator('tbody').evaluate((el,html)=>{el.innerHTML=html;},rows);await expect(panel.locator('article')).toHaveCount(2);const original=await page.locator('#magnet-table').evaluate(el=>el.outerHTML);
  await panel.getByLabel('磁链排序').selectOption('size');await expect(panel.locator('article').first()).toContainText('2 GB');await panel.getByLabel('仅字幕').check();await expect(panel.locator('article')).toHaveCount(1);
  await panel.getByRole('button',{name:'复制',exact:true}).click();await expect(panel).toContainText('磁链已复制');expect(await page.locator('#magnet-table').evaluate(el=>el.outerHTML)).toBe(original);
  await panel.getByRole('button',{name:'推送115',exact:true}).click();await expect(panel.getByRole('button',{name:'推送115',exact:true})).toBeEnabled();expect(providerCalls).toBe(0);
  await page.locator('tbody').evaluate((el,html)=>el.insertAdjacentHTML('beforeend',html),row(3,true));await expect(panel.locator('article')).toHaveCount(2);
  await page.setViewportSize({width:390,height:844});await page.screenshot({path:info.outputPath('magnet-tools-mobile.png'),fullPage:true});expect(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await configure(false);await expect(panel).toHaveCount(0);await expect(page.locator('#magnet-table tr')).toHaveCount(3);await configure(true);await expect(panel).toHaveCount(1);
  await page.locator('#magnet-table').evaluate((el,html)=>{el.outerHTML='<table id="magnet-table"><tbody>'+html+'</tbody></table>';},row(4));await expect(panel).toHaveCount(1);await expect(panel.getByRole('button',{name:'磁链工具 · 1 条'})).toBeVisible();
  await page.evaluate(()=>{history.pushState(null,'','/search/ABC');window.dispatchEvent(new PopStateEvent('popstate'));});await expect(panel).toHaveCount(0);
  expect((await send(dash,{type:'DB:VIEWED_GET',payload:{id:old.id}})).record).toMatchObject({status:'want',notes:'keep'});expect((await send(dash,{type:'SITE_MOVIE:GET',ref})).movie.status).toBe('untracked');expect(nativeWrites).toBe(0);
  await writeFile(info.outputPath('result.json'),JSON.stringify({syntheticPage:true,realMV3:true,realIDB:true,lateRows:true,copyConfirmed:true,nativeTableRetained:true,replacedTable:true,settingsReversible:true,nativeWrites,providerCalls,otherBlockedWrites,oldStatusUnchanged:true,sourceStatusUnchanged:true}));
 }finally{await context.close();await rm(profile,{recursive:true,force:true});}
});
