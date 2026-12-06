/**
 * @file siteFieldComparisonRecords.spec.ts
 * @description 番号库页底部那块各站对照（真 MV3 + 真 IndexedDB + 合成资料）：
 *              Dashboard 顶层点一次查询读得出各站取值；同一条链在原站内容页仍然一条都读不到。
 *              同轮给出查询一次的实测耗时、消息条数与并排几何，以及切走切回、重复查询的重发情况。
 *              读数只取文字、属性与矩形，不看像素、不截图。
 * @module tests/extension-e2e
 *
 * 为什么要有这条（12-07）：上一版把这块接在原站详情页的折叠区上，真浏览器实测第一条消息就被
 * 发送方挡下；换到 Dashboard 侧之后"读得到"这件事必须有一条真浏览器读数钉住，而不是只靠用例替身。
 * 内容页那一侧的对照读数用 `chrome.scripting.executeScript`（ISOLATED world，与 `crosslineLoginPrompt.spec.ts`
 * 同一手法）从原站标签页里发同一条消息，拿后台原话——不新增任何界面或消息。
 */
import { test, expect, type BrowserContext, type Page, type Worker } from '@playwright/test';
import path from 'node:path';
import { rm, writeFile } from 'node:fs/promises';
import { launchExtensionContext, resolveExtensionHarnessOptions, readExtensionId, extensionPageUrl, seedExtensionStorage, suppressReleaseAnnouncementForTest } from '../../scripts/extensionHarness';
import { sourceBackupFixture } from '../fixtures/sourceLibraryBackup';
import { advanceSourceMovie } from '../../apps/extension/src/features/workMetadata/sourceMovieModel';

const origin = 'https://www.javbus.com';
const code = 'ABC-001';
const MOUNT_ID = 'site-field-comparison';
const BLOCKED = '来源资料只能在扩展自己的界面里查看';
const options = (profile: string) => resolveExtensionHarnessOptions({ ...process.env, JAVDB_EXTENSION_PROFILE: path.resolve(profile), JAVDB_EXTENSION_USE_CHROME_DATA: '0' }, process.cwd());

