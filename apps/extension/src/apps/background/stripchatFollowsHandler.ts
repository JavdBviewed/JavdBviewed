/**
 * @file stripchatFollowsHandler.ts
 * @description 后台跑 StripChat 关注页采集：自己找页或自己开页，只回条目与计数，边界同结构探针
 * @module apps/background
 *
 * 边界（四条都要过）：
 * 1. 只接受扩展自己的页面发起（控制台入口），网页脚本拿不到这个入口；
 * 2. 采集目标必须是 StripChat 关注页：先在所有窗口按 URL 找现成的，找不到就自己开一个后台标签，
 *    域名与协议判定沿用站点登记的同一套规则（isStripchatPageUrl 之上再要求路径是关注页）；
 *    别的站点的标签、站内的别的页面一律不当目标；
 * 3. 注入的函数 `collectStripchatFollows` 自包含，参数纯 JSON；
 * 4. 回传前按白名单重建每一条：编号必须纯数字、用户名不许含路径字符、地址必须 http(s)，
 *    形状不对的字段直接丢弃——不把注入回来的任意内容原样转手。
 *
 * 用户不需要先把关注页切到前台。"这一页能不能采"看的是**页面里关注列表容器出现了没有**，
 * 不是标签状态：这个站的关注页挂着直播长连接，状态可能一直不到 `complete`（12-01 有头真站实测）。
 * 标签是谁开的、用完关没关、走到第几级、等了多久、探了几次、拿到多少条，全写进返回的 `tab` 里；
 * 自己开的标签在任何一条返回路径上都会关掉。
 * 结果不写日志、不落存储，只回给发起方；本入口不授权任何原站写入。
 */
import { collectStripchatFollows, probeStripchatFollowsPage, type StripchatFollowCollection, type StripchatFollowEntry, type StripchatFollowsFinishedBy, type StripchatFollowsProbe } from '../../features/siteSupport/adapters/stripchatFollows';
import { isStripchatFollowsPageUrl, STRIPCHAT_FOLLOWS_URL } from '../../features/siteSupport/adapters/stripchat';
import {
  isStripchatFollowsRequest,
  STRIPCHAT_FOLLOWS_MESSAGE_TYPE,
  type StripchatFollowsFallback,
  type StripchatFollowsFailure,
  type StripchatFollowsResponse,
  type StripchatFollowsTabTrace,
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
/** 完成来路的白名单：不在四种里的一律按'none'（宁可少认，不许把没确认的当确认）。 */
function projectFinishedBy(value: unknown): StripchatFollowsFinishedBy {
  return value === 'bottom-stable' || value === 'announced-total' || value === 'hit-limit' ? value : 'none';
}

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
    // 完成来路必须原样带出去：丢了它，外面就没法区分"滚完了"与"到上限没收"
    finished: raw.finished === true,
    finishedBy: projectFinishedBy(raw.finishedBy),
  };
}

/**
 * 等关注列表容器出现的上限（毫秒）。对这个站给到 45 秒：关注页首屏要等前端拿完接口再渲染，
 * 20 秒在有代理的机器上明显不够；容器一出现就立刻往下走，不会白等满。
 * 这只是这一次调用内部的有界等待——没有周期任务、没有闹钟，采集仍只由人点一次发起。
 */
const CONTAINER_WAIT_TIMEOUT_MS = 45000;
/** 每轮探一次页面的间隔（毫秒）：注入本身是扩展 API 调用，连着跑也让 service worker 保持活跃。 */
const PROBE_INTERVAL_MS = 1200;
/** 页面已加载完（readyState=complete）之后，再宽限多少轮探不到容器就判"页面出来了但没有列表容器"（≈12 秒）。 */
const NO_CONTAINER_GRACE_PROBES = 10;
/** 注入连续失败多少轮就判"页面没出来"（页面还没提交，不必等满上限）。 */
const NO_PAGE_PROBE_FAILS = 20;
/** 判"条目数明显偏少"的门槛：渲染出的条目数比页面自报数少 20% 以上、且差额超过 2 条，就算没加载完。 */
const SHORTFALL_RATIO = 0.8;
const SHORTFALL_TOLERANCE = 2;

/** 采集目标的来源描述：level = 走到第几级拿到的页，openedBy = 标签是谁开的。 */
interface FollowsTarget {
  tabId: number;
  url: string;
  level: StripchatFollowsTabTrace['level'];
  openedBy: StripchatFollowsTabTrace['openedBy'];
}

