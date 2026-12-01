/**
 * @file stripchatFollows.ts
 * @description StripChat 关注页采集：锚定收藏容器取条目，读平台编号/用户名/头像/显示名
 * @module features/siteSupport/adapters
 *
 * 实现依据 2026-12-01 结构探针取回的真实形态（见 .trellis 任务线 research 文档）：
 * - 条目 `div.ModelListPrimitives__itemRoot`，锚定必须在收藏容器（`div.FavoritesList` 或它的
 *   `list-items-container` 包装）之内——侧栏另有成组重复的结构，按"重复最多的兄弟组"取条目
 *   会把侧栏导航当关注列表，所以容器找不到时直接报"没找到容器"，绝不退回全局扫描。
 * - 条目内 `a[data-model-id]` 是平台不可变编号（观测形态：8 位纯数字），改名跟随的凭据；
 *   `a[href]` 尾段是当前用户名；`img.image-background` 的 src 是头像、alt 疑似显示名。
 * - 类名带 `__xxx#哈希` 形态的运行时后缀（CSS Modules 风格）：匹配只认 `名字` 本身或
 *   `名字#` 开头，绝不把某一次观测到的后缀写死——后缀变一次解析就全瞎是不允许的。
 *
 * `collectStripchatFollows` 与结构探针同一个纪律：**自包含函数**，函数体内不引用任何模块顶层
 * 标识，可被 chrome.scripting.executeScript({ func, args }) 整段注入页面执行；注入参数必须是
 * 纯 JSON，所以滚动节奏全部走 options，不留闭包。
 * 采集只由用户动作触发（扩展页控制台入口发起），没有定时器，也不会自动周期跑。
 */

/** 采集结果结构版本（函数体内写死的镜像值，用例钉住一致）。 */
export const STRIPCHAT_FOLLOWS_SCHEMA_VERSION = 1;

/** 一个关注条目。全部字段是可序列化字符串，直接给合并层用。 */
export interface StripchatFollowEntry {
  /** 用户名（href 尾段，原样保留大小写） */
  userName: string;
  /** 平台内不随用户名变的编号（data-model-id）；条目没有就是 undefined */
  platformStableId?: string;
  /** 当前主页绝对地址 */
  profileUrl?: string;
  /** 头像绝对地址 */
  avatarUrl?: string;
  /** 图片 alt 的显示名（疑似显示名，语义待真页确认；合并层只透传计数，不拿它当身份） */
  displayName?: string;
}

/** 采集计数与完整性标记；界面与报告先看这些数，再看条目本身。 */
export interface StripchatFollowCollection {
  schemaVersion: number;
  /** 收藏容器是否找到；false = 这一页不是（或不再是）认识的关注页，items 必为空 */
  containerFound: boolean;
  /** 容器里渲染出来的条目数（含退化条目） */
  renderedCount: number;
  /** 完整可用的条目 */
  items: StripchatFollowEntry[];
  /** 缺 data-model-id 的条目数（只按用户名对齐回填，绝不参与自动改名跟随） */
  missingStableId: number;
  /** 连用户名都拿不到的条目数（结构不认识，宁可不收） */
  missingUserName: number;
  /** 同一编号或同一用户名重复出现被丢弃的条目数 */
  duplicateDropped: number;
  /** 页面宣告的总数（aria-setsize / data-total 一类）；拿不到就是 null */
  announcedTotal: number | null;
  /** 页面说有更多但没渲染完（宣告数 > 渲染数，或"加载更多"哨兵未完成） */
  morePending: boolean;
  /** 轮次用尽仍未追平：结果不完整，调用方必须按错误上报，不许当全量写库 */
  truncated: boolean;
  /** 实际执行的滚动轮数 */
  rounds: number;
}

/** 注入执行的参数（纯 JSON，可被 executeScript 序列化；滚动节奏可注入）。 */
export interface StripchatCollectOptions {
  /** 最多滚几轮（默认 40） */
  maxRounds?: number;
  /** 每轮滚动后等待多少毫秒再数条目（默认 400） */
  settleMs?: number;
  /** 连续几轮条目数不再变化算加载完（默认 3） */
  stableRounds?: number;
  /** 是否滚动（默认滚动；'none' 只读当前渲染，供诊断） */
  scroll?: 'page' | 'none';
  /** 诊断/用例用：采集锚点换成指定元素（注入执行时不传，走页面全局 document） */
  root?: unknown;
}