async function send(page: Page, body: Record<string, unknown>): Promise<any> {
  return page.evaluate(request => new Promise((resolve, reject) => chrome.runtime.sendMessage(request, response => chrome.runtime.lastError ? reject(new Error(chrome.runtime.lastError.message)) : resolve(response))), body);
}
/** 合成站点页只为了拿到一个"原站标签页"让内容页侧发那条消息；界面本身不参与断言。 */
async function routes(context: BrowserContext) {
  await context.route(/^https?:\/\//, route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><html><head><title>Site fixture</title></head><body><div class="container"><h3>${code} Site fixture</h3></div></body></html>` });
  });
}
async function dashboard(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`${extensionPageUrl(await readExtensionId(context), 'dashboard/dashboard.html')}#tab-records`);
  await expect(page.locator('.records-page')).toBeVisible({ timeout: 30_000 });
  return page;
}
/** 后台只抄不发：把这一串读取的消息类型、检索词、发送页与顶层帧记下来。 */
async function watchMessages(worker: Worker): Promise<void> {
  await worker.evaluate(() => {
    const bag = globalThis as unknown as { sourceReadLog: Array<{ type: string; query: string; from: string; at: number; frame: number }>; sourceReadInstalled?: boolean };
    bag.sourceReadLog = [];
    // 监听器只装一次：装两次会把同一条消息抄两遍，读数就成了假的。
    if (bag.sourceReadInstalled) return;
    bag.sourceReadInstalled = true;
    chrome.runtime.onMessage.addListener((message, sender) => {
      const type = (message as { type?: unknown } | undefined)?.type;
      if (typeof type === 'string' && type.startsWith('SOURCE_MOVIE:')) {
        (globalThis as unknown as { sourceReadLog: Array<{ type: string; query: string; from: string; at: number; frame: number }> }).sourceReadLog.push({ type, query: typeof (message as { query?: unknown }).query === 'string' ? (message as { query: string }).query : '', from: sender.url ?? '', at: Math.round(performance.now()), frame: sender.frameId ?? -1 });
      }
    });
  });
}
async function readMessages(worker: Worker) {
  return worker.evaluate(() => (globalThis as unknown as { sourceReadLog: Array<{ type: string; query: string; from: string; at: number; frame: number }> }).sourceReadLog.slice());
}
/** 点一次查询，量「这一串读完成」的墙钟耗时；只等状态位翻牌，顺带回文字与并排几何。 */
async function queryOnce(page: Page): Promise<{ ms: number; state: string; text: string; cards: number; sideBySide: boolean; overflow: boolean }> {
  return page.evaluate(async mountId => {
    const block = document.getElementById(mountId)?.querySelector('[data-site-field-comparison]') as HTMLElement | null;
    const input = block?.querySelector('[data-site-field-code]') as HTMLInputElement | null;
    const button = block?.querySelector('[data-site-field-query]') as HTMLButtonElement | null;
    if (!block || !input || !button) throw new Error('番号库页上找不到各站对照的输入框或查询按钮');
    const done = new Promise<string>(resolve => {
      const observer = new MutationObserver(() => { const state = block.dataset.state; if (state === 'ready' || state === 'failed') { observer.disconnect(); resolve(state); } });
      observer.observe(block, { attributes: true, attributeFilter: ['data-state'] });
      setTimeout(() => { observer.disconnect(); resolve('timeout'); }, 25000);
    });
    // React 受控输入：走原生 setter 再派 input 事件才算一次真的键入。
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(input, 'ABC-001');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const started = performance.now();
    button.click();
    const state = await done;
    const ms = Math.round(performance.now() - started);
    const cards = Array.from(block.querySelectorAll('[data-site]'));
    const tops = cards.map(card => Math.round(card.getBoundingClientRect().top));
    const pageRoot = document.querySelector('.records-page');
    return { ms, state, text: block.textContent ?? '', cards: cards.length, sideBySide: tops.length > 1 && tops.every(top => Math.abs(top - tops[0]) <= 2), overflow: document.documentElement.scrollWidth > window.innerWidth || (pageRoot?.getBoundingClientRect().right ?? 0) > window.innerWidth + 1 };
  }, MOUNT_ID);
}
/** 只做"再点一次查询"，不计时长，用来核对消息有没有再发一遍。 */
async function queryAgain(page: Page): Promise<string> {
  return page.evaluate(async mountId => {
    const block = document.getElementById(mountId)?.querySelector('[data-site-field-comparison]') as HTMLElement | null;
    const button = block?.querySelector('[data-site-field-query]') as HTMLButtonElement | null;
    if (!block || !button) throw new Error('对照区不见了');
    button.click();
    await new Promise(resolve => setTimeout(resolve, 250));
    return block.textContent ?? '';
  }, MOUNT_ID);
}
/** 切走标签页再切回来：这块应当收起后回显，一条消息都不该重发。 */
async function switchTabAndBack(page: Page): Promise<void> {
  await page.evaluate(async () => {
    location.hash = '#tab-lists';
    await new Promise(resolve => setTimeout(resolve, 300));
    location.hash = '#tab-records';
    await new Promise(resolve => setTimeout(resolve, 300));
  });
}
/** 内容页侧对照读数：从原站标签页的隔离世界里发同一条消息，拿后台原话。 */
async function readFromSiteTab(worker: Worker, tabUrl: string): Promise<any> {
  return worker.evaluate(async url => {
    const tab = (await chrome.tabs.query({ url }))[0];
    if (typeof tab?.id !== 'number') throw new Error('没有原站标签页');
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id }, world: 'ISOLATED',
      func: async () => await new Promise(resolve => chrome.runtime.sendMessage({ type: 'SOURCE_MOVIE:QUERY', query: 'abc-001', siteId: '', limit: 25 }, response => resolve({ blocked: response && response.success === false ? response.error : null, ok: response ? response.success : null, hasPage: !!(response && response.page) }))),
    });
    return results[0]?.result;
  }, `${origin}/*`);
}
/** 两站合成资料：同一番号，JavDB 那份的标题改成不同值，用来验「各归各站」。 */
function seededBackup() {
  const javbus = sourceBackupFixture('javbus');
  const javdb = sourceBackupFixture('javdb');
  const input = javdb.sourceObservations[0].input;
  input.fields.title = { value: 'Different saved title', coverage: 'complete' };
  const head = advanceSourceMovie(undefined, input, 5);
  if (!head) throw new Error('head');
  javdb.sourceHeads = [head];
  javdb.sourceObservations = [{ key: [head.key, 1], headKey: head.key, revision: 1, observedAt: 5, input }];
  return {
    format: 'javdb-source-library' as const, version: 1 as const, exportedAt: 9,
    movieStates: [...javbus.movieStates, ...javdb.movieStates],
    sourceHeads: [...javbus.sourceHeads, ...javdb.sourceHeads],
    sourceObservations: [...javbus.sourceObservations, ...javdb.sourceObservations],
  };
}

