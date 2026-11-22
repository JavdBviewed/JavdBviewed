/** Actual MV3 capture, latest evidence, rollback and backup; all source content is synthetic. */
import { test, expect, type BrowserContext, type Page, type Worker } from '@playwright/test';
import { rm, writeFile } from 'node:fs/promises';
import { launchExtensionContext, suppressReleaseAnnouncementForTest, readExtensionId, extensionPageUrl, seedExtensionStorage } from '../../scripts/extensionHarness';
import { options, send, exported, fixtureProxy } from './helpers/sourceSubscriptionFixture';
import { advanceSourceMovie } from '../../apps/extension/src/features/workMetadata/sourceMovieModel';
import { sourceMovieKey } from '../../apps/extension/src/shared/protocols/sourceMovie';
const ref = { siteId: 'javbus', kind: 'movie' as const, externalId: 'ABC-001' };
const key = sourceMovieKey({ ref, localeHint: 'und' });
const data = (value: string) => `var gid = 123; var uc = ${value}; var img = 'https://www.javbus.com/cover.jpg';`;
const detail = `<!doctype html><html><body><div class="container"><h3>ABC-001 Synthetic classification</h3><div class="movie"><a class="bigImage"><img src="/cover.jpg"></a><div class="info"><p><span class="header">ID:</span> ABC-001</p></div></div></div><script id="movie-data">${data('0')}</script></body></html>`;
const list = '<!doctype html><html><body><div id="waterfall"><div class="item"><a class="movie-box" href="/ABC-001"><div class="photo-info"><date>ABC-001</date></div><div class="photo-frame"><img title="Short synthetic title"></div></a></div></div></body></html>';
async function routes(context: BrowserContext) {
  await context.route(/^https?:\/\//, route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'https://www.javbus.com' || !['/','/ABC-001'].includes(url.pathname)) return route.abort();
    return route.fulfill({ contentType: 'text/html', body: url.pathname === '/' ? list : detail });
  });
}
async function panel(context: BrowserContext) {
  const page = await context.newPage();await page.goto(extensionPageUrl(await readExtensionId(context),'dashboard/dashboard.html')+'#tab-sources');
  await expect(page.locator('[data-source-library-page]')).toBeVisible();return page;
}
async function read(page: Page) { const result=await send(page,{type:'SOURCE_MOVIE:GET',key});expect(result.success,result.error).toBe(true);return result; }
async function script(page: Page, value: string) { await page.locator('#movie-data').evaluate((el,text)=>{el.textContent=text;},data(value)); }
async function failHead(worker: Worker, enabled: boolean) {
  await worker.evaluate(enabled=>{
    if (!enabled) { (globalThis as any).restoreIdentityHead();delete (globalThis as any).restoreIdentityHead;return; }
    const put=IDBObjectStore.prototype.put;
    (globalThis as any).restoreIdentityHead=()=>{IDBObjectStore.prototype.put=put;};
    IDBObjectStore.prototype.put=function(...args:Parameters<IDBObjectStore['put']>) { if(this.name==='sourceHeads')throw new DOMException('Synthetic failure','QuotaExceededError');return put.apply(this,args); };
  },enabled);
}
test('captures current-work evidence, tracks P→Q→P, preserves it across partial pages and restores unknown faithfully',async({},info)=>{
  const a=info.outputPath('profile-a'),b=info.outputPath('profile-b');const proxy=await fixtureProxy((_url,response)=>response.writeHead(404).end());
  let context=await launchExtensionContext(options(a),{headless:true,extraArgs:[`--proxy-server=${proxy.proxy}`]});
  try {
    await routes(context);await suppressReleaseAnnouncementForTest(context);
    await seedExtensionStorage(context,{settings:{userExperience:{enableSourceInfoPanel:true}}}); // 2026-11-22 面板默认关；本测试全程断言面板注入/重试，显式开
    const page=await context.newPage();await page.goto('https://www.javbus.com/ABC-001');await expect(page.locator('[data-site-movie-source]')).toContainText('已保存');
    let dashboard=await panel(context);
    await dashboard.getByRole('button',{name:'ABC-001 · Synthetic classification',exact:true}).click();
    await expect(dashboard.getByLabel('跨站识别依据')).toContainText('已确认此来源的影片分类：有码');
    expect(await read(dashboard)).toMatchObject({head:{revision:1,identity:{facts:[{name:'javbus.uc',value:'0'}]}},identity:{status:'proven',edition:'catalog-censored'}});
    await page.reload();await expect(page.locator('[data-site-movie-source]')).toContainText('已保存');expect((await read(dashboard)).head.revision).toBe(1);
    await script(page,'1');await expect.poll(async()=>(await read(dashboard)).head.revision).toBe(2);expect((await read(dashboard)).identity.edition).toBe('catalog-uncensored');
    await script(page,'0');await expect.poll(async()=>(await read(dashboard)).head.revision).toBe(3);
    await page.goto('https://www.javbus.com/');await expect.poll(async()=>(await read(dashboard)).head.revision).toBe(4);
    expect((await read(dashboard)).identity.status).toBe('proven');
    await page.goto('https://www.javbus.com/ABC-001');await expect.poll(async()=>(await read(dashboard)).head.revision).toBe(5);
    const worker=context.serviceWorkers()[0]??await context.waitForEvent('serviceworker');const before=await exported(dashboard);
    await failHead(worker,true);
    try { await script(page,'1');await expect(page.locator('[data-site-movie-source]')).toContainText('保存失败');expect((await exported(dashboard)).sourceObservations).toEqual(before.sourceObservations);expect((await read(dashboard)).identity.edition).toBe('catalog-censored'); }
    finally { await failHead(worker,false); }
    await page.locator('[data-site-movie-source] summary').click();
    await page.locator('[data-site-movie-source]').getByRole('button',{name:'重试保存资料'}).click();await expect.poll(async()=>(await read(dashboard)).head.revision).toBe(6);
    await page.locator('#movie-data').evaluate(el=>el.remove());await expect.poll(async()=>(await read(dashboard)).head.revision).toBe(7);
    expect((await read(dashboard)).identity.status).toBe('unknown');expect((await read(dashboard)).head.fields.code.value).toBe('ABC-001');
    await dashboard.reload();await dashboard.getByRole('button',{name:'ABC-001 · Synthetic classification',exact:true}).click();
    await expect(dashboard.getByLabel('跨站识别依据')).toContainText('当前信息不足');
    await dashboard.setViewportSize({width:390,height:844});expect(await dashboard.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await dashboard.screenshot({path:info.outputPath('identity-mobile.png'),fullPage:true});
    const backup=await exported(dashboard);expect(backup.version).toBe(6);expect(backup.sourceObservations).toHaveLength(7);expect(backup.sourceHeads[0].identity.facts).toEqual([]);
    await context.close();context=await launchExtensionContext(options(b),{headless:true,extraArgs:[`--proxy-server=${proxy.proxy}`]});await routes(context);await suppressReleaseAnnouncementForTest(context);dashboard=await panel(context);
    const imported=await send(dashboard,{type:'SOURCE_BACKUP:IMPORT',text:JSON.stringify(backup)});expect(imported.success,imported.error).toBe(true);
    expect((await read(dashboard)).identity.status).toBe('unknown');const restored=await exported(dashboard);expect(restored.sourceHeads).toEqual(backup.sourceHeads);expect(restored.sourceObservations).toEqual(backup.sourceObservations);
    const futureRef={...ref,siteId:'future-site'};
    const futureInput={ref:futureRef,sourceUrl:'https://future.example/ABC-001',localeHint:'und',fields:{code:{value:'ABC-001',coverage:'complete' as const}},identity:{scheme:'av-catalog',code:'ABC-001',facts:[{name:'future.edition',value:'original'}]}};
    const futureHead=advanceSourceMovie(undefined,futureInput,1)!;
    const futureBackup={format:'javdb-source-library',version:3,exportedAt:1,movieStates:[],sourceHeads:[futureHead],sourceObservations:[{key:[futureHead.key,1],headKey:futureHead.key,revision:1,observedAt:1,input:futureInput}],sourceSubscriptions:[],sourceWorks:[]};
    expect((await send(dashboard,{type:'SOURCE_BACKUP:IMPORT',text:JSON.stringify({...futureBackup,version:2})})).success).toBe(false);
    expect((await exported(dashboard)).sourceHeads).toHaveLength(1);
    expect((await send(dashboard,{type:'SOURCE_BACKUP:IMPORT',text:JSON.stringify(futureBackup)})).success).toBe(true);
    const unknown=await send(dashboard,{type:'SOURCE_MOVIE:GET',key:futureHead.key});expect(unknown.identity.status).toBe('unknown');expect(unknown.head.identity).toEqual(futureInput.identity);
    await writeFile(info.outputPath('safe-result.json'),JSON.stringify({capturedThroughContent:true,identityRevisions:7,partialPreserved:true,unknownReplacedOldProof:true,transactionRollback:true,newProfileBackupRestored:true,unknownSiteFactsPreserved:true,legacyFormatNewFactsRejected:true}));
  }finally{await context.close();await Promise.all([rm(a,{recursive:true,force:true}),rm(b,{recursive:true,force:true})]);proxy.close();}
});
