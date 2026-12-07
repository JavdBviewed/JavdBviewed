/** 显式来源绑定的真实Dashboard/消息/IndexedDB验收，站点数据全部合成。 */
import {test,expect,type BrowserContext,type Page} from '@playwright/test';
import {rm,writeFile} from 'node:fs/promises';
import {launchExtensionContext,suppressReleaseAnnouncementForTest,readExtensionId,extensionPageUrl} from '../../scripts/extensionHarness';
import {options,send} from './helpers/sourceSubscriptionFixture';
import { seedSourceLibrary as seed, readSourceLibrary as exported } from './helpers/sourceLibrarySeed';
import {routeSyntheticJavbus, prepareSitePanelHost, openSiteDetail, sitePanel, siteStatusButton} from './helpers/siteDetailPanel';
import {advanceSourceMovie} from '../../apps/extension/src/features/workMetadata/sourceMovieModel';
import {siteMovieKey,sourceWriteExpectation,type SiteMovieRef} from '../../apps/extension/src/shared/protocols/siteMovie';
const ref=(externalId:string):SiteMovieRef=>({siteId:'javbus',kind:'movie',externalId});
const refs=[ref('ABC-001'),ref('abc-001'),ref('XYZ-002'),ref('DEF-003')];
function fixture(){
 const sources=refs.map((ref,i)=>{const code=i<2?'ABC-001':ref.externalId;const input={ref,sourceUrl:`https://www.javbus.com/${ref.externalId}`,localeHint:'und',fields:{code:{value:code,coverage:'complete' as const},title:{value:`Synthetic ${ref.externalId}`,coverage:'complete' as const}},identity:{scheme:'av-catalog',code,facts:[{name:'javbus.uc',value:'0'}]}};const head=advanceSourceMovie(undefined,input,1)!;return {head,observation:{key:[head.key,1],headKey:head.key,revision:1,observedAt:1,input}};});
 return {format:'javdb-source-library',version:5,exportedAt:1,sourceHeads:sources.map(x=>x.head),sourceObservations:sources.map(x=>x.observation),sourceSubscriptions:[],sourceWorks:[],movieStates:refs.map((ref,i)=>({key:siteMovieKey(ref),schemaVersion:1,ref,status:i===2?'viewed':'untracked',...(i===2?{statusChoice:'viewed',isFavorite:true}:{}),updatedAt:i===2?1:0,bindingRevision:0}))};
}
async function open(context:BrowserContext){await suppressReleaseAnnouncementForTest(context);const page=await context.newPage();await page.goto(extensionPageUrl(await readExtensionId(context),'dashboard/dashboard.html')+'#tab-records');await expect(page.locator('.records-page')).toBeVisible({ timeout: 30_000 });return page;}
async function get(page:Page,index:number){const result=await send(page,{type:'SITE_MOVIE:GET',ref:refs[index]});expect(result.success,result.error).toBe(true);return result.movie;}
async function bind(page:Page,from:number,to:number){const current=await get(page,from),target=await get(page,to);const result=await send(page,{type:'SITE_MOVIE:BIND_SOURCE',ref:refs[from],targetRef:refs[to],expectedBindingRevision:current.bindingRevision,expectedTargetBindingRevision:target.bindingRevision,...sourceWriteExpectation(current)});expect(result.success,result.error).toBe(true);return result.movie;}
async function projection(page:Page,index:number){const key=fixture().sourceHeads[index].key;const result=await send(page,{type:'SOURCE_MOVIE:PROJECT',key});expect(result.success,result.error).toBe(true);return result.projection;}
test('binds a source through explicit UI, shares the target core, and restores original choices after unlink and restart',async({},info)=>{
 // 12-07：这条改回在原站详情页上真点一遍并组（展开 → 查找 → 挑一条 → 确认），再加两次整浏览器重启。
 // 90 秒默认预算是给只发消息那版留的；界面点这条链要重新进一次详情页，预算跟着放宽，断言一字未减。
 test.setTimeout(240000);
 const profile=info.outputPath('profile');let context=await launchExtensionContext(options(profile),{headless:true});
 try{
  let page=await open(context);await seed(page, fixture());
  await routeSyntheticJavbus(context,refs.map(r=>r.externalId));await prepareSitePanelHost(context);
  const before=await exported(page);const stale=await get(page,0);
  // 12-07 补回缺口一：「并到另一站的同一片」这段选择器接回原站详情页面板，用例重新按界面点。
  // 交互与被删的那段一一对应：展开 → 填一句查询 → 查找 → 挑一条（此时不许写进记录）→ 确认并到一起。
  // 消息仍是 SITE_MOVIE:SEARCH_SOURCES 与 SITE_MOVIE:BIND_SOURCE，判据一字未改。
  expect((await get(page,2)).bindingRevision).toBe(0);
  const site=await openSiteDetail(context,'XYZ-002');
  const picker=site.locator('[data-source-binding-picker]');
  await picker.locator('summary').click();
  await picker.getByLabel('查找另一站的同一部片').fill('ABC-001'); // 输入框是 type=search（role=searchbox），按标签找，不假称 textbox
  await picker.getByRole('button',{name:'查找',exact:true}).click();
  // 候选写的是站名 + 编号 + 片名（大小写敏感的号型写法各一条：hasText 用字符串会不分大小写，这里必须用正则）
  await expect(picker.locator('.candidate').filter({hasText:/JavBus · ABC-001 · Synthetic ABC-001/})).toHaveCount(1);
  await expect(picker.getByRole('button',{name:'选这条',exact:true})).toHaveCount(2);
  await picker.locator('.candidate').filter({hasText:/JavBus · ABC-001 · Synthetic ABC-001/}).first().getByRole('button',{name:'选这条',exact:true}).click();
  expect((await get(page,2)).bindingRevision).toBe(0); // 只挑了一条，还没并
  await picker.getByRole('button',{name:'确认并到一起',exact:true}).click();
  // 组通知文案仍在：面板是它现在的界面落点，读的仍是同一句 automaticMovieStateNotice。
  await expect(sitePanel(site)).toContainText('已识别 3 个同作品来源');
  const attached=await get(page,2);expect(attached).toMatchObject({status:'untracked',isFavorite:false,bindingRevision:1,group:{count:3}});
  for(const index of [0,1,2])expect((await projection(page,index)).members.map((ref:SiteMovieRef)=>siteMovieKey(ref))).toEqual(refs.slice(0,3).map(siteMovieKey).sort());
  const staleWrite=await send(page,{type:'SITE_MOVIE:SET_STATUS',ref:refs[0],status:'want',expectedBindingRevision:0,...sourceWriteExpectation(stale)});expect(staleWrite.success).toBe(false);
  // 状态按钮点的是原站面板上那颗同名按钮（同一批 SITE_MOVIE:SET_STATUS 写）。
  const want=siteStatusButton(site,'want');await want.click();await expect(want).toHaveAttribute('aria-pressed','true');
  expect((await get(page,0)).status).toBe('want');expect((await get(page,1)).status).toBe('want');
  const saved=await exported(page);expect(saved.version).toBe(6);expect(saved.movieStates.find((row:any)=>row.key===siteMovieKey(refs[2]))).toMatchObject({status:'viewed',isFavorite:true,sourceTarget:refs[0],bindingRevision:1});
  await context.close();context=await launchExtensionContext(options(profile),{headless:true});page=await open(context);expect((await get(page,2)).status).toBe('want');
  const current=await get(page,2);expect((await send(page,{type:'SITE_MOVIE:UNBIND',ref:refs[2],expectedBindingRevision:current.bindingRevision,...sourceWriteExpectation(current)})).success).toBe(true);
  expect(await get(page,2)).toMatchObject({status:'viewed',isFavorite:true,bindingRevision:2});expect((await get(page,2)).group).toBeUndefined();expect((await get(page,0)).group.count).toBe(2);
  expect((await exported(page)).sourceObservations).toEqual(before.sourceObservations);
  await writeFile(info.outputPath('safe-result.json'),JSON.stringify({synthetic:true,actualDashboardConfirmation:true,symmetricProjection:true,staleCoreCommandRejected:true,onlyCoreStatesWritten:true,restart:true,unlinkRestoresOriginal:true},null,2));
 }finally{await context.close();await rm(profile,{recursive:true,force:true});}
});
test('fixed target does not chase later source rebindings and survives format5 restore',async({},info)=>{
 const profile=info.outputPath('profile'),restoredProfile=info.outputPath('restored');const context=await launchExtensionContext(options(profile),{headless:true});let restored:BrowserContext|undefined;
 try{
  const page=await open(context);await seed(page, fixture());
  await bind(page,2,0);await bind(page,0,3);
  expect((await get(page,2)).group.count).toBe(1);expect((await projection(page,2)).members).toEqual([refs[2]]);expect((await get(page,0)).group.count).toBe(2);
  const current=await get(page,2);expect((await send(page,{type:'SITE_MOVIE:SET_STATUS',ref:refs[2],status:'want',expectedBindingRevision:1,...sourceWriteExpectation(current)})).success).toBe(true);
  expect((await get(page,0)).status).toBe('untracked');expect((await get(page,3)).status).toBe('untracked');expect((await get(page,2)).status).toBe('want');
  const saved=await exported(page);restored=await launchExtensionContext(options(restoredProfile),{headless:true});const other=await open(restored);await seed(other, saved);
  expect((await get(other,2)).status).toBe('want');expect((await get(other,0)).status).toBe('untracked');
  // 显式选择自己的原作品，恢复独立证明资格；不会自动改写X原状态。
  await bind(other,0,0);expect((await get(other,2)).group.count).toBe(3);expect((await get(other,0)).status).toBe('want');
  expect((await exported(other)).movieStates.find((row:any)=>row.key===siteMovieKey(refs[2]))).toMatchObject({status:'viewed',isFavorite:true});
  await writeFile(info.outputPath('safe-result.json'),JSON.stringify({synthetic:true,fixedSeedNotRecursive:true,rootWriteRetainsCurrentRelation:true,backup5:true,selfTargetRestoresProof:true},null,2));
 }finally{await context.close();await restored?.close();await rm(profile,{recursive:true,force:true});await rm(restoredProfile,{recursive:true,force:true});}
});
test('an attachment added during token hashing invalidates a write and a failed second root write rolls back',async({},info)=>{
 const profile=info.outputPath('profile');const context=await launchExtensionContext(options(profile),{headless:true});
 try{
  const page=await open(context);await seed(page, fixture());
  const current=await get(page,0);const worker=context.serviceWorkers()[0]??await context.waitForEvent('serviceworker');
  await worker.evaluate(({ref,target})=>{
   const original=crypto.subtle.digest.bind(crypto.subtle);let armed=true;
   Object.assign(globalThis,{restoreBindingProbe:()=>{crypto.subtle.digest=original;}});
   crypto.subtle.digest=async(...args)=>{const result=await original(...args);if(armed){armed=false;
    const db=await new Promise<IDBDatabase>((resolve,reject)=>{const r=indexedDB.open('javdb_multisite_v1');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
    const tx=db.transaction('movieStates','readwrite');const store=tx.objectStore('movieStates');const get=store.get(JSON.stringify(['site',1,ref.siteId,ref.kind,ref.externalId]));
    get.onsuccess=()=>store.put({...get.result,sourceTarget:target,bindingRevision:1});await new Promise<void>((resolve,reject)=>{tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);});db.close();
   }return result;};
  },{ref:refs[2],target:refs[0]});
  try{expect((await send(page,{type:'SITE_MOVIE:SET_STATUS',ref:refs[0],status:'want',expectedBindingRevision:0,...sourceWriteExpectation(current)})).success).toBe(false);}
  finally{await worker.evaluate(()=>(globalThis as typeof globalThis&{restoreBindingProbe():void}).restoreBindingProbe());}
  const attached=await get(page,2);expect(attached.group.count).toBe(3);
  const before=await exported(page);
  await worker.evaluate(()=>{const original=IDBObjectStore.prototype.put;let writes=0;Object.assign(globalThis,{restoreBindingPut:()=>{IDBObjectStore.prototype.put=original;}});IDBObjectStore.prototype.put=function(...args){if(this.name==='movieStates'&&++writes===2)throw new DOMException('Synthetic failure','QuotaExceededError');return original.apply(this,args);};});
  try{expect((await send(page,{type:'SITE_MOVIE:SET_STATUS',ref:refs[2],status:'want',expectedBindingRevision:1,...sourceWriteExpectation(attached)})).success).toBe(false);}
  finally{await worker.evaluate(()=>(globalThis as typeof globalThis&{restoreBindingPut():void}).restoreBindingPut());}
  expect((await exported(page)).movieStates).toEqual(before.movieStates);
  await writeFile(info.outputPath('safe-result.json'),JSON.stringify({synthetic:true,lateAttachmentRejected:true,rootSecondWriteRollback:true,originalAttachmentChoicesPreserved:true},null,2));
 }finally{await context.close();await rm(profile,{recursive:true,force:true});}
});
test('upgrades an existing version5 database by adding the reverse source index without rewriting rows',async({},info)=>{
 const profile=info.outputPath('profile');const context=await launchExtensionContext(options(profile),{headless:true});
 try{
  const worker=context.serviceWorkers()[0]??await context.waitForEvent('serviceworker');const input=fixture();
  await worker.evaluate(async input=>{
   const db=await new Promise<IDBDatabase>((resolve,reject)=>{const request=indexedDB.open('javdb_multisite_v1',5);request.onupgradeneeded=()=>{for(const name of ['sourceHeads','sourceObservations','sourceSubscriptions','sourceWorks','movieStates']){const store=request.result.createObjectStore(name,{keyPath:'key'});if(name==='sourceHeads'){store.createIndex('by-ref',['ref.siteId','ref.kind','ref.externalId']);store.createIndex('by-identity-code',['identity.scheme','identity.code']);}if(name==='sourceObservations')store.createIndex('by-head','headKey');if(name==='movieStates')store.createIndex('by-legacy','legacyRecordId');}};request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
   const tx=db.transaction(['sourceHeads','sourceObservations','movieStates'],'readwrite');for(const row of input.sourceHeads)tx.objectStore('sourceHeads').put(row);for(const row of input.sourceObservations)tx.objectStore('sourceObservations').put(row);for(const row of input.movieStates)tx.objectStore('movieStates').put(row);await new Promise<void>((resolve,reject)=>{tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);});db.close();
  },input);
  const page=await open(context);const after=await exported(page);expect(after.sourceHeads).toEqual(input.sourceHeads.sort((a,b)=>a.key<b.key?-1:1));expect(after.sourceObservations).toHaveLength(input.sourceObservations.length);expect(after.movieStates).toEqual(input.movieStates.sort((a,b)=>a.key<b.key?-1:1));
  const schema=await worker.evaluate(async()=>{const db=await new Promise<IDBDatabase>(resolve=>{const request=indexedDB.open('javdb_multisite_v1');request.onsuccess=()=>resolve(request.result);});const result={version:db.version,indexes:[...db.transaction('movieStates','readonly').objectStore('movieStates').indexNames]};db.close();return result;});expect(schema).toEqual({version:8,indexes:['by-legacy','by-source-target']}); // 11-23 提交 7e25388dd 把站点新库升到 8；:86 那个 5 是夹具自己建库传的版本，索引集合 v6 之后没再变，都保留
  await writeFile(info.outputPath('safe-result.json'),JSON.stringify({v5To6:true,existingRowsPreserved:true,newGenericIndex:true},null,2));
 }finally{await context.close();await rm(profile,{recursive:true,force:true});}
});