/** 注入函数的节奏参数（沿用请求里的纯 JSON 字段，root 这类进不来）。 */
function collectArgs(message: { maxRounds?: number; settleMs?: number; stableRounds?: number; scroll?: 'page' | 'none' }): Record<string, unknown> {
  return {
    ...(typeof message.maxRounds === 'number' ? { maxRounds: message.maxRounds } : {}),
    ...(typeof message.settleMs === 'number' ? { settleMs: message.settleMs } : {}),
    ...(typeof message.stableRounds === 'number' ? { stableRounds: message.stableRounds } : {}),
    ...(message.scroll === 'none' ? { scroll: 'none' as const } : {}),
  };
}

/** 只在这一次调用内部等一小会儿（配合上面的上限使用，不是周期任务）。 */
function delay(ms: number): Promise<void> {
  return new Promise<void>((resolve) => { setTimeout(resolve, ms); });
}

/** 就绪过程的读数，直接进返回的 `tab` 诊断。 */
interface ReadinessReadout {
  /** 探了几次 */
  probes: number;
  /** 一共等了多久（毫秒） */
  waitedMs: number;
  /** 有没有至少注入成功过一次（=页面已经出来了） */
  pageReached: boolean;
  /** 是否探到关注列表容器 */
  containerFound: boolean;
  /** 命中的锚点名 */
  anchor: string;
  /** 探到的条目根数量 */
  itemRoots: number;
  /** 最后一次读到的 document.readyState */
  readyState: string;
  /** 最后一次读到的页面可见性（visible / hidden） */
  visibility: string;
}

/** 探一次页面：注入只数容器存在性的探针；注入本身失败回 null（页面还没提交）。 */
async function probeOnce(target: FollowsTarget): Promise<StripchatFollowsProbe | null> {
  try {
    const results = await chrome.scripting.executeScript({ target: { tabId: target.tabId }, func: probeStripchatFollowsPage, args: [] });
    const raw = results?.[0]?.result as StripchatFollowsProbe | undefined;
    if (!raw || typeof raw !== 'object' || typeof raw.containerFound !== 'boolean') return null;
    return raw;
  } catch {
    return null;
  }
}

/**
 * 等关注列表容器出现——就绪看页面里有没有列表，不看标签状态：
 * 1. 容器出现 → `container`，立刻继续（上限 45 秒只是白等上限，实际命中就走）；
 * 2. 页面已加载完（`readyState=complete`）后又宽限 `NO_CONTAINER_GRACE_PROBES` 轮仍没有容器
 *    → `no-container`，意思是"页面出来了但列表容器找不到"（没登录 / 被挡 / 页面结构变了）；
 * 3. 注入一直失败到 `NO_PAGE_PROBE_FAILS` 轮，或到上限也没成功过一次 → `no-page`，即"页面没出来"；
 * 4. 任一探测读到 `document.visibilityState === 'hidden'` → `hidden`：这枚标签压根没被浏览器渲染，
 *    列表不会继续加载，直接让调用方把它显示出来再采（不白等也不白滚）。
 * 标签状态 `complete` 在这里只用来起宽限期，不再当就绪条件。
 */
