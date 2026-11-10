/** @file siteListLayoutHandler.ts @description 仅允许当前注册列表页请求原生重排 @module apps/background */
import { getSettings } from '../../utils/storage';
import { createContentSiteRegistry } from '../shared/siteRegistry';
export async function refreshSiteListLayout(message: unknown, sender: chrome.runtime.MessageSender): Promise<{ success: boolean }> {
  try {
    if (!message || typeof message !== 'object' || Array.isArray(message) || Object.keys(message).length !== 1 || !('type' in message) || message.type !== 'SITE_LIST:REFLOW') return { success: false };
    if (sender.id !== chrome.runtime.id || sender.frameId !== 0 || !sender.url || !sender.documentId || typeof sender.tab?.id !== 'number') return { success: false };
    const sourceUrl = new URL(sender.url);
    if (sender.origin !== undefined && sender.origin !== sourceUrl.origin) return { success: false };
    const tab = await chrome.tabs.get(sender.tab.id);
    // history导航后sender.url可能仍是注入时地址；以当前tab路由配合捕获的documentId定位。
    const url = new URL(tab.url ?? '');
    if (url.origin !== sourceUrl.origin) return { success: false };
    const match = createContentSiteRegistry(await getSettings()).resolve(url.href);
    if ('snapshot' in match || !match.adapter.refreshListLayout) return { success: false };
    const route = match.adapter.classifyRoute(url);
    if (!route || route.kind === 'detail') return { success: false };
    const results = await chrome.scripting.executeScript({ target: { tabId: sender.tab.id, documentIds: [sender.documentId] }, world: 'MAIN', func: match.adapter.refreshListLayout, args: [url.href] });
    return { success: results.length === 1 && results[0].result === true };
  } catch { return { success: false }; }
}