test('番号库页点一次查询比出各站记成什么，同一条链在原站页面读不到', async ({}, info) => {
  test.setTimeout(300000);
  const profile = info.outputPath('profile');
  const context = await launchExtensionContext(options(profile), { headless: true });
  const reading: Record<string, unknown> = {};
  try {
    await routes(context);
    await suppressReleaseAnnouncementForTest(context);
    await seedExtensionStorage(context, { settings: { userExperience: { enableSourceInfoPanel: true } } });
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    const dash = await dashboard(context);
    expect((await send(dash, { type: 'SOURCE_BACKUP:IMPORT', text: JSON.stringify(seededBackup()) })).success).toBe(true);
    // 库是导入时变的，重载入一次让这块看到最新的来源。
    await dash.reload();
    await expect(dash.locator('.records-page')).toBeVisible({ timeout: 30_000 });
    await expect(dash.locator(`#${MOUNT_ID} [data-site-field-comparison]`)).toBeVisible({ timeout: 20_000 });
    // 模板给节点：这块必须真的长在番号库页底部，而不是挂在别处。
    reading.mountedIn = await dash.evaluate(() => {
      const block = document.getElementById('site-field-comparison');
      const list = document.querySelector('.video-list-container');
      return { found: !!block, afterList: !!block && !!list && !!(list.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING) };
    });
    expect(reading.mountedIn).toEqual({ found: true, afterList: true });

    await watchMessages(worker);
    // 挂上之后一行都不读：进页面、重渲染都不发这一串。
    await dash.waitForTimeout(600);
    reading.messagesOnMount = await readMessages(worker);
    expect(reading.messagesOnMount, '刚进番号库页就发了来源读取消息').toEqual([]);

    // —— Dashboard 顶层：点一次查询应读得出两站取值 ——
    const first = await queryOnce(dash);
    const firstMessages = await readMessages(worker);
    reading.dashboardQuery = { ms: first.ms, state: first.state, cards: first.cards, requests: firstMessages.length, types: firstMessages.map(m => m.type), senders: [...new Set(firstMessages.map(m => m.from))], frames: [...new Set(firstMessages.map(m => m.frame))] };
    expect(first.state).toBe('ready');
    expect(first.text).toContain('各站记成什么');
    expect(first.text).toContain('查的是 ABC-001');
    expect(first.text).toContain('JavBus'); expect(first.text).toContain('JavDB');
    expect(first.text).toContain('Synthetic complete title'); expect(first.text).toContain('Different saved title');
    expect(firstMessages.map(m => m.type)).toEqual(['SOURCE_MOVIE:QUERY', 'SOURCE_MOVIE:PROJECT', 'SOURCE_MOVIE:PROJECT']);
    expect(firstMessages[0]?.query).toBe('abc-001');
    expect(firstMessages.every(m => m.from.includes('dashboard/dashboard.html'))).toBe(true);
    // 并排两栏；不撑破页面。
    expect(first.cards).toBe(2);
    expect(first.sideBySide).toBe(true);
    expect(first.overflow).toBe(false);

    // —— 同一番号重复点查询：不再发这一串 ——
    const repeated = await queryAgain(dash);
    reading.repeat = { requestsAfterRepeat: (await readMessages(worker)).length, stillShowsComparison: repeated.includes('各站记成什么') };
    expect(repeated).toContain('各站记成什么');
    expect((await readMessages(worker)).length).toBe(firstMessages.length);

    // —— 切走标签页再切回来：收起后回显，同样不重发 ——
    await switchTabAndBack(dash);
    const afterSwitch = await readMessages(worker);
    reading.tabSwitch = { requestsAfterSwitch: afterSwitch.length, restored: await dash.evaluate(() => document.getElementById('site-field-comparison')?.querySelector('[data-site-field-comparison]')?.dataset.state ?? 'missing') };
    expect(afterSwitch.length).toBe(firstMessages.length);
    expect(reading.tabSwitch.restored).toBe('ready');

    // —— 内容页那一侧：同一条消息被发送方挡下，一次库读都不发生 ——
    const siteUrl = `${origin}/${code}`;
    const site = await context.newPage();
    await site.goto(siteUrl);
    await site.waitForTimeout(400);
    const beforeSite = (await readMessages(worker)).length;
    const siteReply = await readFromSiteTab(worker, siteUrl);
    const siteMessages = await readMessages(worker);
    reading.contentPage = { reply: siteReply, newMessages: siteMessages.length - beforeSite, lastSender: siteMessages[siteMessages.length - 1]?.from ?? '', lastFrame: siteMessages[siteMessages.length - 1]?.frame ?? null };
    expect(siteReply?.blocked).toBe(BLOCKED);
    expect(siteReply?.hasPage).toBe(false);
    // 这一条只该多出发出去的那一条检索，没有后续逐站读取。
    expect(siteMessages.length - beforeSite).toBe(1);
    expect(siteMessages[siteMessages.length - 1]?.from).toBe(siteUrl);

    console.log('[readout]', JSON.stringify(reading));
    await writeFile(info.outputPath('site-field-comparison-records.json'), JSON.stringify(reading, null, 2));
  } finally {
    await context.close();
    await rm(profile, { recursive: true, force: true });
  }
});
