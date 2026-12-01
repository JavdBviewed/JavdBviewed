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
 * 用户不需要先把关注页切到前台。标签是谁开的、用完关没关、走到第几级、拿到多少条，
 * 全写进返回的 `tab` 里；自己开的标签在任何一条返回路径上都会关掉。
 * 结果不写日志、不落存储，只回给发起方；本入口不授权任何原站写入。
 */
import { collectStripchatFollows, type StripchatFollowCollection, type StripchatFollowEntry } from '../../features/siteSupport/adapters/stripchatFollows';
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

/** 开完标签后等页面加载完的上限（毫秒）：到点就作罢，不留周期任务，也不会自动再采集。 */
const TAB_READY_TIMEOUT_MS = 20000;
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

/** 等标签页加载完：只等这一个标签的 complete，最多等 TAB_READY_TIMEOUT_MS；已经加载完的直接过。 */
function waitTabReady(tabId: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (value: boolean): void => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      chrome.tabs.onUpdated.removeListener(onUpdated);
      resolve(value);
    };
    const onUpdated = (updatedTabId: number, changeInfo: chrome.tabs.OnUpdatedInfo): void => {
      if (updatedTabId === tabId && changeInfo.status === 'complete') finish(true);
    };
    if (typeof chrome?.tabs?.onUpdated?.addListener !== 'function') {
      resolve(false);
      return;
    }
    timer = setTimeout(() => finish(false), TAB_READY_TIMEOUT_MS);
    chrome.tabs.onUpdated.addListener(onUpdated);
    if (typeof chrome.tabs.get === 'function') {
      void Promise.resolve(chrome.tabs.get(tabId))
        .then((tab) => { if (tab && tab.status === 'complete') finish(true); })
        .catch(() => { /* 读不到状态就继续等事件 */ });
    }
  });
}

/**
 * 标签页是否已经可用：complete 直接过，loading 就等一会儿；等不到就回 false（这一页这次不能用）。
 */
async function ensureTabReady(target: FollowsTarget): Promise<boolean> {
  if (typeof chrome.tabs.get !== 'function') return true;
  let status = '';
  try {
    const fresh = await chrome.tabs.get(target.tabId);
    status = typeof fresh?.status === 'string' ? fresh.status : '';
  } catch {
    return false;
  }
  if (status === 'complete') return true;
  if (status === 'loading') return await waitTabReady(target.tabId);
  return false;
}

/**
 * 一级：在所有窗口里按 URL 找用户本来开着的关注页标签。
 * 多个命中时的选择规则（写死，不随机）：
 * 1. `lastAccessed` 新的赢（最近看过的那个；拿不到这个字段的排最后）；
 * 2. 不分高下时比标签编号，编号大的赢（Chrome 的标签编号按创建递增，等价于"后开的那个"）；
 * 3. 再并列就取窗口编号小的、标签位置靠前的（同一次结果稳定，重跑不变）。
 */
