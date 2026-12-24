import { createDiscoveryAutomaticResolver } from './sourceDiscoveryIdentity';
import { projectDiscoveryState } from '../../features/sourceSubscriptions/discoveryGroup';
import { listSourceDiscoveryGroups, updateSourceDiscoveryGroup } from '../../platform/storage/sourceDiscoveryGroupStore';
/** 新站演员订阅消息：内容页限当前演员，Dashboard管理检查和发现。 */
import { isDashboardSenderAllowed } from '../../platform/browser/dashboardSender';
import { sourceSubscriptionScheduler, initializeSourceSubscriptionScheduling, syncSourceSubscriptionAlarm } from './sourceSubscriptionRuntime';
import { readSourceSubscription, updateSourceSubscription, listSourceSubscriptions, listSourceDiscoveries, updateSourceDiscovery } from '../../platform/storage/sourceSubscriptionStore';
import { SourceSubscriptionError, parseSourceSubscriptionRequest, type SourceSubscriptionResponse, type ActorRef } from '../../shared/protocols/sourceSubscription';
import { changeSubscription, changeDiscoveryState, validateActorUrl } from '../../features/sourceSubscriptions';
import { createContentSiteRegistry } from '../shared/siteRegistry';
import { getSettings } from '../../utils/storage';
import { describeLogError, recordLogCenter } from '../../platform/logging/logCenter';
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
      case 'SOURCE_SUBSCRIPTION:RUNTIME': return { success: true, runtime: await sourceSubscriptionScheduler.runtime() };
      case 'SOURCE_SUBSCRIPTION:SCHEDULE': {
        const runtime = await sourceSubscriptionScheduler.configure(request.ref, request.expectedRevision, request.intervalMinutes);
        await syncSourceSubscriptionAlarm();
        return { success: true, runtime, notice: request.intervalMinutes ? '已开启本机自动检查' : '已关闭本机自动检查' };
      }
      case 'SOURCE_SUBSCRIPTION:SET': {
        // 取消/暂停未知站点仍可操作；开启则要求当前适配器支持。
        if (request.enabled && !request.removed) validateActorUrl(request.url, request.ref, createContentSiteRegistry(await getSettings()));
        const subscription = await updateSourceSubscription(request.ref, previous => changeSubscription(previous, request, Date.now()));
        if (!subscription.enabled || subscription.removedAt !== undefined) { await sourceSubscriptionScheduler.revoke(request.ref);await syncSourceSubscriptionAlarm(); }
        return { success: true, subscription };
      }
      case 'SOURCE_SUBSCRIPTION:LIST': return { success: true, ...await listSourceSubscriptions(request.after) };
      case 'SOURCE_SUBSCRIPTION:GROUPS': return { success: true, ...await listSourceDiscoveryGroups(request.filter, request.after, projectDiscoveryState, await createDiscoveryAutomaticResolver()) };
      case 'SOURCE_SUBSCRIPTION:GROUP_STATE':
        await updateSourceDiscoveryGroup(request, previous => changeDiscoveryState(previous, request.field, request.value, previous.stateRevision, Date.now()), await createDiscoveryAutomaticResolver());
        return { success: true, notice: '已保存发现状态' };
      case 'SOURCE_SUBSCRIPTION:WORKS': return { success: true, ...await listSourceDiscoveries(request.filter, request.after) };
      case 'SOURCE_SUBSCRIPTION:SCAN': return { success: true, ...await sourceSubscriptionScheduler.run(request.ref, request.expectedRevision, request.restart) };
      case 'SOURCE_SUBSCRIPTION:STOP': return { success: true, subscription: await sourceSubscriptionScheduler.stop(request.ref, request.expectedRevision), notice: '已停止检查，当前进度保留' };
      case 'SOURCE_SUBSCRIPTION:STATE':
        await updateSourceDiscovery(request.key, previous => changeDiscoveryState(previous, request.field, request.value, request.expectedRevision, Date.now()));
        return { success: true };
    }
  } catch (error) {
    recordLogCenter('WARN', '[BG] 来源订阅操作失败', { error: describeLogError(error) });
    return { success: false, error: error instanceof SourceSubscriptionError ? error.message : '订阅操作失败，请重试' };
  }
}
export function registerSourceSubscriptionMessageRouter(): void {
  initializeSourceSubscriptionScheduling();
  chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    if (!message || typeof message !== 'object' || !('type' in message) || typeof message.type !== 'string' || !message.type.startsWith('SOURCE_SUBSCRIPTION:') || message.type === 'SOURCE_SUBSCRIPTION:PAGE') return false;
    void handleSourceSubscription(message, sender).then(sendResponse); return true;
  });
}