async function waitForFollowsContainer(
  target: FollowsTarget,
  steps: string[],
  readout: ReadinessReadout,
): Promise<'container' | 'no-container' | 'no-page' | 'hidden'> {
  const startedAt = Date.now();
  let completeRounds = 0;
  let probeFails = 0;
  while (Date.now() - startedAt < CONTAINER_WAIT_TIMEOUT_MS) {
    const probe = await probeOnce(target);
    readout.probes += 1;
    if (probe === null) {
      probeFails += 1;
      if (probeFails >= NO_PAGE_PROBE_FAILS) {
        readout.waitedMs = Date.now() - startedAt;
        steps.push(`页面一直没提交（注入连续失败 ${probeFails} 次，等了 ${Math.round(readout.waitedMs / 1000)} 秒）`);
        return 'no-page';
      }
    } else {
      probeFails = 0;
      readout.pageReached = true;
      readout.readyState = probe.readyState;
      readout.visibility = typeof probe.visibilityState === 'string' ? probe.visibilityState : '';
      readout.itemRoots = probe.itemRoots;
      if (probe.visibilityState === 'hidden') {
        // 一发现这枚标签根本没被渲染出来就撤，不用等到容器出现再决定：隐藏标签里列表不会继续加载
        readout.waitedMs = Date.now() - startedAt;
        steps.push(`这一页在看不见的标签里（探到第 ${readout.probes} 次就发现），先让它显示出来`);
        return 'hidden';
      }
      if (probe.containerFound) {
        readout.containerFound = true;
        readout.anchor = probe.anchor;
        readout.waitedMs = Date.now() - startedAt;
        steps.push(`等关注列表出现：探 ${readout.probes} 次命中 ${probe.anchor}（条目根 ${probe.itemRoots} 个，等了 ${Math.round(readout.waitedMs / 1000)} 秒）`);
        return 'container';
      }
      if (probe.readyState === 'complete') completeRounds += 1;
      if (completeRounds >= NO_CONTAINER_GRACE_PROBES) {
        readout.waitedMs = Date.now() - startedAt;
        steps.push(`页面已加载完，又宽限了 ${completeRounds} 次仍没出现关注列表（等了 ${Math.round(readout.waitedMs / 1000)} 秒）`);
        return 'no-container';
      }
    }
    readout.waitedMs = Date.now() - startedAt;
    await delay(PROBE_INTERVAL_MS);
  }
  readout.waitedMs = Date.now() - startedAt;
  const seconds = Math.round(CONTAINER_WAIT_TIMEOUT_MS / 1000);
  steps.push(`探了 ${readout.probes} 次，${seconds} 秒内没等到关注列表出现`);
  return readout.pageReached ? 'no-container' : 'no-page';
}

/**
 * 一级：在所有窗口里按 URL 找用户本来开着的关注页标签。
 * 多个命中时的选择规则（写死，不随机，按顺序比）：
 * 1. **已经是当前标签的赢**（`tab.active === true`）：前台标签浏览器会正常渲染，能少一次回退；
 * 2. 再比 `lastAccessed`，新的赢（最近看过的那个；拿不到这个字段的排最后）；
 * 3. 再比标签编号，大的赢（Chrome 的标签编号按创建递增，等价于"后开的那个"）；
 * 4. 最后比窗口编号小的、标签位置靠前的（同一次结果稳定，重跑不变）。
 */
function pickMostRecent(tabs: chrome.tabs.Tab[]): chrome.tabs.Tab | null {
  const flag = (tab: chrome.tabs.Tab): number => (tab.active === true ? 1 : 0);
  const seen = (tab: chrome.tabs.Tab): number => (typeof tab.lastAccessed === 'number' ? tab.lastAccessed : -1);
  const identity = (tab: chrome.tabs.Tab): number => (typeof tab.id === 'number' ? tab.id : -1);
  const windowOf = (tab: chrome.tabs.Tab): number => (typeof tab.windowId === 'number' ? tab.windowId : Number.MAX_SAFE_INTEGER);
  const indexOf = (tab: chrome.tabs.Tab): number => (typeof tab.index === 'number' ? tab.index : Number.MAX_SAFE_INTEGER);
  let best: chrome.tabs.Tab | null = null;
  for (const tab of tabs) {
    if (best === null) { best = tab; continue; }
    if (flag(tab) !== flag(best)) { if (flag(tab) > flag(best)) best = tab; continue; }
    if (seen(tab) !== seen(best)) { if (seen(tab) > seen(best)) best = tab; continue; }
    if (identity(tab) !== identity(best)) { if (identity(tab) > identity(best)) best = tab; continue; }
    if (windowOf(tab) !== windowOf(best)) { if (windowOf(tab) < windowOf(best)) best = tab; continue; }
    if (indexOf(tab) < indexOf(best)) best = tab;
  }
  return best;
}

async function findExistingFollowsTab(steps: string[]): Promise<FollowsTarget | null> {
  let tabs: chrome.tabs.Tab[] = [];
  try {
    const listed = await chrome.tabs.query({});
    tabs = Array.isArray(listed) ? listed : [];
  } catch {
    steps.push('一级：没能列出浏览器里的标签页');
    return null;
  }
  // 只认"https + StripChat 域族 + 关注页路径"，别的站点的标签与站内的别的页面一律不当目标
  const matches = tabs.filter(tab => typeof tab.id === 'number' && isStripchatFollowsPageUrl(tab.url));
  if (matches.length === 0) {
    steps.push('一级：所有窗口里没有找到已经打开的关注页标签');
    return null;
  }
  const picked = pickMostRecent(matches);
  const tabId = typeof picked?.id === 'number' ? picked.id : null;
  if (tabId === null) {
    steps.push('一级：找到的关注页标签读不到编号');
    return null;
  }
  const front = picked?.active === true;
  steps.push(matches.length > 1
    ? `一级：${matches.length} 个关注页标签里取了${front ? '当前正显示着的那一个' : '最近看过的那一个'}（标签 ${tabId}）`
    : `一级：用你本来开着的关注页标签（标签 ${tabId}${front ? '，正在显示' : ''}）`);
  return { tabId, url: String(picked?.url ?? ''), level: 'existing-tab', openedBy: 'user' };
}

