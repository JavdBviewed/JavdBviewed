/** 新站演员订阅消息：内容页限当前演员，Dashboard管理检查和发现。 */
import { isDashboardSenderAllowed } from '../../platform/browser/dashboardSender';
import { createOwnedPageReader } from '../../platform/browser/ownedPageReader';
import { readSourceSubscription, updateSourceSubscription, commitSourceDiscoveryPage, listSourceSubscriptions, listSourceDiscoveries, updateSourceDiscovery } from '../../platform/storage/sourceSubscriptionStore';
import { SourceSubscriptionError, parseSourceSubscriptionRequest, type SourceSubscriptionResponse, type ActorRef } from '../../shared/protocols/sourceSubscription';
import { changeSubscription, changeDiscoveryState, createSourceSubscriptionService, validateActorUrl } from '../../features/sourceSubscriptions';
import { createContentSiteRegistry } from '../shared/siteRegistry';
import { getSettings } from '../../utils/storage';
const reader = createOwnedPageReader();
const service = createSourceSubscriptionService({ read: readSourceSubscription, update: updateSourceSubscription, commitPage: commitSourceDiscoveryPage, readPage: reader.read, registry: async () => createContentSiteRegistry(await getSettings()), now: Date.now, runId: () => crypto.randomUUID() });
export async function isSourceActorSenderAllowed(sender: chrome.runtime.MessageSender, ref: ActorRef): Promise<boolean> {
  if (sender.id !== chrome.runtime.id || sender.frameId !== 0 || typeof sender.tab?.id !== 'number' || !sender.url) return false;
  try {
    const url = new URL(sender.url); const tab = await chrome.tabs.get(sender.tab.id); const current = new URL(tab.pendingUrl ?? tab.url ?? '');
    if (current.href !== url.href || url.search || (sender.origin !== undefined && sender.origin !== url.origin)) return false;
    validateActorUrl(url.origin + url.pathname, ref, createContentSiteRegistry(await getSettings()));
    return true;
  } catch { return false; }
}
export async function handleSourceSubscription(message: unknown, sender: chrome.runtime.MessageSender): Promise<SourceSubscriptionResponse> {
  try {
    const request = parseSourceSubscriptionRequest(message);
    if (!isDashboardSenderAllowed(sender)) {
      if (!['SOURCE_SUBSCRIPTION:GET', 'SOURCE_SUBSCRIPTION:SET'].includes(request.type) || !('ref' in request) || !await isSourceActorSenderAllowed(sender, request.ref)) throw new SourceSubscriptionError('请从当前演员页或新作品中心操作');
      if (request.type === 'SOURCE_SUBSCRIPTION:SET') {
        const url = new URL(sender.url!);
        if (request.url !== url.origin + url.pathname) throw new SourceSubscriptionError('演员页面已变化，请刷新重试');
      }
    }
    switch (request.type) {
      case 'SOURCE_SUBSCRIPTION:GET': return { success: true, subscription: await readSourceSubscription(request.ref) };
      case 'SOURCE_SUBSCRIPTION:SET':
        // 取消/暂停未知站点仍可操作；开启则要求当前适配器支持。
        if (request.enabled && !request.removed) validateActorUrl(request.url, request.ref, createContentSiteRegistry(await getSettings()));
        return { success: true, subscription: await updateSourceSubscription(request.ref, previous => changeSubscription(previous, request, Date.now())) };
      case 'SOURCE_SUBSCRIPTION:LIST': return { success: true, ...await listSourceSubscriptions(request.after) };
      case 'SOURCE_SUBSCRIPTION:WORKS': return { success: true, ...await listSourceDiscoveries(request.filter, request.after) };
      case 'SOURCE_SUBSCRIPTION:SCAN': return { success: true, ...await service.scan(request.ref, request.expectedRevision, request.restart) };
      case 'SOURCE_SUBSCRIPTION:STOP': return { success: true, subscription: await service.stop(request.ref, request.expectedRevision), notice: '已停止检查，当前进度保留' };
      case 'SOURCE_SUBSCRIPTION:STATE':
        await updateSourceDiscovery(request.key, previous => changeDiscoveryState(previous, request.field, request.value, request.expectedRevision, Date.now()));
        return { success: true };
    }
  } catch (error) { return { success: false, error: error instanceof SourceSubscriptionError ? error.message : '订阅操作失败，请重试' }; }
}
export function registerSourceSubscriptionMessageRouter(): void {
  void reader.recover().catch(() => { });
  chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    if (!message || typeof message !== 'object' || !('type' in message) || typeof message.type !== 'string' || !message.type.startsWith('SOURCE_SUBSCRIPTION:') || message.type === 'SOURCE_SUBSCRIPTION:PAGE') return false;
    void handleSourceSubscription(message, sender).then(sendResponse); return true;
  });
}
