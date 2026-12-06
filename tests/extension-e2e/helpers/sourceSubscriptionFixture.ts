import { expect, type Page, type BrowserContext } from '@playwright/test';
import path from 'node:path';
import { createServer, type ServerResponse } from 'node:http';
import { resolveExtensionHarnessOptions, readExtensionId, extensionPageUrl } from '../../../scripts/extensionHarness';
export const origin = 'http://www.javbus.com';
export async function fixtureProxy(handler: (url: URL, response: ServerResponse) => void) {
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', origin);
    if (url.origin !== origin || request.method !== 'GET' || !url.pathname.startsWith('/star/')) { response.writeHead(404).end();return; }
    handler(url, response);
  });
  server.on('connect', (_request, socket) => {
    // 拒绝外部TLS后浏览器可主动重置连接；收掉该socket，不能终止整个验收进程。
    socket.on('error', () => socket.destroy());
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();if (!address || typeof address === 'string') throw new Error('fixture listen');
  return { proxy: `http://127.0.0.1:${address.port}`, close: () => { server.closeAllConnections();server.close(); } };
}
export function fulfill(response: ServerResponse, url: URL) { response.writeHead(200, { 'content-type': 'text/html' }).end(html(url)); }
export const actor = { siteId: 'javbus', kind: 'actor', externalId: 'synthetic-a' } as const;
export const actorUrl = `${origin}/star/${actor.externalId}`;
export const options = (profile: string) => resolveExtensionHarnessOptions({ ...process.env, JAVDB_EXTENSION_PROFILE: path.resolve(profile), JAVDB_EXTENSION_USE_CHROME_DATA: '0' }, process.cwd());
export async function send(page: Page, body: Record<string, unknown>): Promise<any> { return page.evaluate(request => new Promise((resolve, reject) => chrome.runtime.sendMessage(request, result => chrome.runtime.lastError ? reject(new Error(chrome.runtime.lastError.message)) : resolve(result))), body); }
const cards = (codes: string[]) => codes.map(code => `<div class="item"><a class="movie-box" href="/${code}"><div class="photo-info"><span>${code} Synthetic title</span><date>${code}</date></div></a></div>`).join('');
function html(url: URL) {
  const second = url.pathname.endsWith('/2');
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div class="container"><h3>Synthetic actor</h3></div><div id="waterfall">${cards(second ? ['ABC-002', 'ABC-003'] : ['ABC-001', 'ABC-002'])}</div>${second ? '' : `<a id="next" href="${url.pathname}/2">Next</a>`}</body></html>`;
}
/**
 * 打开扩展自己的界面并等到要看的那一段出现。
 * 12-06：演员订阅的管理控件搬到演员库页（信息库 → 演员库），这一段只能在导航得到的页面上改；
 * 同一天新站发现合并卡搬到新作品页（信息库 → 新作品）——这页的入口已按用户要求撤下，
 * 每天检订阅攒下的新发现不该没人看得见。落点变了，等到的仍是同一段界面与同一批消息。
 */
export async function dashboard(context: BrowserContext, view: 'subscriptions' | 'discoveries' = 'subscriptions') {
  const page = await context.newPage();
  const hash = view === 'subscriptions' ? '#tab-actors' : '#tab-new-works';
  await page.goto(extensionPageUrl(await readExtensionId(context), 'dashboard/dashboard.html') + hash);
  await expect(page.locator(`[data-source-subscriptions="${view}"]`)).toBeVisible();return page;
}
/**
 * 回读本机来源资料。12-07「来源资料」页的独立导出入口随页删除后，
 * 这里改取完整备份内嵌的同源来源段（同一份 readSourceLibraryBackup 生成，字段一字不差）。
 */
export { readSourceLibrary as exported, seedSourceLibrary as seed } from './sourceLibrarySeed';