/** 二级/三级：自己开一个指向关注页的标签（active=false 是后台标签，active=true 是前台标签）。 */
async function openFollowsTab(active: boolean, steps: string[], opened: Set<number>): Promise<FollowsTarget | null> {
  if (typeof chrome.tabs.create !== 'function') {
    steps.push(active ? '三级：开不出前台标签' : '二级：开不出后台标签');
    return null;
  }
  let created: chrome.tabs.Tab | null = null;
  try {
    created = await chrome.tabs.create({ url: STRIPCHAT_FOLLOWS_URL, active });
  } catch {
    steps.push(active ? '三级：开前台标签失败' : '二级：开后台标签失败');
    return null;
  }
  const tabId = typeof created?.id === 'number' ? created.id : null;
  if (tabId === null) {
    steps.push(active ? '三级：前台标签拿不到编号' : '二级：后台标签拿不到编号');
    return null;
  }
  opened.add(tabId);
  steps.push(active
    ? `三级：自己开了一个前台标签，让页面正常渲染（标签 ${tabId}）`
    : `二级：自己开了一个后台标签（标签 ${tabId}）`);
  return { tabId, url: String(created?.url ?? STRIPCHAT_FOLLOWS_URL), level: active ? 'opened-foreground' : 'opened-background', openedBy: 'extension' };
}

/** 把用户本来开着的关注页标签切到前台（只动你自己开的以外的这一个，且用完不关它）。 */
async function activateExistingTab(tabId: number, steps: string[]): Promise<void> {
  if (typeof chrome.tabs.update !== 'function') {
    steps.push('三级：切不到前台，就地再试一轮');
    return;
  }
  try {
    await chrome.tabs.update(tabId, { active: true });
    steps.push('三级：把你的关注页标签切到前台，让页面正常渲染');
  } catch {
    steps.push('三级：切前台失败，就地再试一轮');
  }
}

/** 关掉扩展自己开的标签（关完从"还开着的自开标签"名单里摘掉）；用户自己开的标签永远不走到这里。 */
async function closeOwnTab(tabId: number, opened: Set<number>): Promise<void> {
  // 已经关过的不再关第二次（同一条返回路径上可能先关再兜底）
  if (!opened.has(tabId)) return;
  opened.delete(tabId);
  try {
    if (typeof chrome.tabs.remove === 'function') await chrome.tabs.remove(tabId);
  } catch {
    // 关不掉（比如用户已经手动关了）不影响结果，名单照样摘掉
  }
}

/**
 * 一轮尝试的结果分类（四种失败分开，出问题时一眼看出是哪一环）：
 * - `ok`：读到了结果而且条目够；
 * - `no-page`：标签里的页面没出来（注入一直失败或到上限没成功过一次）；
 * - `no-container`：页面出来了，但关注列表容器一直没出现（没登录 / 被挡 / 页面结构变了）；
 * - `hidden-tab`：页面在看不见的标签里（`document.visibilityState = 'hidden'`），列表不会加载完整，
 *   这一轮不采（实测：隐藏标签滚满 120 轮仍只有 9 条），改用前台标签再试；
 * - `incomplete`：容器有了、也读到了，但条目没加载完整；
 * - `no-result`：注入跑成了却读不出形状对的结果。
 */
interface AttemptOutcome {
  kind: 'ok' | 'no-page' | 'no-container' | 'hidden-tab' | 'incomplete' | 'no-result';
  /** 一句白话说明（进 steps 与失败提示） */
  text: string;
  collection: StripchatFollowCollection | null;
}

/** 往标签页注入一次采集，返回重建后的结果；注入无回传或形状不对都回 null。 */
async function collectOnce(target: FollowsTarget, args: Record<string, unknown>): Promise<StripchatFollowCollection | null> {
  const results = await chrome.scripting.executeScript({
    target: { tabId: target.tabId },
    func: collectStripchatFollows,
    args: [args],
  });
  return projectCollection(results?.[0]?.result as StripchatFollowCollection | undefined);
}

