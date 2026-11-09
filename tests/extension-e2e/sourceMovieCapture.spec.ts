/** @file sourceMovieCapture.spec.ts @description 来源资料真实IDB升级、历史、原子失败和重启 @module tests/extension-e2e */
import { test, expect, type BrowserContext, type Worker } from '@playwright/test';
import path from 'node:path';
import { launchExtensionContext, resolveExtensionHarnessOptions, suppressReleaseAnnouncementForTest } from '../../scripts/extensionHarness';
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
    let data=await records(worker);expect(data.version).toBe(2);expect(data.observations).toHaveLength(1);expect(data.states[0].status).toBe('want');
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
