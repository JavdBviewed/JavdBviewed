/** 合成profile装配的真实Chromium/IDB验证；不能算JavDB/MissAV真实身份验收。 */
import {test,expect,type Worker,type Page} from '@playwright/test';
import {build} from 'vite';
import {rm,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {launchExtensionContext,suppressReleaseAnnouncementForTest,readExtensionId,extensionPageUrl} from '../../scripts/extensionHarness';
import {options,send} from './helpers/sourceSubscriptionFixture';
import type * as Harness from './helpers/automaticLegacyHarness';
import {sourceWriteExpectation,type SiteMovieRequest} from '../../apps/extension/src/shared/protocols/siteMovie';
declare global {var AutomaticLegacyHarness:typeof Harness;}
let bundle='';
test.beforeAll(async()=>{
 const output=await build({configFile:false,logLevel:'error',define:{'process.env.NODE_ENV':'"test"'},build:{write:false,minify:false,lib:{entry:resolve('tests/extension-e2e/helpers/automaticLegacyHarness.ts'),formats:['iife'],name:'AutomaticLegacyHarness'}}});
 const item=(Array.isArray(output)?output[0]:output);if('output' in item){const chunk=item.output.find(part=>part.type==='chunk');if(chunk?.type==='chunk')bundle=chunk.code;}
 if(!bundle)throw new Error('Missing harness bundle');
});
const ref={siteId:'javbus',kind:'movie' as const,externalId:'ABC-001'};
const legacy={id:'old-synthetic',title:'Synthetic legacy',videoCode:'ABC-001',javdbUrl:'https://javdb.com/v/AbC123',status:'viewed',isFavorite:true,listIds:['local'],userNotes:'Keep synthetic note',mediaStateOverrides:{realWatched:true},createdAt:1,updatedAt:2};
async function call(worker:Worker,request:SiteMovieRequest){return worker.evaluate(request=>AutomaticLegacyHarness.service.execute(request),request);}
async function view(worker:Worker){return (await call(worker,{type:'SITE_MOVIE:GET',ref})).movie!;}
async function put(page:Page,record:Record<string,unknown>){expect((await send(page,{type:'DB:VIEWED_PUT',payload:{record}})).success).toBe(true);}
async function old(page:Page){return (await send(page,{type:'DB:VIEWED_GET',payload:{id:legacy.id}})).record;}
async function run(info:{outputPath(name:string):string},body:(worker:Worker,page:Page)=>Promise<void>){
 const profile=info.outputPath('profile');const context=await launchExtensionContext(options(profile),{headless:true});
 try{
  await context.route(/^https?:\/\//,route=>route.abort());await suppressReleaseAnnouncementForTest(context);
  const page=await context.newPage();await page.goto(extensionPageUrl(await readExtensionId(context),'dashboard/dashboard.html')+'#tab-records');await expect(page.locator('.records-page')).toBeVisible({ timeout: 30_000 });
  await put(page,legacy);expect((await send(page,{type:'DB:LISTS_PUT',payload:{record:{id:'local',name:'Synthetic list',type:'local',source:'local',createdAt:1,updatedAt:1}}})).success).toBe(true);
  const worker=context.serviceWorkers()[0]??await context.waitForEvent('serviceworker');
  await worker.evaluate(code=>{(0,eval)(code);},bundle);await worker.evaluate(()=>AutomaticLegacyHarness.seed());
  await body(worker,page);
 }finally{await context.close();await rm(profile,{recursive:true,force:true});}
}
test('shares legacy state through real services, keeps original choices, and respects explicit unlink and rebind',async({},info)=>{
 await run(info,async(worker,page)=>{
  const original=await worker.evaluate(()=>AutomaticLegacyHarness.states());
  const initial=await view(worker);expect(initial).toMatchObject({status:'viewed',authority:{kind:'legacy',via:'proven-identity'},group:{count:3},media:{state:'ready',realWatched:true},shared:{userNotes:legacy.userNotes}});
  // 11-12 提交 3f00fdf2c 只放宽纯来源侧缺 token 的写入；旧记录桥接这一侧仍必须核对展示组 token，缺 token 必须被拒且不留副作用。
  await expect(call(worker,{type:'SITE_MOVIE:SET_STATUS',ref,status:'want',expectedBindingRevision:0,expectedSourceRecordId:legacy.id})).rejects.toThrow('作品来源或状态已变化');
  expect(await old(page)).toMatchObject({status:'viewed',isFavorite:true,listIds:legacy.listIds,userNotes:legacy.userNotes});
  expect(await worker.evaluate(()=>AutomaticLegacyHarness.states())).toEqual(original);
  for(const request of [{type:'SITE_MOVIE:SET_STATUS',status:'want'},{type:'SITE_MOVIE:SET_FAVORITE',isFavorite:false},{type:'SITE_MOVIE:SET_LIST',listId:'local',included:false}] as const){
   const current=await view(worker);await call(worker,{...request,ref,expectedBindingRevision:0,...sourceWriteExpectation(current)});
  }
  expect(await old(page)).toMatchObject({status:'want',isFavorite:false,listIds:[],userNotes:legacy.userNotes});expect(await worker.evaluate(()=>AutomaticLegacyHarness.states())).toEqual(original);
  const attached={siteId:'missav',kind:'movie' as const,externalId:'other'};
  await call(worker,{type:'SITE_MOVIE:SET_STATUS',ref:attached,status:'browsed',expectedBindingRevision:0});
  await call(worker,{type:'SITE_MOVIE:BIND',ref:attached,legacyRecordId:legacy.id,expectedBindingRevision:0});
  expect((await view(worker)).group?.count).toBe(3);expect((await call(worker,{type:'SITE_MOVIE:GET',ref:attached})).movie?.status).toBe('want');
  const current=await view(worker);await call(worker,{type:'SITE_MOVIE:UNBIND',ref,expectedBindingRevision:0,...sourceWriteExpectation(current)});
  expect(await view(worker)).toMatchObject({status:'browsed',bindingRevision:1,authority:{kind:'local'}});
  await expect(call(worker,{type:'SITE_MOVIE:SET_STATUS',ref,status:'viewed',expectedBindingRevision:0,...sourceWriteExpectation(current)})).rejects.toThrow();
  await call(worker,{type:'SITE_MOVIE:UNBIND',ref:attached,expectedBindingRevision:1});expect((await call(worker,{type:'SITE_MOVIE:GET',ref:attached})).movie?.status).toBe('browsed');
  await writeFile(info.outputPath('safe-result.json'),JSON.stringify({syntheticProfile:true,realIndexedDB:true,bridgeWriteWithoutTokenRejected:true,rejectedWriteLeftOldRecordUntouched:true,sharedDimensions:3,sourceChoicesUnchanged:true,manualAttachmentDoesNotSplitGroup:true,unlinkRestoresOriginal:true},null,2));
 });
});
for(const change of ['duplicate','tombstone','url','other-member'] as const)test(`rejects concurrent old-store ${change} inside the write transaction`,async({},info)=>{
 await run(info,async(worker,page)=>{
  const current=await view(worker);
  await worker.evaluate(({change,legacy})=>{
   const original=IDBObjectStore.prototype.openCursor;let armed=true;
   Object.assign(globalThis,{restoreLegacyProbe:()=>{IDBObjectStore.prototype.openCursor=original;}});
   IDBObjectStore.prototype.openCursor=function(...args){const request=original.apply(this,args);const store=this;
    if(this.name==='viewedRecords'&&this.transaction.mode==='readonly'&&armed)request.addEventListener('success',()=>{
     if(request.result||!armed)return;armed=false;
     const tx=store.transaction.db.transaction('viewedRecords','readwrite');
     const record=change==='duplicate'?{...legacy,id:'duplicate'}:change==='tombstone'?{...legacy,deletedAt:9}:change==='url'?{...legacy,javdbUrl:'https://javdb.com/v/Moved'}:{...legacy,id:'other',javdbUrl:'https://javdb.com/v/Second'};
     tx.objectStore('viewedRecords').put(record);
    });return request;};
  },{change,legacy});
  try{await expect(call(worker,{type:'SITE_MOVIE:SET_STATUS',ref,status:'want',expectedBindingRevision:0,...sourceWriteExpectation(current)})).rejects.toThrow();}
  finally{await worker.evaluate(()=>{(globalThis as typeof globalThis&{restoreLegacyProbe():void}).restoreLegacyProbe();});}
  expect((await old(page)).status).toBe('viewed');expect((await worker.evaluate(()=>AutomaticLegacyHarness.states())).every(row=>row.status==='browsed')).toBe(true);
  await writeFile(info.outputPath('safe-result.json'),JSON.stringify({syntheticProfile:true,concurrentChange:change,rejected:true,oldStatusUnchanged:true,sourceChoicesUnchanged:true},null,2));
 });
});