/**
 * 在一个标签上跑一轮：先等关注列表容器出现 → 注入采集 → 判条目够不够。
 * 任何一步不成都把事实记进 steps、把分类写进返回值，不把异常往外抛。
 */
async function attemptCollect(
  target: FollowsTarget,
  args: Record<string, unknown>,
  steps: string[],
  readout: ReadinessReadout,
): Promise<AttemptOutcome> {
  const ready = await waitForFollowsContainer(target, steps, readout);
  if (ready === 'no-page') return { kind: 'no-page', text: '标签里的页面没出来', collection: null };
  if (ready === 'no-container') return { kind: 'no-container', text: '页面出来了，但这一页里没出现关注列表', collection: null };
  if (ready === 'hidden') {
    // 隐藏的标签不滚：浏览器不渲染它，列表不会继续加载（12-01 真站：同一枚标签隐藏时停在 67 条，
    // 切到前台滚 32 轮拿到 97 条）
    return { kind: 'hidden-tab', text: '这一页在看不见的标签里，列表不会加载完整', collection: null };
  }
  try {
    const collection = await collectOnce(target, args);
    if (collection === null) {
      steps.push(`标签 ${target.tabId} 里读回来的形状不对`);
      return { kind: 'no-result', text: '这一页里没能读出关注列表（页面的样子不认识）', collection: null };
    }
    const shortfall = describeShortfall(collection);
    if (shortfall === '') return { kind: 'ok', text: '', collection };
    // 容器在但条目没齐；万一这一步容器又消失了，按"没有容器"分
    return { kind: collection.containerFound ? 'incomplete' : 'no-container', text: shortfall, collection };
  } catch {
    // 只记事实，不回显异常文本（里面可能带页面地址之外的信息）
    steps.push(`标签 ${target.tabId} 里没能跑成采集`);
    return { kind: 'no-result', text: '这一页里没能跑成采集', collection: null };
  }
}

/** 这一轮的失败原因与一句人话提示：四种失败分开回，别共用语。 */
function failureOf(outcome: AttemptOutcome, triedForeground: boolean): { reason: StripchatFollowsFailure; message: string } {
  const seconds = Math.round(CONTAINER_WAIT_TIMEOUT_MS / 1000);
  if (outcome.kind === 'no-page') {
    return { reason: 'page-not-ready', message: `标签页开了，但页面在 ${seconds} 秒内没出来，这次没采集。过一会儿再点一次。` };
  }
  if (outcome.kind === 'no-container') {
    return {
      reason: 'follows-container-missing',
      message: triedForeground
        ? '页面已经打开，但换了前台标签也没出现关注列表。请确认这个浏览器里已经登录 StripChat，再点一次。'
        : '页面已经打开，但这一页里没出现关注列表。请确认这个浏览器里已经登录 StripChat，再点一次。',
    };
  }
  if (outcome.kind === 'hidden-tab') {
    return { reason: 'follows-not-loaded', message: '这一页在看不见的浏览器标签里，列表加载不完整。再点一次就会把它显示出来采集。' };
  }
  if (outcome.kind === 'no-result') {
    return { reason: 'collect-failed', message: `${outcome.text}，这次没采集。` };
  }
  if (triedForeground) {
    return { reason: 'follows-not-loaded', message: `已经换到前台标签又试了一轮，这一页还是没加载完整（${outcome.text}）。等列表全部显示出来后再点一次。` };
  }
  if (outcome.kind === 'incomplete') {
    // 这一类换前台没用（实测前后台加载一样），只说清"还没全出来"和下一步
    return { reason: 'follows-not-loaded', message: `这一页的列表还没全部出来（${outcome.text}）。再点一次试试；关注很多时可能要等一会儿。` };
  }
  return { reason: 'follows-not-loaded', message: `这一页要显示出来才能加载完整（${outcome.text}）。请打开 StripChat 的关注页，等列表全部显示后，再回来点一次。` };
}

/**
 * 判"渲染不足"（第三级的触发条件，四条写死，命中任一就算）：
 * 1. 没找到关注列表容器（containerFound=false）；
 * 2. 轮次用完还没追平（truncated=true）；
 * 3. 页面自报了总数、渲染数不够、且页面自己说还没加载完（morePending=true）；
 * 4. 页面自报了总数，而渲染出的条目数比它少两成以上、差额还超过 2 条。
 * 返回一句白话说明；不缺的时候返回空字符串。
 * "页面没出来 / 容器没出现 / 注入读不出东西"这三种不进这里，在 attemptCollect 里分开判。
 */
