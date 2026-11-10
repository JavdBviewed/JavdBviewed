/** 后台唯一的来源检查执行实例与本机alarm。 */
import { createOwnedPageReader } from '../../platform/browser/ownedPageReader';
import { readSourceSchedulingState, updateSourceSchedulingState } from '../../platform/storage/sourceSchedulingStore';
import { readSourceSubscription, updateSourceSubscription, commitSourceDiscoveryPage } from '../../platform/storage/sourceSubscriptionStore';
import { createSourceSubscriptionService, createSourceSubscriptionScheduler } from '../../features/sourceSubscriptions';
import { createContentSiteRegistry } from '../shared/siteRegistry';
import { getSettings } from '../../utils/storage';
export const SOURCE_SUBSCRIPTION_ALARM = 'source-subscription-check-v1';
const reader = createOwnedPageReader();
let lastPageAt = 0;
let readerRecovery: Promise<void> | undefined;
function recoverReader(): Promise<void> {
  return readerRecovery ??= reader.recover().catch(error => { readerRecovery = undefined;throw error; });
}
const service = createSourceSubscriptionService({
  read: readSourceSubscription, update: updateSourceSubscription, commitPage: commitSourceDiscoveryPage,
  readPage: async url => { await recoverReader();return reader.read(url); }, registry: async () => createContentSiteRegistry(await getSettings()), now: Date.now, runId: () => crypto.randomUUID(),
  waitBeforePage: async () => {
    const wait = 2000 - (Date.now() - lastPageAt);
    if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
    lastPageAt = Date.now();
  },
});
export const sourceSubscriptionScheduler = createSourceSubscriptionScheduler({
  readState: readSourceSchedulingState, updateState: updateSourceSchedulingState,
  readSubscription: readSourceSubscription, scan: service.scan, stop: service.stop, now: Date.now,
});
let alarmUpdate: Promise<void> = Promise.resolve();
export function syncSourceSubscriptionAlarm(): Promise<void> {
  alarmUpdate = alarmUpdate.catch(() => {}).then(reconcileAlarm);
  return alarmUpdate;
}
async function reconcileAlarm(): Promise<void> {
  const state = await sourceSubscriptionScheduler.runtime();
  if (state.entries.length) {
    if (!await chrome.alarms.get(SOURCE_SUBSCRIPTION_ALARM)) await chrome.alarms.create(SOURCE_SUBSCRIPTION_ALARM, { delayInMinutes: 1, periodInMinutes: 1 });
  } else await chrome.alarms.clear(SOURCE_SUBSCRIPTION_ALARM);
}
export function initializeSourceSubscriptionScheduling(): void {
  void recoverReader().then(() => sourceSubscriptionScheduler.recover()).then(syncSourceSubscriptionAlarm).catch(() => {});
  chrome.alarms.onAlarm.addListener(alarm => {
    if (alarm.name !== SOURCE_SUBSCRIPTION_ALARM) return;
    void sourceSubscriptionScheduler.tick().then(syncSourceSubscriptionAlarm).catch(() => {});
  });
}
