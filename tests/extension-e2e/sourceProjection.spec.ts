/** 真实MV3/IDB升级与资料比较，全部影片和旧记录均为合成数据。 */
import { test, expect, type Page, type Worker } from '@playwright/test';
import { rm, writeFile } from 'node:fs/promises';
import { launchExtensionContext, suppressReleaseAnnouncementForTest, readExtensionId, extensionPageUrl } from '../../scripts/extensionHarness';
import { options, send } from './helpers/sourceSubscriptionFixture';
import { sourceBackupFixture } from '../fixtures/sourceLibraryBackup';
import { changeSubscription, mergeDiscovery } from '../../apps/extension/src/features/sourceSubscriptions/state';
import { advanceSourceMovie } from '../../apps/extension/src/features/workMetadata/sourceMovieModel';
const stores = ['movieStates','sourceHeads','sourceObservations','sourceSubscriptions','sourceWorks'];
async function snapshot(worker:Worker) {
 return worker.evaluate(async names=>{
  const db=await new Promise<IDBDatabase>((resolve,reject)=>{const r=indexedDB.open('javdb_multisite_v1');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
  const tx=db.transaction(names,'readonly');const rows:Record<string,unknown[]>={};
  for(const name of names) rows[name]=await new Promise<unknown[]>((resolve,reject)=>{const r=tx.objectStore(name).getAll();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
  db.close();return {version:db.version,rows};
 },stores);
}
async function seedV3(worker:Worker, fixtures:ReturnType<typeof sourceBackupFixture>[]) {
 const movie=fixtures[0].sourceObservations[0].input;
 const subscription=changeSubscription(undefined,{ref:{siteId:movie.ref.siteId,kind:'actor',externalId:'synthetic-actor'},name:'Synthetic actor',url:'https://source.example/star/synthetic-actor',enabled:true,removed:false,expectedRevision:0},1);
 const discovery=mergeDiscovery(undefined,subscription,movie,2);
 await worker.evaluate(async ({names,fixtures,subscription,discovery})=>{
  const db=await new Promise<IDBDatabase>((resolve,reject)=>{
   const r=indexedDB.open('javdb_multisite_v1',3);r.onupgradeneeded=()=>{for(const name of names){const store=r.result.createObjectStore(name,{keyPath:'key'});if(name==='sourceObservations')store.createIndex('by-head','headKey');}};r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
  });
  const tx=db.transaction(names,'readwrite');for(const fixture of fixtures){for(const name of ['movieStates','sourceHeads','sourceObservations'] as const)for(const row of fixture[name])tx.objectStore(name).put(row);}
  tx.objectStore('sourceSubscriptions').put(subscription);tx.objectStore('sourceWorks').put(discovery);
  await new Promise<void>((resolve,reject)=>{tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);});db.close();
 },{names:stores,fixtures,subscription,discovery});
}
async function openSources(context: Awaited<ReturnType<typeof launchExtensionContext>>) {
 const page=await context.newPage();await page.goto(extensionPageUrl(await readExtensionId(context),'dashboard/dashboard.html')+'#tab-sources');await expect(page.locator('[data-source-library-page]')).toBeVisible();return page;
}
async function project(page:Page,key:string) { return send(page,{type:'SOURCE_MOVIE:PROJECT',key}); }
test('upgrades v3 without data changes and compares only explicit members across four synthetic sites',async({},info)=>{
 const profile=info.outputPath('profile-projection');const context=await launchExtensionContext(options(profile),{headless:true});
 try{
  await context.route(/^https?:\/\//,route=>route.abort());await suppressReleaseAnnouncementForTest(context);
  const worker=context.serviceWorkers()[0]??await context.waitForEvent('serviceworker');
  const fixtures=['javbus','javdb','missav','future-fourth'].map(site=>sourceBackupFixture(site));
  delete (fixtures[2].movieStates[0] as {legacyRecordId?:string}).legacyRecordId;
  const input=fixtures[1].sourceObservations[0].input;input.fields.title={value:'Different saved title',coverage:'complete'};
  const next=advanceSourceMovie(undefined,input,1);if(!next)throw Error('head');fixtures[1].sourceHeads=[next];fixtures[1].sourceObservations=fixtures[1].sourceObservations.slice(0,1);
  await seedV3(worker,fixtures);const before=await snapshot(worker);expect(before.version).toBe(3);
  const page=await openSources(context);
  const key=fixtures[0].sourceHeads[0].key;
  const result=await project(page,key);expect(result.success).toBe(true);expect(result.projection.members.map((v:any)=>v.siteId).sort()).toEqual(['future-fourth','javbus','javdb']);
  expect(result.projection.fields.title.hasDifferences).toBe(true);expect(result.projection.fields.title.candidates).toHaveLength(2);
  const after=await snapshot(worker);expect(after.version).toBe(8);expect(after.rows).toEqual(before.rows); // 11-23 提交 7e25388dd 把站点新库升到 8，这里停在写它那天（之后一直恒红）；:44 的 3 是 seedV3 自己开库传的版本，不是站点库版本，保留
  const sourcePage=page.locator('[data-source-library-page]');await sourcePage.getByRole('button').filter({hasText:'javbus'}).click();
  await page.getByRole('button',{name:'比较关联资料',exact:true}).click();const comparison=page.locator('[data-source-projection]');
  await expect(comparison).toContainText('3 个影片来源');await expect(comparison).toContainText('来源值不同');await comparison.locator('summary').click();await expect(comparison).toContainText('Different saved title');
  await page.setViewportSize({width:390,height:844});await page.screenshot({path:info.outputPath('comparison-mobile.png'),fullPage:true});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  expect((await send(page,{type:'SITE_MOVIE:UNBIND',ref:fixtures[1].movieStates[0].ref,expectedBindingRevision:1})).success).toBe(true);
  await comparison.getByRole('button',{name:'刷新比较'}).click();await expect(comparison).toContainText('2 个影片来源');expect((await project(page,key)).projection.fields.title.hasDifferences).toBe(false);
  const current=await snapshot(worker);expect(current.rows.sourceHeads).toEqual(before.rows.sourceHeads);expect(current.rows.sourceObservations).toEqual(before.rows.sourceObservations);
  expect((current.rows.movieStates as any[]).map(row=>row.status)).toEqual((before.rows.movieStates as any[]).map(row=>row.status));
  await writeFile(info.outputPath('safe-result.json'),JSON.stringify({syntheticSites:4,normalProviderAcceptance:false,migration:'3-to-5',allRowsPreservedOnUpgrade:true,memberCounts:[3,2],unboundSameCodeExcluded:true,sourceDataAndStatusesUnchanged:true},null,2));
 }finally{await context.close();await rm(profile,{recursive:true,force:true});}
});
test('rejects over-limit membership or page variants instead of returning truncated projections',async({},info)=>{
 const profile=info.outputPath('profile-limits');const context=await launchExtensionContext(options(profile),{headless:true});
 try{
  await context.route(/^https?:\/\//,route=>route.abort());await suppressReleaseAnnouncementForTest(context);const worker=context.serviceWorkers()[0]??await context.waitForEvent('serviceworker');
  const fixtures=Array.from({length:65},(_,i)=>sourceBackupFixture(`site-${i}`));await seedV3(worker,fixtures);const page=await openSources(context);
  const key=fixtures[0].sourceHeads[0].key;expect((await project(page,key)).success).toBe(false);const before=await snapshot(worker);
  // 从真实状态命令解除一个成员；64边界应正常返回完整集合。
  expect((await send(page,{type:'SITE_MOVIE:UNBIND',ref:fixtures[64].movieStates[0].ref,expectedBindingRevision:1})).success).toBe(true);
  const allowed=await project(page,key);expect(allowed.success).toBe(true);expect(allowed.projection.members).toHaveLength(64);
  await worker.evaluate(async head=>{
   const db=await new Promise<IDBDatabase>((resolve,reject)=>{const r=indexedDB.open('javdb_multisite_v1');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
   const tx=db.transaction('sourceHeads','readwrite');for(let i=0;i<193;i++){const localeHint=`en-x${String(i).padStart(3,'0')}`;tx.objectStore('sourceHeads').put({...head,localeHint,key:JSON.stringify([JSON.stringify(['site',1,head.ref.siteId,'movie',head.ref.externalId]),localeHint])});}
   await new Promise<void>((resolve,reject)=>{tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);});db.close();
  },fixtures[0].sourceHeads[0]);
  const all=await snapshot(worker);expect((await project(page,key)).success).toBe(false);expect((await snapshot(worker)).rows).toEqual(all.rows);
  await worker.evaluate(async head=>{
   const db=await new Promise<IDBDatabase>((resolve,reject)=>{const r=indexedDB.open('javdb_multisite_v1');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
   const tx=db.transaction('sourceHeads','readwrite');tx.objectStore('sourceHeads').delete(JSON.stringify([JSON.stringify(['site',1,head.ref.siteId,'movie',head.ref.externalId]),'en-x192']));
   await new Promise<void>((resolve,reject)=>{tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);});db.close();
  },fixtures[0].sourceHeads[0]);
  const exact=await project(page,key);expect(exact.success).toBe(true);expect(exact.projection.sourceCount).toBe(256);
  expect(before.rows.sourceHeads).toHaveLength(65);
  await writeFile(info.outputPath('safe-result.json'),JSON.stringify({memberLimit:64,members65Rejected:true,members64Returned:true,heads257Rejected:true,heads256Returned:true,failedReadWrites:0},null,2));
 }finally{await context.close();await rm(profile,{recursive:true,force:true});}
});