function describeShortfall(collection: StripchatFollowCollection | null): string {
  if (collection === null) return '页面没能读出关注列表';
  if (!collection.containerFound) return '这一页里没找到关注列表';
  if (collection.finishedBy === 'hit-limit' || collection.truncated) return '没滚完：到了轮数/时间上限时页面还在长';
  // 主判据：这一轮必须"确认滚完"（滚到底且高度与条数都稳住，或达到页面自报总数）
  if (!collection.finished) return `没确认滚完（完成来路：${collection.finishedBy}）`;
  const announced = collection.announcedTotal;
  // 总数未知（这站就不自报）时，"比自报少两成"这条兜底等于没装：能不能放行只看上面的滚完判据
  if (typeof announced !== 'number' || announced <= 0) return '';
  if (collection.renderedCount >= announced) return '';
  if (collection.morePending) return `页面自报 ${announced} 条，标签里只出来 ${collection.renderedCount} 条，页面说还没加载完`;
  const allowedGap = Math.max(SHORTFALL_TOLERANCE, Math.floor(announced * (1 - SHORTFALL_RATIO)));
  if (announced - collection.renderedCount > allowedGap) return `页面自报 ${announced} 条，标签里只出来 ${collection.renderedCount} 条，差得有点多`;
  return '';
}

/** 每轮尝试的读数各算各的（返回里给的是最后一次用到的那一轮）。 */
function freshReadout(): ReadinessReadout {
  return { probes: 0, waitedMs: 0, pageReached: false, containerFound: false, anchor: '', itemRoots: 0, readyState: '', visibility: '' };
}

/** 组装返回里的标签诊断（每一级都记进了 steps；就绪过程的四项读数用最后一次尝试的）。 */
function buildTrace(
  target: FollowsTarget | null,
  collection: StripchatFollowCollection | null,
  opened: Set<number>,
  steps: string[],
  readout: ReadinessReadout,
): StripchatFollowsTabTrace {
  const level = target?.level ?? 'none';
  const openedBy = target?.openedBy ?? 'user';
  const tabId = target?.tabId ?? null;
  return {
    level,
    openedBy,
    tabId,
    // 自己开的标签：还留在 opened 里就是没关（正常路径不该出现）；已经关掉的不在这儿记
    tabClosed: openedBy === 'extension' ? tabId !== null && !opened.has(tabId) : false,
    pageReached: readout.pageReached,
    containerFound: readout.containerFound,
    anchor: readout.anchor,
    probes: readout.probes,
    readyWaitMs: readout.waitedMs,
    visibility: readout.visibility,
    finished: collection?.finished === true,
    finishedBy: projectFinishedBy(collection?.finishedBy),
    rounds: collection?.rounds ?? 0,
    itemCount: collection?.items.length ?? 0,
    renderedCount: collection?.renderedCount ?? 0,
    announcedTotal: typeof collection?.announcedTotal === 'number' ? collection.announcedTotal : null,
    morePending: collection?.morePending === true,
    truncated: collection?.truncated === true,
    steps,
  };
}