/**
 * 只判"关注列表容器出现了没有"的就绪探针的返回值。
 */
export interface StripchatFollowsProbe {
  /** `document.readyState`（用于认出"页面骨架已到位但列表还没渲染"） */
  readyState: string;
  /** 页面有没有 body（注入到还没提交文档时拿不到） */
  hasBody: boolean;
  /** 页面正文字符数（只用来分"空白页"与"有内容的页"，不判语义） */
  bodyTextLength: number;
  /** 关注列表容器是否出现（三处锚点任一命中） */
  containerFound: boolean;
  /** 命中的锚点名；没命中是空串 */
  anchor: string;
  /** 页面上已渲染的条目根数量（只数个数，不解析条目） */
  itemRoots: number;
  /** 当前页面地址（被踢去登录页/验证页时靠它认；截断防超长） */
  url: string;
}

/**
 * 就绪探针：自包含函数，可整段注入页面执行；体内只引用页面全局，参数无。
 *
 * 为什么需要它：StripChat 关注页挂着直播长连接，标签状态可能一直不到 `complete`，
 * 拿状态当"能用"会一直白等；而列表容器出现才是"这一页可以采了"的真信号
 * （12-01 有头真站实测：不等状态、等容器，页面能渲染出 66→97 个条目根）。
 * 锚点写法与 `collectStripchatFollows` 的容器定位同一套（类名本身或 `名字#` 前缀），
 * 但这里**只数存在性，不解析任何条目**——采集解析规则与字段口径一条没动。
 */
export function probeStripchatFollowsPage(): StripchatFollowsProbe {
  const hasClass = (el: Element, name: string): boolean => {
    for (let index = 0; index < el.classList.length; index += 1) {
      const token = el.classList[index];
      if (token === name || (typeof token === 'string' && token.startsWith(name + '#'))) return true;
    }
    return false;
  };
  // 先用属性包含筛掉绝大多数元素，再按类名逐个核 token：整页扫 classList 太贵，包含匹配又会误命中同前缀的别的类
  const countByClass = (name: string): number => {
    let hit = 0;
    const guess = document.querySelectorAll(`[class*="${name}"]`);
    for (let index = 0; index < guess.length; index += 1) if (hasClass(guess[index], name)) hit += 1;
    return hit;
  };
  const favorites = countByClass('FavoritesList');
  const wrappers = countByClass('list-items-container');
  const roots = countByClass('ModelListPrimitives__itemRoot');
  const bodyText = document.body && typeof document.body.innerText === 'string' ? document.body.innerText : '';
  return {
    readyState: typeof document.readyState === 'string' ? document.readyState : '',
    hasBody: !!document.body,
    bodyTextLength: bodyText.length,
    containerFound: favorites > 0 || wrappers > 0 || roots > 0,
    anchor: favorites > 0 ? 'FavoritesList' : wrappers > 0 ? 'list-items-container' : roots > 0 ? 'ModelListPrimitives__itemRoot' : '',
    itemRoots: roots,
    url: typeof location === 'object' ? String(location.href || '').slice(0, 240) : '',
  };
}

/**
 * 在页面里跑一次完整采集（含滚动加载）。自包含：体内只引用参数与页面全局。
 */
