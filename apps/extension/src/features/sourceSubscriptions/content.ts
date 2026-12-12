/** 演员页的显式订阅操作；不自动检查、不改变原站收藏。 */
import type { SiteContext, SitePage } from '../siteSupport';
import { applyPanelLightTheme } from '../siteSupport/lightPanelTheme';
import { sendRuntimeMessage } from '../../platform/browser/runtimeMessages';
import { actorKey, type ActorRef, type SourceSubscription, type SourceSubscriptionResponse } from '../../shared/protocols/sourceSubscription';
import styles from './content.css?inline';
import { toTabSlug } from '../../shared/utils/tabUrlSlugs';
export function createActorSubscriptionController() {
  let root: HTMLElement | undefined;
  // context 只服务面板自身的主题装配，不属于订阅协议的字段，任何出站消息都不得带上它。
  let current: { ref: ActorRef; name: string; url: string; context: SiteContext } | undefined;
  let subscription: SourceSubscription | undefined;
  let generation = 0; let busy = false;
  function dispose() { generation++; root?.remove(); root = undefined; current = undefined; subscription = undefined; busy = false; }
  function render(message = '', failed = false) {
    if (!root?.shadowRoot || !current) return;
    const shadow = root.shadowRoot; shadow.replaceChildren(); const style = document.createElement('style'); style.textContent = styles; if (current) applyPanelLightTheme(style, current.context); shadow.append(style);
    const note = document.createElement('p'); note.setAttribute('role', failed ? 'alert' : 'status');
    note.textContent = message || (subscription && subscription.removedAt === undefined ? subscription.enabled ? '已订阅此演员，可在新作品中心检查更新。' : '订阅已暂停，已发现的影片保留。' : '订阅此演员，在新作品中心查看发现的影片。'); shadow.append(note);
    const actions = document.createElement('div'); actions.className = 'actions'; shadow.append(actions);
    const button = (label: string, action: () => void) => { const element = document.createElement('button'); element.type = 'button'; element.textContent = label; element.disabled = busy; element.onclick = action; actions.append(element); };
    if (failed) button('重试', () => void refresh());
    else if (!subscription || subscription.removedAt !== undefined) button('订阅演员', () => void change(true, false));
    else {
      button(subscription.enabled ? '暂停订阅' : '恢复订阅', () => void change(!subscription?.enabled, false));
      button('取消订阅', () => void change(false, true));
    }
    // 12-06：订阅管理整段搬到演员库页（信息库 → 演员库）；「来源资料」页里已经没有这一段了，
    // 这条链接再指过去只会落到一个没有管理控件的画面。
    const link = document.createElement('a'); link.href = chrome.runtime.getURL(`dashboard/dashboard.html#${toTabSlug('tab-actors')}`); link.target = '_blank'; link.rel = 'noopener noreferrer'; link.textContent = '管理这一站的演员订阅'; actions.append(link);
  }
  async function refresh() {
    if (!current || busy) return; const ticket = generation; busy = true; render('正在读取订阅…');
    try {
      const response = await sendRuntimeMessage<SourceSubscriptionResponse>({ type: 'SOURCE_SUBSCRIPTION:GET', ref: current.ref });
      if (ticket !== generation) return;
      if (!response?.success) throw new Error('read'); subscription = response.subscription; busy = false; render();
    } catch { if (ticket === generation) { busy = false; render('无法读取订阅，请重试。', true); } }
  }
  async function change(enabled: boolean, removed: boolean) {
    if (!current || busy) return; const ticket = generation; busy = true; render('正在保存订阅…');
    try {
      // 逐字段组装载荷：订阅协议对多余键直接拒收，整份展开会把只供面板主题用的 context 一起发出去。
      const { ref, name, url } = current;
      const response = await sendRuntimeMessage<SourceSubscriptionResponse>({ type: 'SOURCE_SUBSCRIPTION:SET', ref, name, url, enabled, removed, expectedRevision: subscription?.revision ?? 0 });
      if (ticket !== generation) return;
      if (!response?.success) throw new Error('write'); subscription = response.subscription; busy = false; render(removed ? '已取消订阅，已有发现保留；可以随时重新订阅。' : '');
    } catch { if (ticket === generation) { busy = false; render('订阅保存失败，请刷新订阅后重试。', true); } }
  }
  function update(page: SitePage) {
    const { snapshot, bindings } = page;
    if (snapshot.kind !== 'actor' || snapshot.subject?.kind !== 'actor' || !bindings.actor) { dispose(); return; }
    const ref = { ...snapshot.subject, kind: 'actor' as const };
    if (current && actorKey(current.ref) === actorKey(ref) && current.url === snapshot.context.url && root?.isConnected) return;
    dispose(); current = { ref, name: bindings.actor.name, url: snapshot.context.url, context: snapshot.context };
    root = document.createElement('div'); root.dataset.sourceSubscription = ''; root.attachShadow({ mode: 'open' }); bindings.actor.host.insertAdjacentElement('afterend', root);
    void refresh();
  }
  return { update, refresh, dispose };
}
