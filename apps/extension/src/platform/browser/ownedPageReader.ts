import { SourceSubscriptionError } from '../../shared/protocols/sourceSubscription';
/** 使用普通后台标签读取页面；仅回收仍保留本次随机地址的标签。 */
const STORAGE_KEY = 'source_subscription_owned_page';
type OwnedPage = { tabId: number; url: string };
async function closeOwnedPage(page: OwnedPage): Promise<void> {
  try {
    const tab = await chrome.tabs.get(page.tabId);
    if ((tab.pendingUrl ?? tab.url) === page.url) await chrome.tabs.remove(page.tabId);
  } catch { /* 标签已关闭或用户已导航时不再处理。 */ }
}
export function createOwnedPageReader() {
  let recovery: Promise<void> | undefined;
  function recover(): Promise<void> {
    if (!recovery) recovery = (async () => {
      const value: unknown = (await chrome.storage.local.get(STORAGE_KEY))[STORAGE_KEY];
      if (value && typeof value === 'object' && 'tabId' in value && 'url' in value && Number.isSafeInteger(value.tabId) && typeof value.url === 'string') {
        try {
          const url = new URL(value.url);
          if (['https:', 'http:'].includes(url.protocol) && /^#javdb-subscription-[a-f0-9-]{36}$/.test(url.hash)) await closeOwnedPage(value as OwnedPage);
        } catch { /* 无效的遗留所有权记录只能丢弃。 */ }
      }
      await chrome.storage.local.remove(STORAGE_KEY);
    })().catch(error => { recovery = undefined; throw error; });
    return recovery;
  }
  async function read(url: string): Promise<unknown> {
    await recover();
    const ownedUrl = `${url}#javdb-subscription-${crypto.randomUUID()}`;
    const tab = await chrome.tabs.create({ url: ownedUrl, active: false });
    if (tab.id === undefined) throw new SourceSubscriptionError('无法打开检查页面');
    const owned = { tabId: tab.id, url: ownedUrl };
    try {
      await chrome.storage.local.set({ [STORAGE_KEY]: owned });
      const deadline = Date.now() + 30000;
      while (Date.now() < deadline) {
        const current = await chrome.tabs.get(owned.tabId);
        if ((current.pendingUrl ?? current.url) !== ownedUrl) throw new SourceSubscriptionError('检查页面已跳转，请打开来源页确认内容后重试');
        if (current.status === 'complete') {
          const response = await Promise.race([
            chrome.tabs.sendMessage(owned.tabId, { type: 'SOURCE_SUBSCRIPTION:PAGE', expectedUrl: ownedUrl }, { frameId: 0 }).catch(() => undefined),
            new Promise<undefined>(resolve => setTimeout(resolve, 1500)),
          ]);
          if (response?.success) {
            const latest = await chrome.tabs.get(owned.tabId);
            if ((latest.pendingUrl ?? latest.url) !== ownedUrl) throw new SourceSubscriptionError('检查页面已变化，进度保留');
            return response.page;
          }
        }
        await new Promise(resolve => setTimeout(resolve, 500));
      }
      throw new SourceSubscriptionError('未能读取演员页面，已保存进度；可稍后继续检查');
    } finally {
      await closeOwnedPage(owned);
      await chrome.storage.local.remove(STORAGE_KEY);
    }
  }
  return { read, recover };
}