export async function collectStripchatFollows(options?: StripchatCollectOptions): Promise<StripchatFollowCollection> {
  const SCHEMA_VERSION = 1;
  const maxRounds = typeof options?.maxRounds === 'number' && options.maxRounds > 0 ? Math.floor(options.maxRounds) : 40;
  const settleMs = typeof options?.settleMs === 'number' && options.settleMs >= 0 ? Math.floor(options.settleMs) : 400;
  const stableRounds = typeof options?.stableRounds === 'number' && options.stableRounds > 0 ? Math.floor(options.stableRounds) : 3;
  const scrollMode = options?.scroll === 'none' ? 'none' : 'page';

  // 类名形态匹配：CSS Modules 可能给类名追加 #哈希 后缀；只认名字本身或 名字# 前缀
  const hasClass = (el: Element, name: string): boolean => {
    for (let index = 0; index < el.classList.length; index += 1) {
      const token = el.classList[index];
      if (token === name || (typeof token === 'string' && token.startsWith(name + '#'))) return true;
    }
    return false;
  };
  const findAllByClass = (scope: Element, name: string): Element[] => {
    const out: Element[] = [];
    const all = scope.querySelectorAll('*');
    for (let index = 0; index < all.length; index += 1) {
      if (hasClass(all[index], name)) out.push(all[index]);
    }
    return out;
  };
  const collectItems = (container: Element): Element[] => {
    const matched = findAllByClass(container, 'ModelListPrimitives__itemRoot');
    // 嵌套的同形条目只收外层：同一个人在一张卡里出现两次会让计数和去重都变糟
    return matched.filter(el => !matched.some(other => other !== el && other.contains(el)));
  };
  const locateContainer = (scope: Element): Element | null => {
    // 关注页锚点：先 FavoritesList（收藏列表本体），再它的 list-items-container 包装，
    // 再接受 FavoritesList 语义的另一写法（favorites + editable-list 同时出现）。
    // 找不到就返回 null——绝不按"重复最多的兄弟组"退回全局，那是侧栏干扰的入口。
    const favorites = findAllByClass(scope, 'FavoritesList');
    for (const el of favorites) if (collectItems(el).length > 0) return el;
    if (favorites.length > 0) return favorites[0];
    const wrappers = findAllByClass(scope, 'list-items-container');
    for (const el of wrappers) if (collectItems(el).length > 0) return el;
    const all = scope.querySelectorAll('*');
    for (let index = 0; index < all.length; index += 1) {
      const el = all[index];
      if (hasClass(el, 'favorites') && hasClass(el, 'editable-list') && collectItems(el).length > 0) return el;
    }
    return null;
  };

  const absolutize = (raw: string | null): string => {
    if (!raw) return '';
    try {
      return new URL(raw, location.href).href;
    } catch {
      return '';
    }
  };
  const httpOnly = (raw: string): string => /^https?:\/\//i.test(raw) ? raw : '';

  const readEntry = (el: Element): { entry: StripchatFollowEntry | null; missingStable: boolean; missingName: boolean } => {
    const link = el.querySelector('a[data-model-id]') ?? el.querySelector('a[href]');
    const stableRaw = link?.getAttribute('data-model-id')?.trim() ?? '';
    // 编号形态按观测钉死为"纯数字"；变成别的形态是页面改版，宁可当缺失也不能塞进身份表
    const platformStableId = /^\d{4,16}$/.test(stableRaw) ? stableRaw : '';
    const hrefRaw = link?.getAttribute('href')?.trim() ?? '';
    // href 尾段 = 当前用户名；目录型路径的尾段不是用户名，宁缺勿错
    const tail = hrefRaw.replace(/[?#].*$/, '').replace(/\/+$/, '').split('/').pop() ?? '';
    const userName = tail && tail.length <= 64 && !/[/\s%]/.test(tail) ? tail : '';
    if (!userName) return { entry: null, missingStable: !platformStableId, missingName: true };
    const img = el.querySelector('img.image-background') ?? el.querySelector('img[src]');
    const avatar = httpOnly(absolutize(img?.getAttribute('src') ?? null));
    const alt = (img?.getAttribute('alt') ?? '').trim();
    const profileUrl = httpOnly(absolutize(hrefRaw));
    return {
      entry: {
        userName,
        ...(platformStableId ? { platformStableId } : {}),
        ...(profileUrl ? { profileUrl } : {}),
        ...(avatar ? { avatarUrl: avatar } : {}),
        ...(alt && alt.length <= 64 ? { displayName: alt } : {}),
      },
      missingStable: !platformStableId,
      missingName: false,
    };
  };

  const readAnnounced = (container: Element, itemNodes: Element[]): number | null => {
    // 页面宣告总数的信号只取属性数字：aria-setsize（列表语义）、data-total / data-total-count。
    // 哪个信号真存在要等真页核实（见任务线报告）；这里宁可报 null 也不读任何文案。
    let best: number | null = null;
    const take = (value: string | null) => {
      const parsed = Number(value);
      if (Number.isFinite(parsed) && parsed >= 0 && (best === null || parsed > best)) best = parsed;
    };
    take(container.getAttribute('aria-setsize'));
    take(container.getAttribute('data-total'));
    take(container.getAttribute('data-total-count'));
    const declared = container.querySelectorAll('[aria-setsize], [data-total], [data-total-count]');
    for (let index = 0; index < declared.length; index += 1) {
      const node = declared[index];
      take(node.getAttribute('aria-setsize'));
      take(node.getAttribute('data-total'));
      take(node.getAttribute('data-total-count'));
    }
    for (let index = 0; index < itemNodes.length; index += 1) take(itemNodes[index].getAttribute('aria-setsize'));
    return best;
  };

  const hasMoreSignal = (container: Element): boolean => {
    // "还有更多"的可见信号：哨兵/加载更多节点存在且没标记完成；我们只等它自己加载，不代点
    const candidates = container.querySelectorAll('[class]');
    for (let index = 0; index < candidates.length; index += 1) {
      const el = candidates[index];
      if (!(hasClass(el, 'infinite-scroll-sentinel') || hasClass(el, 'load-more') || hasClass(el, 'loading-more') || hasClass(el, 'show-more'))) continue;
      if (el.getAttribute('data-done') !== 'true') return true;
    }
    return false;
  };

  const snapshot = () => {
    const scope: Element = options?.root instanceof Element ? (options.root as Element) : document.documentElement;
    const container = locateContainer(scope);
    if (!container) {
      return { containerFound: false, renderedCount: 0, items: [] as StripchatFollowEntry[], missingStableId: 0, missingUserName: 0, duplicateDropped: 0, announcedTotal: null as number | null, morePending: false };
    }
    const anchors = collectItems(container);
    const items: StripchatFollowEntry[] = [];
    let missingStableId = 0;
    let missingUserName = 0;
    let duplicateDropped = 0;
    const seenStable = new Set<string>();
    const seenNames = new Set<string>();
    for (const node of anchors) {
      const read = readEntry(node);
      if (read.missingName) { missingUserName += 1; continue; }
      const entry = read.entry as StripchatFollowEntry;
      if (entry.platformStableId) {
        if (seenStable.has(entry.platformStableId)) { duplicateDropped += 1; continue; }
        seenStable.add(entry.platformStableId);
      }
      // 同一用户名同屏出现两次也去重：宁缺勿重，重复只会让合并层面对不上号
      const key = entry.userName.toLowerCase();
      if (seenNames.has(key)) { duplicateDropped += 1; continue; }
      seenNames.add(key);
      if (!entry.platformStableId) missingStableId += 1;
      items.push(entry);
    }
    return {
      containerFound: true,
      renderedCount: anchors.length,
      items,
      missingStableId,
      missingUserName,
      duplicateDropped,
      announcedTotal: readAnnounced(container, anchors),
      morePending: hasMoreSignal(container),
    };
  };

  const sleep = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

  let rounds = 0;
  let lastCount = -1;
  let stable = 0;
  let snap = snapshot();
  while (scrollMode === 'page' && snap.containerFound && rounds < maxRounds) {
    const pendingByCount = snap.announcedTotal !== null && snap.renderedCount < snap.announcedTotal;
    if (!pendingByCount && !snap.morePending && snap.renderedCount > 0 && snap.renderedCount === lastCount) {
      stable += 1;
      if (stable >= stableRounds) break;
    } else {
      stable = 0;
    }
    lastCount = snap.renderedCount;
    window.scrollTo(0, document.documentElement.scrollHeight || 0);
    await sleep(settleMs);
    rounds += 1;
    snap = snapshot();
  }
  const stillPending = (snap.announcedTotal !== null && snap.renderedCount < snap.announcedTotal) || snap.morePending;
  return {
    schemaVersion: SCHEMA_VERSION,
    containerFound: snap.containerFound,
    renderedCount: snap.renderedCount,
    items: snap.items,
    missingStableId: snap.missingStableId,
    missingUserName: snap.missingUserName,
    duplicateDropped: snap.duplicateDropped,
    announcedTotal: snap.announcedTotal,
    morePending: snap.morePending || stillPending,
    truncated: rounds >= maxRounds && stillPending,
    rounds,
  };
}
