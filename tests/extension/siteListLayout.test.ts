/** @file siteListLayout.test.ts @description 原站布局执行的发送页和目标围栏 @module tests/extension */
import { expect, it, vi } from 'vitest';
import { refreshSiteListLayout } from '../../apps/extension/src/apps/background/siteListLayoutHandler';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
vi.mock('../../apps/extension/src/utils/storage', () => ({ getSettings: async () => DEFAULT_SETTINGS }));
const url = 'https://www.javbus.com/';
const sender = () => ({ id: chrome.runtime.id, url, origin: 'https://www.javbus.com', frameId: 0, documentId: 'document-1', tab: { id: 4 } } as chrome.runtime.MessageSender);
function setup(currentUrl = url) { const executeScript = vi.fn(async () => [{ frameId: 0, result: true }]); Object.assign(chrome, { scripting: { executeScript }, tabs: { ...chrome.tabs, get: vi.fn(async () => ({ id: 4, url: currentUrl })) } }); return executeScript; }
it('uses the captured document and only the registered native layout function', async () => {
  const execute = setup(); expect(await refreshSiteListLayout({ type: 'SITE_LIST:REFLOW' }, sender())).toEqual({ success: true });
  expect(execute).toHaveBeenCalledOnce(); expect(execute.mock.calls[0][0]).toMatchObject({ target: { tabId: 4, documentIds: ['document-1'] }, world: 'MAIN', args: [url] });
});
it.each([{ frameId: 2 }, { id: 'other' }, { origin: 'https://evil.invalid' }, { url: 'https://www.javbus.com/ABC-001' }, { documentId: undefined }, { url: 'https://www.javbus.com/forum/' }])('refuses non-list, stale or foreign senders %j', async change => {
  const execute = setup(change.url ?? url); expect((await refreshSiteListLayout({ type: 'SITE_LIST:REFLOW' }, { ...sender(), ...change })).success).toBe(false); expect(execute).not.toHaveBeenCalled();
});
it('rejects extra script/selector parameters and reports unsuccessful main execution', async () => {
  const execute = setup(); expect((await refreshSiteListLayout({ type: 'SITE_LIST:REFLOW', selector: 'body' }, sender())).success).toBe(false); expect(execute).not.toHaveBeenCalled();
  execute.mockResolvedValue([{ frameId: 0, result: false }]); expect((await refreshSiteListLayout({ type: 'SITE_LIST:REFLOW' }, sender())).success).toBe(false);
});

it('uses the current same-origin tab route after history navigation while retaining document targeting', async () => {
 const current = 'https://www.javbus.com/search/ABC'; const execute = setup(current);
 expect(await refreshSiteListLayout({ type: 'SITE_LIST:REFLOW' }, sender())).toEqual({ success: true });
 expect(execute.mock.calls[0][0]).toMatchObject({ target: { documentIds: ['document-1'] }, args: [current] });
});
it('refuses an origin change and a document that Chrome can no longer target', async () => {
 const execute = setup('https://evil.invalid/'); expect((await refreshSiteListLayout({ type: 'SITE_LIST:REFLOW' }, sender())).success).toBe(false); expect(execute).not.toHaveBeenCalled();
 const stale = setup(); stale.mockRejectedValue(new Error('Document no longer exists')); expect((await refreshSiteListLayout({ type: 'SITE_LIST:REFLOW' }, sender())).success).toBe(false);
});
