/** @file sourceMovieCapture.spec.ts @description 来源资料真实IDB升级、历史、原子失败和重启 @module tests/extension-e2e */
import { test, expect, type BrowserContext, type Worker } from '@playwright/test';
import path from 'node:path';
import { launchExtensionContext, resolveExtensionHarnessOptions, seedExtensionStorage, suppressReleaseAnnouncementForTest } from '../../scripts/extensionHarness';
const ref = { siteId:'javbus',kind:'movie',externalId:'ABC-001' };
const detail = '<!doctype html><html><body><div class="container"><h3>ABC-001 Complete fixture title</h3><div class="movie"><a class="bigImage"><img src="/cover.jpg"></a><div class="info"><p><span class="header">ID:</span> ABC-001</p></div></div></div></body></html>';
const list = '<!doctype html><html><body><div id="waterfall"><div class="item"><a class="movie-box" href="/ABC-001"><div class="photo-info"><date>ABC-001</date></div><div class="photo-frame"><img title="Short…"></div></a></div></div></body></html>';
function options(profile:string) {return resolveExtensionHarnessOptions({...process.env,JAVDB_EXTENSION_PROFILE:path.resolve(profile),JAVDB_EXTENSION_USE_CHROME_DATA:'0'},process.cwd());}
async function fixture(context:BrowserContext) {
  await context.route('https://www.javbus.com/**',route => {
    if(new URL(route.request().url()).pathname==='/cover.jpg') return route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="120" height="160"><rect width="120" height="160" fill="#ddd"/></svg>'});
    return route.fulfill({contentType:'text/html; charset=utf-8',body:new URL(route.request().url()).pathname==='/'?list:detail});
  });
}
async function records(worker:Worker) {
  return worker.evaluate(async()=>{
    const db=await new Promise<IDBDatabase>((resolve,reject)=>{const r=indexedDB.open('javdb_multisite_v1');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
    try {
      const tx=db.transaction(['movieStates','sourceHeads','sourceObservations'],'readonly');
      const read=(name:string)=>new Promise<any[]>((resolve,reject)=>{const r=tx.objectStore(name).getAll();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
      const [states,heads,observations]=await Promise.all(['movieStates','sourceHeads','sourceObservations'].map(read));
      return {version:db.version,states,heads,observations};
    } finally {db.close();}
  });
}
test('source capture upgrades only the new database, preserves status and complete fields, records changes and survives restart',async({},info)=>{
  const config=options(info.outputPath('profile'));let context=await launchExtensionContext(config,{headless:true});
  try {
    await suppressReleaseAnnouncementForTest(context);await fixture(context);
    await seedExtensionStorage(context,{settings:{userExperience:{enableSourceInfoPanel:true}}}); // 2026-11-22 面板默认关；本文件断言面板注入/采集，显式开
    let worker=context.serviceWorkers()[0]??await context.waitForEvent('serviceworker');
    // Seed the previous unreleased local-state schema before any new-site page opens it.
    await worker.evaluate(async ref=>{
      const db=await new Promise<IDBDatabase>((resolve,reject)=>{const r=indexedDB.open('javdb_multisite_v1',1);r.onupgradeneeded=()=>r.result.createObjectStore('movieStates',{keyPath:'key'});r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
      const tx=db.transaction('movieStates','readwrite');
      tx.objectStore('movieStates').put({key:JSON.stringify(['site',1,ref.siteId,ref.kind,ref.externalId]),schemaVersion:1,ref,status:'want',updatedAt:1,bindingRevision:0});
      await new Promise<void>((resolve,reject)=>{tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error);});db.close();
    },ref);
    let page=await context.newPage();await page.goto('https://www.javbus.com/ABC-001');
    await expect(page.locator('[data-site-movie-source]')).toContainText('已保存');
    await expect(page.locator('[data-site-movie-status] button[data-status="want"]')).toHaveAttribute('aria-pressed','true');
    // 11-23 提交 7e25388dd 把站点新库升到 8，用例停在写它那天
    let data=await records(worker);expect(data.version).toBe(8);expect(data.observations).toHaveLength(1);expect(data.states[0].status).toBe('want');
    await page.reload();await expect(page.locator('[data-site-movie-source]')).toContainText('已保存');expect((await records(worker)).observations).toHaveLength(1);
    await page.goto('https://www.javbus.com/');
    await expect.poll(async()=>(await records(worker)).observations.length).toBe(2);
    data=await records(worker);expect(data.heads[0].fields.title).toEqual({value:'Complete fixture title',coverage:'complete'});expect(data.heads[0].fields.coverUrl.value).toBe('https://www.javbus.com/cover.jpg');
    expect(data.observations[1].input.fields.title).toEqual({value:'Short…',coverage:'partial'});
    await page.goto('https://www.javbus.com/ABC-001');await expect.poll(async()=>(await records(worker)).observations.length).toBe(3);
    await page.locator('h3').evaluate(el=>{el.textContent='ABC-001 Updated fixture title';});await expect.poll(async()=>(await records(worker)).observations.length).toBe(4);
    await page.locator('h3').evaluate(el=>{el.textContent='ABC-001 Complete fixture title';});await expect.poll(async()=>(await records(worker)).observations.length).toBe(5);
    data=await records(worker);expect(data.observations.map(row=>row.revision)).toEqual([1,2,3,4,5]);expect(data.states[0]).toMatchObject({status:'want',updatedAt:1});
    await context.close();context=await launchExtensionContext(config,{headless:true});await fixture(context);
    page=await context.newPage();await page.goto('https://www.javbus.com/ABC-001');await expect(page.locator('[data-site-movie-source]')).toContainText('Complete fixture title');
    worker=context.serviceWorkers()[0]??await context.waitForEvent('serviceworker');expect((await records(worker)).observations).toHaveLength(5);
    const databases=await worker.evaluate(()=>indexedDB.databases());expect(databases).toContainEqual({name:'javdb_v1',version:14});
    await page.locator('[data-site-movie-source] summary').click();await page.screenshot({path:info.outputPath('source-details.png'),fullPage:true});
  } finally {await context.close();}
});
test('a failed source-head write rolls back its new observation and permits explicit retry',async({},info)=>{
  const context=await launchExtensionContext(options(info.outputPath('profile')),{headless:true});
  try {
    await suppressReleaseAnnouncementForTest(context);await fixture(context);
    await seedExtensionStorage(context,{settings:{userExperience:{enableSourceInfoPanel:true}}}); // 2026-11-22 面板默认关；显式开
    const page=await context.newPage();await page.goto('https://www.javbus.com/ABC-001');await expect(page.locator('[data-site-movie-source]')).toContainText('已保存');
    const worker=context.serviceWorkers()[0]??await context.waitForEvent('serviceworker');const before=await records(worker);
    await worker.evaluate(()=>{
      const original=IDBObjectStore.prototype.put;Object.assign(globalThis,{restoreSourcePut:()=>{IDBObjectStore.prototype.put=original;}});
      IDBObjectStore.prototype.put=function(...args:Parameters<IDBObjectStore['put']>) {if(this.name==='sourceHeads') throw new DOMException('synthetic failure','QuotaExceededError');return original.apply(this,args);};
    });
    await page.locator('h3').evaluate(el=>{el.textContent='ABC-001 New fixture title';});await expect(page.locator('[data-site-movie-source]')).toContainText('保存失败');
    expect(await records(worker)).toEqual(before);
    await worker.evaluate(()=>{(globalThis as typeof globalThis & {restoreSourcePut:()=>void}).restoreSourcePut();});
    await page.locator('[data-site-movie-source] summary').click();await page.getByRole('button',{name:'重试保存资料'}).click();
    await expect(page.locator('[data-site-movie-source]')).toContainText('New fixture title');expect((await records(worker)).observations).toHaveLength(2);
  } finally {await context.close();}
});

test('both site entrypoints save typed metadata without adding duplicate JavDB status controls',async({},info)=>{
  const context=await launchExtensionContext(options(info.outputPath('profile')),{headless:true});
  try {
    await suppressReleaseAnnouncementForTest(context);
    await seedExtensionStorage(context,{settings:{userExperience:{enableSourceInfoPanel:true,enableVisitRecordingDetail:false}}}); // 2026-11-22 面板默认关，本文件断言双站面板注入所以显式开；另预置关闭「进入详情页即录入已浏览」——该行为自 11-16 65987d0c7 默认开，会在站点状态库写下一行 browsed，会把本条要验的「双站保存类型化资料不该写状态行」撞红。门控是 11-18 b02beb527 才接上的（installers/index.ts:56 + basicParityGates.ts:29-32），11-16~11-18 那两天没有可关的旋钮；只能关这个子开关，关主开关会连来源资料采集一起停掉（实测不可用）。顺带：那行偶发带 categories 只是该写请求时机的差异，不是第二条写通道
    const row=(label:string,value:string)=>`<div class="panel-block"><strong>${label}</strong><span class="value">${value}</span></div>`;
    const dbDetail=`<!doctype html><html><head><meta charset="utf-8"></head><body><h2 class="title is-4"><strong>ABC-001</strong><span class="current-title">JavDB fixture title</span></h2><div class="movie-panel-info">${row('Released Date:','2024-02-29')+row('Duration:','120 minute(s)')+row('Maker:','<a href="/makers/same?f=download">Same studio</a>')+row('Actor(s):','<a href="/actors/same">Same actor</a>')+row('Tags:','<a href="/tags?c2=14">Category A</a><a href="/tags?c4=14">Category B</a>')}</div></body></html>`;
    const busDetail=detail.replace('</div></div></div></body>','<p><span class="header">發行日期:</span>2024-02-29</p><p><span class="header">長度:</span>120分鐘</p><p><span class="header">製作商:</span><a href="/studio/same">Same studio</a></p><p class="header">類別:</p><p><a href="/genre/14">Category A</a></p><div class="star-box"><a href="/star/same">Same actor</a></div></div></div></div></body>');
    await context.route('https://javdb.com/**',route=>route.fulfill({contentType:'text/html; charset=utf-8',body:dbDetail}));
    await context.route('https://www.javbus.com/**',route=>route.fulfill({contentType:'text/html; charset=utf-8',body:busDetail}));
    const worker=context.serviceWorkers()[0]??await context.waitForEvent('serviceworker');
    const {readExtensionId,extensionPageUrl}=await import('../../scripts/extensionHarness');
    const popup=await context.newPage();await popup.goto(extensionPageUrl(await readExtensionId(context),'popup/popup.html'));
    const old={id:'ABC-001',videoCode:'ABC-001',title:'Existing record',status:'viewed',notes:'Keep this note',tags:['synthetic'],createdAt:1,updatedAt:2};
    const put=await popup.evaluate(record=>new Promise(resolve=>chrome.runtime.sendMessage({type:'DB:VIEWED_PUT',payload:{record}},resolve)),old);
    expect(put).toMatchObject({success:true});
    const dbPage=await context.newPage();await dbPage.goto('https://javdb.com/v/Opaque');
    const dbPanel=dbPage.locator('[data-site-movie-source]');
    await expect(dbPanel).toContainText('已保存');await dbPanel.locator('summary').click();
    await expect(dbPanel).toContainText('2024-02-29');await expect(dbPanel).toContainText('120 分钟');await expect(dbPanel).toContainText('Same studio');
    await expect(dbPage.locator('[data-site-movie-status]')).toHaveCount(0);
    const busPage=await context.newPage();await busPage.goto('https://www.javbus.com/ABC-001');
    await expect(busPage.locator('[data-site-movie-source]')).toContainText('已保存');
    let data=await records(worker);
    // 11-23 提交 7e25388dd 把站点新库升到 8，用例停在写它那天
    expect(data.version).toBe(8);expect(data.heads).toHaveLength(2);
    const heads=Object.fromEntries(data.heads.map(head=>[head.ref.siteId,head]));
    for(const site of ['javdb','javbus']){
      expect(heads[site].fields.releaseDate.value).toBe('2024-02-29');
      expect(heads[site].fields.durationMinutes.value).toBe(120);
      expect(heads[site].fields.makers.value[0].ref).toEqual({siteId:site,kind:'maker',externalId:'same'});
      expect(heads[site].fields.actors.value[0].ref.siteId).toBe(site);
    }
    expect(heads.javdb.fields.genres.value.map((entity:any)=>entity.ref.externalId)).toEqual(['["c2","14"]','["c4","14"]']);
    expect(heads.javbus.fields.genres.value[0].ref.externalId).toBe('14');
    await dbPage.locator('.current-title').evaluate(el=>{el.textContent='Updated JavDB fixture title';});
    await expect(dbPanel).toContainText('Updated JavDB fixture title');
    data=await records(worker);expect(data.heads.find(head=>head.ref.siteId==='javbus').revision).toBe(heads.javbus.revision);
    await dbPage.reload();await expect(dbPanel).toContainText('已保存');
    const saved=await popup.evaluate(()=>new Promise(resolve=>chrome.runtime.sendMessage({type:'DB:VIEWED_GET',payload:{id:'ABC-001'}},resolve)));
    expect(saved).toMatchObject({record:{status:'viewed',notes:'Keep this note',tags:['synthetic']}});
    expect((await records(worker)).states).toHaveLength(0);
    expect(await worker.evaluate(()=>indexedDB.databases())).toContainEqual({name:'javdb_v1',version:14});
    await dbPanel.locator('summary').click();await dbPage.screenshot({path:info.outputPath('dual-site-source.png'),fullPage:true});
  } finally {await context.close();}
});