function pickMostRecent(tabs: chrome.tabs.Tab[]): chrome.tabs.Tab | null {
  let best: chrome.tabs.Tab | null = null;
  for (const tab of tabs) {
    if (best === null) { best = tab; continue; }
    const leftSeen = typeof tab.lastAccessed === 'number' ? tab.lastAccessed : -1;
    const rightSeen = typeof best.lastAccessed === 'number' ? best.lastAccessed : -1;
    if (leftSeen !== rightSeen) { if (leftSeen > rightSeen) best = tab; continue; }
    const leftId = typeof tab.id === 'number' ? tab.id : -1;
    const rightId = typeof best.id === 'number' ? best.id : -1;
    if (leftId !== rightId) { if (leftId > rightId) best = tab; continue; }
    const leftWindow = typeof tab.windowId === 'number' ? tab.windowId : Number.MAX_SAFE_INTEGER;
    const rightWindow = typeof best.windowId === 'number' ? best.windowId : Number.MAX_SAFE_INTEGER;
    if (leftWindow !== rightWindow) { if (leftWindow < rightWindow) best = tab; continue; }
    if ((typeof tab.index === 'number' ? tab.index : Number.MAX_SAFE_INTEGER) < (typeof best.index === 'number' ? best.index : Number.MAX_SAFE_INTEGER)) best = tab;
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
  steps.push(matches.length > 1
    ? `一级：${matches.length} 个关注页标签里取了最近看过的那个（标签 ${tabId}）`
    : `一级：用你本来开着的关注页标签（标签 ${tabId}）`);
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

/** 一轮尝试的结果：ok = 读到了采集结果；not-ready = 页面没加载完；no-result = 注入没跑成或形状不认识。 */
interface AttemptOutcome {
  state: 'ok' | 'not-ready' | 'no-result';
  collection: StripchatFollowCollection | null;
}

/** 往标签页注入一次采集，返回重建后的结果；页面没就绪或注入无回传都回 null。 */
async function collectOnce(target: FollowsTarget, args: Record<string, unknown>): Promise<StripchatFollowCollection | null> {
  const results = await chrome.scripting.executeScript({
    target: { tabId: target.tabId },
    func: collectStripchatFollows,
    args: [args],
  });
  return projectCollection(results?.[0]?.result as StripchatFollowCollection | undefined);
}

/** 在一个标签上跑一轮：等就绪 → 注入 → 重建结果；任何一步不成都把原因记进 steps，不把异常往外抛。 */
async function attemptCollect(target: FollowsTarget, args: Record<string, unknown>, steps: string[]): Promise<AttemptOutcome> {
  const seconds = Math.floor(TAB_READY_TIMEOUT_MS / 1000);
  if (!(await ensureTabReady(target))) {
    steps.push(`标签 ${target.tabId} 在 ${seconds} 秒内没加载完`);
    return { state: 'not-ready', collection: null };
  }
  try {
    const collection = await collectOnce(target, args);
    if (collection === null) {
      steps.push(`标签 ${target.tabId} 里读回来的形状不对`);
      return { state: 'no-result', collection: null };
    }
    return { state: 'ok', collection };
  } catch {
    // 只记事实，不回显异常文本（里面可能带页面地址之外的信息）
    steps.push(`标签 ${target.tabId} 里没能跑成采集`);
    return { state: 'no-result', collection: null };
  }
}

/** 这一轮能不能用：能用就看条目够不够，不能用就把"不能用"翻译成一句白话。 */
function shortfallOf(outcome: AttemptOutcome): string {
  if (outcome.state === 'not-ready') return '标签里的页面没加载完';
  if (outcome.state === 'no-result') return '这一页里没能读出关注列表';
  return describeShortfall(outcome.collection);
}

/** 最后一次的失败原因：加载不出来 / 读不出结果 / 读出来了但没加载完，三种分开回。 */
function failureOf(outcome: AttemptOutcome, shortfall: string, triedForeground: boolean): { reason: StripchatFollowsFailure; message: string } {
  const seconds = Math.floor(TAB_READY_TIMEOUT_MS / 1000);
  if (outcome.state === 'not-ready') {
    return { reason: 'page-not-ready', message: `标签页打开了，但页面在 ${seconds} 秒内没加载完，这次没采集。等页面显示出来再点一次。` };
  }
  if (outcome.state === 'no-result') {
    return { reason: 'collect-failed', message: '这一页里没能读出关注列表（页面的样子不认识），这次没采集。' };
  }
  if (triedForeground) {
    return { reason: 'follows-not-loaded', message: `已经换到前台标签又试了一轮，这一页还是没加载完整（${shortfall}）。等列表全部显示出来后再点一次。` };
  }
  return { reason: 'follows-not-loaded', message: `这一页要显示出来才能加载完整（${shortfall}）。请打开 StripChat 的关注页，等列表全部显示后，再回来点一次。` };
}

/**
 * 判"渲染不足"（第三级的触发条件，四条写死，命中任一就算）：
 * 1. 没找到关注列表容器（containerFound=false）；
 * 2. 轮次用完还没追平（truncated=true）；
 * 3. 页面自报了总数、渲染数不够、且页面自己说还没加载完（morePending=true）；
 * 4. 页面自报了总数，而渲染出的条目数比它少两成以上、差额还超过 2 条。
 * 返回一句白话说明；不缺的时候返回空字符串。
 * 另外两种"这一轮根本没结果"（页面没加载完 / 注入读不出东西）在 shortfallOf 里判，不在这儿。
 */
function describeShortfall(collection: StripchatFollowCollection | null): string {
  if (collection === null) return '页面没能读出关注列表';
  if (!collection.containerFound) return '这一页里没找到关注列表';
  if (collection.truncated) return '滚到底了还没加载完（轮次用尽）';
  const announced = collection.announcedTotal;
  if (typeof announced !== 'number' || announced <= 0) return '';
  if (collection.renderedCount >= announced) return '';
  if (collection.morePending) return `页面自报 ${announced} 条，标签里只出来 ${collection.renderedCount} 条，页面说还没加载完`;
  const allowedGap = Math.max(SHORTFALL_TOLERANCE, Math.floor(announced * (1 - SHORTFALL_RATIO)));
  if (announced - collection.renderedCount > allowedGap) return `页面自报 ${announced} 条，标签里只出来 ${collection.renderedCount} 条，差得有点多`;
  return '';
}

/** 组装返回里的标签诊断（每一级都记进了 steps）。 */
function buildTrace(target: FollowsTarget | null, collection: StripchatFollowCollection | null, opened: Set<number>, steps: string[]): StripchatFollowsTabTrace {
  const level = target?.level ?? 'none';
  const openedBy = target?.openedBy ?? 'user';
  const tabId = target?.tabId ?? null;
  return {
    level,
    openedBy,
    tabId,
    // 自己开的标签：还留在 opened 里就是没关（正常路径不该出现）；已经关掉的不在这儿记
    tabClosed: openedBy === 'extension' ? tabId !== null && !opened.has(tabId) : false,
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
        const response: StripchatFollowsResponse = { ok: false, reason: 'no-tab-available', message: '开不出 StripChat 关注页的标签页，稍后再点一次', tab: buildTrace(null, null, opened, steps) };
        await closeAll();
        return response;
      }
    }

    let outcome = await attemptCollect(target, args, steps);
    let shortfall = shortfallOf(outcome);

    // 三级：标签在后台时 Chrome 会压住渲染与定时器，懒加载列表可能根本不触发——不足就换前台再试
    if (shortfall !== '') {
      if (fallback === 'hint') {
        steps.push(`三级：按设置不再自动重试——${shortfall}`);
        if (target.openedBy === 'extension') await closeOwnTab(target.tabId, opened);
        const failure = failureOf(outcome, shortfall, false);
        const response: StripchatFollowsResponse = { ok: false, reason: failure.reason, message: failure.message, tab: buildTrace(target, outcome.collection, opened, steps) };
        await closeAll();
        return response;
      }
      steps.push(`三级：${shortfall}，改用前台标签再试一次`);
      const previous = target;
      let next: FollowsTarget | null;
      if (previous.openedBy === 'extension') {
        // 自己开的后台标签先关掉，再开一个前台标签从头加载（沿用"自开的标签必须关掉"）
        await closeOwnTab(previous.tabId, opened);
        next = await openFollowsTab(true, steps, opened);
      } else {
        // 用户本来开着的标签：只切到前台，绝不关
        await activateExistingTab(previous.tabId, steps);
        next = { ...previous, level: 'existing-tab' };
      }
      if (next === null) {
        const response: StripchatFollowsResponse = { ok: false, reason: 'no-tab-available', message: '开不出前台的关注页标签，稍后再点一次', tab: buildTrace(previous, outcome.collection, opened, steps) };
        await closeAll();
        return response;
      }
      target = next;
      outcome = await attemptCollect(target, args, steps);
      shortfall = shortfallOf(outcome);
      if (target.openedBy === 'extension') await closeOwnTab(target.tabId, opened);
      if (shortfall !== '') {
        steps.push(`前台标签还是不足——${shortfall}`);
        const failure = failureOf(outcome, shortfall, true);
        const response: StripchatFollowsResponse = { ok: false, reason: failure.reason, message: failure.message, tab: buildTrace(target, outcome.collection, opened, steps) };
        await closeAll();
        return response;
      }
    }

    if (target.openedBy === 'extension') await closeOwnTab(target.tabId, opened);
    const collection = outcome.collection;
    if (collection === null) {
      const failure = failureOf(outcome, shortfall, true);
      const response: StripchatFollowsResponse = { ok: false, reason: failure.reason, message: failure.message, tab: buildTrace(target, null, opened, steps) };
      await closeAll();
      return response;
    }
    let host = '';
    try { host = new URL(target.url).hostname; } catch { host = ''; }
    const response: StripchatFollowsResponse = { ok: true, collection, host, tab: buildTrace(target, collection, opened, steps) };
    await closeAll();
    return response;
  } catch {
    // 只回原因码，不回显异常文本（里面可能带页面地址之外的信息）
    const response: StripchatFollowsResponse = { ok: false, reason: 'collect-failed', tab: buildTrace(null, null, opened, steps) };
    await closeAll();
    return response;
  } finally {
    // 兜底：任何一条返回路径上，自己开的标签都不许留在浏览器里
    void closeAll();
  }
}
