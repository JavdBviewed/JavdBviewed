/**
 * @file stripchatFollowsHandler.ts
 * @description 后台按标签页跑 StripChat 关注页采集：只回条目与计数，边界同结构探针
 * @module apps/background
 *
 * 边界（四条都要过）：
 * 1. 只接受扩展自己的页面发起（控制台入口），网页脚本拿不到这个入口；
 * 2. 目标标签页必须是当前窗口的活动页，URL 是 https 且主机在 stripchat 域族内；
 * 3. 注入的函数 `collectStripchatFollows` 自包含，参数纯 JSON；
 * 4. 回传前按白名单重建每一条：编号必须纯数字、用户名不许含路径字符、地址必须 http(s)，
 *    形状不对的字段直接丢弃——不把注入回来的任意内容原样转手。
 * 结果不写日志、不落存储，只回给发起方；本入口不授权任何原站写入。
 */
import { collectStripchatFollows, type StripchatFollowCollection, type StripchatFollowEntry } from '../../features/siteSupport/adapters/stripchatFollows';
import { isStripchatPageUrl } from '../../features/siteSupport/adapters/stripchat';
import {
  isStripchatFollowsRequest,
  STRIPCHAT_FOLLOWS_MESSAGE_TYPE,
  type StripchatFollowsResponse,
} from '../../shared/protocols/stripchatFollowsMessage';

export { STRIPCHAT_FOLLOWS_MESSAGE_TYPE };
export type { StripchatFollowsRequest, StripchatFollowsResponse } from '../../shared/protocols/stripchatFollowsMessage';

/** 只接受扩展自身页面的请求：网页内容脚本不允许调用（同结构探针的口径）。 */
function isExtensionSender(sender: chrome.runtime.MessageSender): boolean {
  if (sender.id !== chrome.runtime.id) return false;
  const url = typeof sender.url === 'string' ? sender.url : '';
  if (!url) return false;
  try {
    return new URL(url).origin === new URL(chrome.runtime.getURL('/')).origin;
  } catch {
    return false;
  }
}

function safeText(value: unknown, maxLen: number, forbidSlash = false): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLen) return '';
  if (forbidSlash && /[/\s]/.test(trimmed)) return '';
  return trimmed;
}

function safeHttpUrl(value: unknown): string {
  const raw = safeText(value, 2048);
  return /^https?:\/\//i.test(raw) ? raw : '';
}

/**
 * 按已知字段重建采集结果：注入回来的对象即便多出别的东西，也不会被转手带出去；
 * 条目里形状不对的字段逐个丢弃（编号必须纯数字，用户名必须无路径字符）。
 */
function projectCollection(raw: StripchatFollowCollection | undefined | null): StripchatFollowCollection | null {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.containerFound !== 'boolean' || typeof raw.renderedCount !== 'number') return null;
  if (!Array.isArray(raw.items)) return null;
  const items: StripchatFollowEntry[] = [];
  const seen = new Set<string>();
  for (const item of raw.items as unknown as Array<Record<string, unknown>>) {
    if (!item || typeof item !== 'object') continue;
    const userName = safeText(item.userName, 64, true);
    if (!userName) continue;
    const key = userName.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const stableRaw = safeText(item.platformStableId, 16);
    const profileUrl = safeHttpUrl(item.profileUrl);
    const avatarUrl = safeHttpUrl(item.avatarUrl);
    const displayName = safeText(item.displayName, 64);
    items.push({
      userName,
      ...(/^\d{4,16}$/.test(stableRaw) ? { platformStableId: stableRaw } : {}),
      ...(profileUrl ? { profileUrl } : {}),
      ...(avatarUrl ? { avatarUrl } : {}),
      ...(displayName ? { displayName } : {}),
    });
  }
  const count = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
  const announced = typeof raw.announcedTotal === 'number' && Number.isFinite(raw.announcedTotal) && raw.announcedTotal >= 0
    ? Math.floor(raw.announcedTotal)
    : null;
  return {
    schemaVersion: 1,
    containerFound: raw.containerFound,
    renderedCount: Math.max(0, Math.floor(raw.renderedCount)),
    items,
    missingStableId: count(raw.missingStableId),
    missingUserName: count(raw.missingUserName),
    duplicateDropped: count(raw.duplicateDropped),
    announcedTotal: announced,
    morePending: raw.morePending === true,
    truncated: raw.truncated === true,
    rounds: count(raw.rounds),
  };
}

async function activeStripchatTab(): Promise<{ tabId: number; url: string } | null> {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs[0];
  const id = typeof tab?.id === 'number' ? tab.id : null;
  if (id === null) return null;
  const url = String(tab.url ?? '');
  return { tabId: id, url };
}

export async function runStripchatFollowsCollect(
  message: unknown,
  sender: chrome.runtime.MessageSender,
): Promise<StripchatFollowsResponse> {
  try {
    if (!isStripchatFollowsRequest(message)) return { ok: false, reason: 'collect-failed' };
    if (!isExtensionSender(sender)) return { ok: false, reason: 'not-extension-page' };
    if (typeof chrome?.scripting?.executeScript !== 'function' || !chrome.tabs?.query) return { ok: false, reason: 'not-injectable' };
    const tab = await activeStripchatTab();
    if (!tab) return { ok: false, reason: 'no-active-tab' };
    if (!isStripchatPageUrl(tab.url)) return { ok: false, reason: 'not-stripchat-tab' };
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.tabId },
      func: collectStripchatFollows,
      args: [{
        ...(typeof message.maxRounds === 'number' ? { maxRounds: message.maxRounds } : {}),
        ...(typeof message.settleMs === 'number' ? { settleMs: message.settleMs } : {}),
        ...(typeof message.stableRounds === 'number' ? { stableRounds: message.stableRounds } : {}),
        ...(message.scroll === 'none' ? { scroll: 'none' as const } : {}),
      }],
    });
    const collection = projectCollection(results?.[0]?.result as StripchatFollowCollection | undefined);
    if (!collection) return { ok: false, reason: 'collect-failed' };
    let host = '';
    try { host = new URL(tab.url).hostname; } catch { host = ''; }
    return { ok: true, collection, host };
  } catch {
    // 只回原因码，不回显异常文本（里面可能带页面地址之外的信息）
    return { ok: false, reason: 'collect-failed' };
  }
}