export async function runStripchatFollowsCollect(
  message: unknown,
  sender: chrome.runtime.MessageSender,
): Promise<StripchatFollowsResponse> {
  const steps: string[] = [];
  const opened = new Set<number>();
  const closeAll = async (): Promise<void> => {
    for (const tabId of Array.from(opened)) await closeOwnTab(tabId, opened);
  };
  try {
    if (!isStripchatFollowsRequest(message)) return { ok: false, reason: 'collect-failed' };
    if (!isExtensionSender(sender)) return { ok: false, reason: 'not-extension-page' };
    if (typeof chrome?.scripting?.executeScript !== 'function' || !chrome.tabs?.query) return { ok: false, reason: 'not-injectable' };
    const fallback: StripchatFollowsFallback = message.tabFallback === 'hint' ? 'hint' : 'foreground';
    const args = collectArgs(message);

    // 一级：用现成的关注页标签；二级：都没有就自己开一个后台标签
    let target = await findExistingFollowsTab(steps);
    if (target === null) {
      target = await openFollowsTab(false, steps, opened);
      if (target === null) {
        const response: StripchatFollowsResponse = { ok: false, reason: 'no-tab-available', message: '开不出 StripChat 关注页的标签页，稍后再点一次', tab: buildTrace(null, null, opened, steps, freshReadout()) };
        await closeAll();
        return response;
      }
    }

    // 在第一级/二级拿到的标签里试一轮（就绪看容器，不看标签状态）
    let readout = freshReadout();
    let outcome = await attemptCollect(target, args, steps, readout);

    // 三级：页面没出来 / 没有列表容器 / 标签是看不见的（visibility=hidden）⇒ 换前台标签再试一次。
    // 真站 12-01 实测：扩展用 active:false 自开的标签里 `document.visibilityState` 就是 hidden，
    // 滚动滚满 120 轮也只有 9 条 ⇒ 这种一轮不值得再滚，直接把页面显示出来再采。
    // 已经看得见但条目没滚完的（visible + hit-limit）不换前台：换标签不会多出条目，按没加载完返回。
    if (outcome.kind !== 'ok') {
      const worthRetrying = outcome.kind === 'no-page' || outcome.kind === 'no-container' || outcome.kind === 'hidden-tab';
      if (fallback === 'hint' || !worthRetrying) {
        steps.push(!worthRetrying
          ? `不再重试：页面已经是显示状态，列表却没加载完，换标签也不会多出来——${outcome.text}`
          : `三级：按设置不再自动重试——${outcome.text}`);
        if (target.openedBy === 'extension') await closeOwnTab(target.tabId, opened);
        const failure = failureOf(outcome, false);
        const response: StripchatFollowsResponse = { ok: false, reason: failure.reason, message: failure.message, tab: buildTrace(target, outcome.collection, opened, steps, readout) };
        await closeAll();
        return response;
      }
      steps.push(`三级：${outcome.text}，把这一页显示出来再试一次`);
      const previous = target;
      // 不再另开一枚标签：同一枚标签切到前台就行。真站实测另开一枚会重复加载同一页，
      // 第二次加载反而一条关注都没渲染出来（12-01 读数：前台新标签 rounds=120 / 条目 0）
      const next: FollowsTarget = { ...previous };
      if (typeof chrome.tabs.update === 'function') {
        try {
          await chrome.tabs.update(previous.tabId, { active: true });
          steps.push(`三级：把标签 ${previous.tabId} 切到前台，让页面正常渲染`);
        } catch {
          steps.push('三级：切不到前台，就地再试一轮');
        }
      } else {
        steps.push('三级：切不到前台，就地再试一轮');
      }
      if (previous.level === 'opened-background') next.level = 'opened-foreground';
      target = next;
      readout = freshReadout();
      outcome = await attemptCollect(target, args, steps, readout);
      if (target.openedBy === 'extension') await closeOwnTab(target.tabId, opened);
      if (outcome.kind !== 'ok') {
        steps.push(`前台标签还是不行——${outcome.text}`);
        const failure = failureOf(outcome, true);
        const response: StripchatFollowsResponse = { ok: false, reason: failure.reason, message: failure.message, tab: buildTrace(target, outcome.collection, opened, steps, readout) };
        await closeAll();
        return response;
      }
    }

    if (target.openedBy === 'extension') await closeOwnTab(target.tabId, opened);
    const collection = outcome.collection;
    if (collection === null) {
      // 分类是 ok 却没带结果：不该出现，按读不出结果回，绝不空手当成功
      const failure = failureOf({ kind: 'no-result', text: '这一页里没能读出关注列表', collection: null }, true);
      const response: StripchatFollowsResponse = { ok: false, reason: failure.reason, message: failure.message, tab: buildTrace(target, null, opened, steps, readout) };
      await closeAll();
      return response;
    }
    let host = '';
    try { host = new URL(target.url).hostname; } catch { host = ''; }
    const response: StripchatFollowsResponse = { ok: true, collection, host, tab: buildTrace(target, collection, opened, steps, readout) };
    await closeAll();
    return response;
  } catch {
    // 只回原因码，不回显异常文本（里面可能带页面地址之外的信息）
    const response: StripchatFollowsResponse = { ok: false, reason: 'collect-failed', tab: buildTrace(null, null, opened, steps, freshReadout()) };
    await closeAll();
    return response;
  } finally {
    // 兜底：任何一条返回路径上，自己开的标签都不许留在浏览器里
    void closeAll();
  }
}
