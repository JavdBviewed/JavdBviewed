/**
 * @file stripchatFollowsHandler.test.ts
 * @description StripChat 关注页采集后台入口：三级回退找页/开页、用完关掉自开标签、渲染不足不许当完整列表
 *
 * 人名/编号/地址均为合成假值（zqfake- 前缀）。
 *
 * 这个入口不要求用户先把关注页切到前台，所以用例也不按"活动标签"给数据：
 * 一级在所有窗口按 URL 找现成的关注页标签；二级自己开后台标签；三级不足时换前台标签再试一次。
 *
 * 就绪判定看的是"页面里关注列表容器出现了没有"，不是标签状态：12-01 有头真站实测，
 * 这个站的关注页挂着直播长连接，状态可能一直不到 complete，只等状态会把整轮采集拖死。
 * 需要走完 45 秒上限的两条用例用假时钟跑，不占真实时间。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runStripchatFollowsCollect, STRIPCHAT_FOLLOWS_MESSAGE_TYPE } from '../../apps/extension/src/apps/background/stripchatFollowsHandler';
import { runStripchatFollowRound } from '../../apps/extension/src/dashboard/stripchatFollowsEntry';
import { isStripchatFollowsRequest } from '../../apps/extension/src/shared/protocols/stripchatFollowsMessage';
import { collectStripchatFollows, probeStripchatFollowsPage } from '../../apps/extension/src/features/siteSupport/adapters/stripchatFollows';
import { STRIPCHAT_FOLLOWS_URL } from '../../apps/extension/src/features/siteSupport/adapters/stripchat';

/** 一条完整的关注结果（合成数据：5 条，页面自报 5 条）。 */
function fullCollection(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    containerFound: true,
    renderedCount: 5,
    items: [
      { userName: 'zqfake-alpha', platformStableId: '70000001', profileUrl: 'https://www.stripchat.com/zqfake-alpha', avatarUrl: 'https://img.fake-cdn.example/1/2/3.jpg', displayName: 'Zqfake Alpha' },
      { userName: 'zqfake-beta', platformStableId: '70000002' },
      { userName: 'zqfake-gamma', platformStableId: '70000003' },
      { userName: 'zqfake-delta', platformStableId: '70000004' },
      { userName: 'zqfake-epsilon', platformStableId: '70000005' },
    ],
    missingStableId: 0,
    missingUserName: 0,
    duplicateDropped: 0,
    announcedTotal: 5,
    morePending: false,
    truncated: false,
    rounds: 6,
    // 采集器确认滚完才会被当完整列表（12-01 真站事故：67/97 的残缺列表被判成完整）
    finished: true,
    finishedBy: 'bottom-stable',
    ...overrides,
  };
}

/** 后台标签里常见的"渲染不足"形态：容器在但条目没跟着加载出来。 */
function partialCollection() {
  return fullCollection({ renderedCount: 2, items: fullCollection().items.slice(0, 2), announcedTotal: 40, morePending: true, rounds: 1, finished: false, finishedBy: 'hit-limit' });
}

interface StubTab {
  id: number;
  url: string;
  active?: boolean;
  status?: string;
  lastAccessed?: number;
  windowId?: number;
  index?: number;
}

interface StubOptions {
  /** 浏览器里本来开着的标签（含活动标签） */
  tabs?: StubTab[];
  /** 按标签决定采集注入回什么：默认一律回完整结果 */
  resultFor?: (tab: StubTab, injectionCount: number) => unknown;
  /** 按标签决定就绪探针回什么；回 null 表示这次注入失败（页面还没提交）。默认第一探就命中容器 */
  probeFor?: (tab: StubTab, probeCount: number) => FakeProbe | null;
  /** 自开标签创建时的加载状态（默认 complete；就绪已不看这个值，只用于造场景） */
  createdStatus?: string;
  /** 标签状态永远不到 complete 也永远不发事件（模拟挂着直播长连接的关注页） */
  neverComplete?: boolean;
  /** 自开标签时顺便抛错（模拟开页失败） */
  failCreate?: boolean;
  /** 注入时抛错（模拟页面不可注入） */
  throwOnInject?: boolean;
}

/** 探针回给后台的形状（合成值）。 */
interface FakeProbe {
  readyState: string;
  visibilityState?: string;
  hasBody: boolean;
  bodyTextLength: number;
  containerFound: boolean;
  anchor: string;
  itemRoots: number;
  url: string;
}

/** 第一探就命中关注列表容器（正常页）。 */
function readyProbe(tab: StubTab, visibility = 'visible'): FakeProbe {
  return { readyState: 'complete', hasBody: true, bodyTextLength: 4200, containerFound: true, anchor: 'FavoritesList', itemRoots: 5, url: tab.url, visibilityState: visibility };
}

/** 页面加载完了但没有列表（登录墙 / 被挡 / 结构变了）。 */
function noContainerProbe(tab: StubTab): FakeProbe {
  return { readyState: 'complete', hasBody: true, bodyTextLength: 180, containerFound: false, anchor: '', itemRoots: 0, url: tab.url, visibilityState: 'visible' };
}

/** 标签看不见（扩展自开的后台标签就是这个形态）：容器在，但页面不会继续渲染。 */
function hiddenProbe(tab: StubTab): FakeProbe {
  return readyProbe(tab, 'hidden');
}

/** 造一套最小 Chrome API 替身：记录开过哪些标签、关过哪些标签、注入打到哪个标签。 */
function makeChrome(opts: StubOptions = {}) {
  const listeners: Array<(tabId: number, changeInfo: { status?: string }) => void> = [];
  const live: StubTab[] = (opts.tabs ?? []).map(tab => ({ status: 'complete', active: false, windowId: 1, index: 0, ...tab }));
  let nextId = 100;
  const created: Array<{ properties: { url?: string; active?: boolean }; tab: StubTab }> = [];
  const removed: number[] = [];
  const activated: number[] = [];
  const injections: Array<{ tabId: number; payload: unknown; func: unknown }> = [];
  const probes: Array<{ tabId: number; count: number }> = [];
  const probeCount = new Map<number, number>();

  const chromeStub = {
    runtime: {
      id: 'test-extension-id',
      getURL: (path: string) => `chrome-extension://test-extension-id/${path}`,
      lastError: undefined,
    },
    tabs: {
      query: vi.fn(async (info: Record<string, unknown>) => {
        // 只按 URL 找的那一级会传 {}；传了活动条件就只回活动标签（这样"退回只认活动标签"的改法一定测不过）
        if (info && (info.active === true || info.currentWindow === true)) {
          return live.filter(tab => tab.active === true);
        }
        return live.slice();
      }),
      get: vi.fn(async (tabId: number) => live.find(tab => tab.id === tabId) ?? null),
      create: vi.fn(async (properties: { url?: string; active?: boolean }) => {
        if (opts.failCreate) throw new Error('Token zqfake-secret 开页失败');
        const tab: StubTab = {
          id: nextId,
          url: String(properties?.url ?? ''),
          active: properties?.active === true,
          status: opts.createdStatus ?? 'complete',
          lastAccessed: Date.now(),
          windowId: 1,
          index: live.length,
        };
        nextId += 1;
        live.push(tab);
        created.push({ properties, tab });
        if (tab.status === 'loading' && !opts.neverComplete) {
          // 下一轮微任务里报加载完（走"等事件"那条路，不靠定时器）
          queueMicrotask(() => {
            tab.status = 'complete';
            for (const listener of listeners.slice()) listener(tab.id, { status: 'complete' });
          });
        }
        return tab;
      }),
      update: vi.fn(async (tabId: number, properties: { active?: boolean }) => {
        const tab = live.find(item => item.id === tabId);
        if (tab && properties?.active === true) { tab.active = true; activated.push(tabId); }
        return tab ?? null;
      }),
      remove: vi.fn(async (tabId: number) => {
        removed.push(tabId);
        const at = live.findIndex(tab => tab.id === tabId);
        if (at >= 0) live.splice(at, 1);
      }),
      onUpdated: {
        addListener: (listener: (tabId: number, changeInfo: { status?: string }) => void) => { listeners.push(listener); },
        removeListener: (listener: (tabId: number, changeInfo: { status?: string }) => void) => {
          const at = listeners.indexOf(listener);
          if (at >= 0) listeners.splice(at, 1);
        },
      },
    },
    scripting: {
      executeScript: vi.fn(async (payload: { target: { tabId: number }; func: unknown; args: unknown[] }) => {
        const tabId = payload.target.tabId;
        const tab = live.find(item => item.id === tabId) ?? { id: tabId, url: '' };
        // 就绪探针与采集共用一个注入入口：按函数身份分开记，互不污染断言
        if (payload.func === probeStripchatFollowsPage) {
          const count = (probeCount.get(tabId) ?? 0) + 1;
          probeCount.set(tabId, count);
          probes.push({ tabId, count });
          const probe = opts.probeFor ? opts.probeFor(tab, count) : readyProbe(tab);
          if (probe === null) throw new Error('https://www.stripchat.com/favorites 注入失败: Token zqfake-secret');
          return [{ result: probe }];
        }
        if (opts.throwOnInject) throw new Error('https://www.stripchat.com/favorites 注入失败: Token zqfake-secret');
        injections.push({ tabId, payload: payload.args?.[0], func: payload.func });
        const result = opts.resultFor
          ? opts.resultFor(tab, injections.length)
          : fullCollection();
        return [{ result }];
      }),
    },
  };
  vi.stubGlobal('chrome', chromeStub);
  return { chromeStub, created, removed, activated, injections, probes, live };
}

const FOLLOWS_URL = STRIPCHAT_FOLLOWS_URL;
const dashboardSender = () => ({ id: 'test-extension-id', url: 'chrome-extension://test-extension-id/dashboard.html', tab: { id: 7 } }) as chrome.runtime.MessageSender;
const request = (extra: Record<string, unknown> = {}) => ({ type: STRIPCHAT_FOLLOWS_MESSAGE_TYPE, ...extra });

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('一级：在所有窗口按 URL 找现成的关注页标签', () => {
  it('关注页在别的窗口、且不是活动标签，也照用它采（不许要求用户先切前台）', async () => {
    const stub = makeChrome({
      tabs: [
        { id: 1, url: 'https://javdb.com/star/zqfake', active: true, windowId: 1, index: 0 },
        { id: 2, url: 'https://zh.stripchat.com/favorites', active: false, windowId: 2, index: 3, lastAccessed: 1700000000000 },
      ],
    });
    const response = await runStripchatFollowsCollect(request(), dashboardSender());
    expect(response.ok).toBe(true);
    if (!response.ok) return;
    expect(response.host).toBe('zh.stripchat.com');
    expect(response.collection.items).toHaveLength(5);
    expect(response.tab.level).toBe('existing-tab');
    expect(response.tab.openedBy).toBe('user');
    expect(response.tab.tabId).toBe(2);
    // 用户自己开的标签：不关
    expect(response.tab.tabClosed).toBe(false);
    expect(stub.removed).toEqual([]);
    expect(stub.created).toHaveLength(0);
    expect(stub.injections.map(item => item.tabId)).toEqual([2]);
    expect(stub.chromeStub.tabs.query).toHaveBeenCalledWith({});
    expect(response.tab.steps.some(step => step.startsWith('一级'))).toBe(true);
  });

  it('多个关注页标签时取最近看过的那个，且重复点一次选的是同一个（规则写死，不随机）', async () => {
    const tabs: StubTab[] = [
      { id: 11, url: 'https://www.stripchat.com/favorites', lastAccessed: 1700000000000, windowId: 1, index: 0 },
      { id: 12, url: 'https://zh.stripchat.com/favorites', lastAccessed: 1700000009000, windowId: 1, index: 1 },
      { id: 13, url: 'https://www.stripchat.com/favorites?tab=online', lastAccessed: 1700000001000, windowId: 2, index: 0 },
    ];
    const first = makeChrome({ tabs });
    const r1 = await runStripchatFollowsCollect(request(), dashboardSender());
    expect(r1.ok && r1.tab.tabId).toBe(12);
    first.removed.length = 0;
    const second = makeChrome({ tabs: tabs.slice() });
    const r2 = await runStripchatFollowsCollect(request(), dashboardSender());
    expect(r2.ok && r2.tab.tabId).toBe(12);
    expect(second.injections.map(item => item.tabId)).toEqual(first.injections.map(item => item.tabId));
    expect(r2.ok && r2.tab.steps[0]).toContain('3 个关注页标签里取了最近看过的那一个');
  });

  it('最近看过都读不到时按编号从大到小取（同一次结果稳定）', async () => {
    const stub = makeChrome({
      tabs: [
        { id: 21, url: 'https://www.stripchat.com/favorites' },
        { id: 22, url: 'https://www.stripchat.com/favorites' },
      ],
    });
    const response = await runStripchatFollowsCollect(request(), dashboardSender());
    expect(response.ok && response.tab.tabId).toBe(22);
    expect(stub.created).toHaveLength(0);
  });
});

describe('二级：一个都没有就自己开后台标签', () => {
  it('开的是后台标签（active:false），地址是关注页，跑完关掉自己开的那个', async () => {
    const stub = makeChrome({ tabs: [{ id: 1, url: 'https://javdb.com/star/zqfake', active: true }] });
    const response = await runStripchatFollowsCollect(request(), dashboardSender());
    expect(response.ok).toBe(true);
    if (!response.ok) return;
    expect(stub.created).toHaveLength(1);
    expect(stub.created[0]?.properties).toEqual({ url: FOLLOWS_URL, active: false });
    expect(response.tab.level).toBe('opened-background');
    expect(response.tab.openedBy).toBe('extension');
    expect(response.tab.tabClosed).toBe(true);
    expect(stub.removed).toEqual([stub.created[0]?.tab.id]);
    expect(response.host).toBe('www.stripchat.com');
    expect(response.tab.steps.filter(step => step.startsWith('二级') || step.startsWith('一级'))).toHaveLength(2);
  });

  it('标签状态还是 loading 但页面里容器已出现：照样注入（就绪不看状态）', async () => {
    const stub = makeChrome({ tabs: [], createdStatus: 'loading' });
    const response = await runStripchatFollowsCollect(request(), dashboardSender());
    expect(response.ok).toBe(true);
    expect(stub.injections).toHaveLength(1);
    expect(stub.removed).toHaveLength(1);
    // 探针先跑，命中容器才注入采集
    expect(stub.probes.length).toBeGreaterThanOrEqual(1);
    expect(stub.probes[0]?.tabId).toBe(stub.created[0]?.tab.id);
  });

  it('页面一直没提交（注入探不到）：换前台标签再试，最后报 page-not-ready，自开标签照样都关掉', async () => {
    // 就绪判定要烧完"注入连续失败 20 次"这条上限定性，用假时钟跑，不占真实时间
    vi.useFakeTimers();
    const stub = makeChrome({ tabs: [], probeFor: () => null });
    const pending = runStripchatFollowsCollect(request(), dashboardSender());
    await vi.runAllTimersAsync();
    vi.useRealTimers();
    const response = await pending;
    {
      expect(response.ok).toBe(false);
      if (response.ok) return;
      expect(response.reason).toBe('page-not-ready');
      expect(response.message).toContain('没出来');
      // 再试用的是同一枚标签（切到前台），不是再开一枚
      expect(stub.created).toHaveLength(1);
      expect(stub.activated).toEqual([stub.created[0]?.tab.id]);
      expect(stub.removed).toEqual(stub.created.map(item => item.tab.id));
      expect(response.tab?.pageReached).toBe(false);
      expect(response.tab?.containerFound).toBe(false);
      expect(response.tab?.probes).toBeGreaterThan(0);
    }
  });

  it('页面出来了但没有列表容器：分得清是"没出来"还是"没容器"（follows-container-missing）', async () => {
    vi.useFakeTimers();
    // 探针回 readyState=complete 但 containerFound=false：宽限若干轮后定性为"没有容器"
    const stub = makeChrome({ tabs: [], probeFor: (tab) => noContainerProbe(tab) });
    const pending = runStripchatFollowsCollect(request(), dashboardSender());
    await vi.runAllTimersAsync();
    vi.useRealTimers();
    const response = await pending;
    {
      expect(response.ok).toBe(false);
      if (response.ok) return;
      expect(response.reason).toBe('follows-container-missing');
      expect(response.message).toContain('已经打开');
      expect(response.message).toContain('没出现关注列表');
      expect(response.message).toContain('登录');
      expect(stub.created).toHaveLength(1);
      expect(stub.activated).toEqual([stub.created[0]?.tab.id]);
      expect(stub.removed).toEqual(stub.created.map(item => item.tab.id));
      // 诊断里"页面出来了"与"容器没出来"必须分开看得见
      expect(response.tab?.pageReached).toBe(true);
      expect(response.tab?.containerFound).toBe(false);
      expect(response.tab?.anchor).toBe('');
      expect(response.tab?.readyWaitMs).toBeGreaterThan(0);
    }
  });

  it('容器出现前条目数为 0、出现后才注采集：探针命中那一轮的读数进 tab 诊断', async () => {
    // 第 1、2 探页面还在但没列表（readyState 还没 complete），第 3 探容器出现 → 立刻注入采集
    const stub = makeChrome({
      tabs: [],
      probeFor: (tab, count) => (count >= 3 ? readyProbe(tab) : { ...noContainerProbe(tab), readyState: 'interactive', bodyTextLength: 60 }),
    });
    vi.useFakeTimers();
    const pending = runStripchatFollowsCollect(request(), dashboardSender());
    await vi.runAllTimersAsync();
    vi.useRealTimers();
    const response = await pending;
    expect(response.ok).toBe(true);
    if (!response.ok) return;
    expect(response.tab.anchor).toBe('FavoritesList');
    expect(response.tab.containerFound).toBe(true);
    expect(response.tab.pageReached).toBe(true);
    expect(response.tab.probes).toBe(3);
    // 采集只跑一次（第一枚后台标签），没有白白多开一枚前台标签
    expect(stub.injections).toHaveLength(1);
    expect(stub.created).toHaveLength(1);
  });

  it('开不出标签就回 no-tab-available，不去注入别的站点的标签', async () => {
    const stub = makeChrome({ tabs: [{ id: 5, url: 'https://javdb.com/star/zqfake', active: true }], failCreate: true });
    const response = await runStripchatFollowsCollect(request(), dashboardSender());
    expect(response.ok).toBe(false);
    if (response.ok) return;
    expect(response.reason).toBe('no-tab-available');
    expect(response.tab?.level).toBe('none');
    expect(stub.injections).toHaveLength(0);
  });
});

describe('三级：后台标签里渲染不足要回退，不许把没加载完的列表当完整列表', () => {
  it('页面出来了但没有列表：把同一枚自开标签切到前台再试一次，成功就回那一轮的结果', async () => {
    const stub = makeChrome({
      tabs: [],
      resultFor: (_tab, count) => (count === 1
        ? fullCollection({ containerFound: false, renderedCount: 0, items: [], announcedTotal: null, finished: false, finishedBy: 'none' })
        : fullCollection({ renderedCount: 97, items: fullCollection().items, announcedTotal: 0, rounds: 22 })),
    });
    const response = await runStripchatFollowsCollect(request(), dashboardSender());
    expect(response.ok).toBe(true);
    if (!response.ok) return;
    // 不再另开第二枚标签：真站实测重复加载同一页反而一条都渲染不出来
    expect(stub.created).toHaveLength(1);
    expect(stub.activated).toEqual([stub.created[0]?.tab.id]);
    expect(response.tab.level).toBe('opened-foreground');
    expect(response.tab.openedBy).toBe('extension');
    // 两个自开标签都关掉，一个不留
    expect(stub.removed).toEqual(stub.created.map(item => item.tab.id));
    expect(response.tab.tabClosed).toBe(true);
    expect(response.tab.rounds).toBe(22);
    expect(response.tab.renderedCount).toBe(97);
    expect(response.tab.finished).toBe(true);
    expect(response.tab.finishedBy).toBe('bottom-stable');
    expect(response.tab.steps.some(step => step.startsWith('三级'))).toBe(true);
  });

  it('没确认滚完（finished=false）不换前台再试：直接按"列表还没全部出来"返回，自开标签照样关掉', async () => {
    const stub = makeChrome({ tabs: [], resultFor: () => partialCollection() });
    const response = await runStripchatFollowsCollect(request(), dashboardSender());
    expect(response.ok).toBe(false);
    if (response.ok) return;
    // 实测后台标签与前台一样能加载（12-01 前后台对照），换前台再试只会把同一份残缺列表再取一遍
    expect(stub.created).toHaveLength(1);
    expect(stub.injections).toHaveLength(1);
    expect(response.reason).toBe('follows-not-loaded');
    expect(response.message).toContain('还没全部出来');
    expect(response.tab?.finished).toBe(false);
    expect(response.tab?.finishedBy).toBe('hit-limit');
    expect(response.tab?.announcedTotal).toBe(40);
    expect(response.tab?.renderedCount).toBe(2);
    expect(stub.removed).toEqual(stub.created.map(item => item.tab.id));
  });

  it('到轮数上限（truncated=true）也按没滚完返回，绝不按成功交出残缺列表', async () => {
    const stub = makeChrome({ tabs: [], resultFor: () => fullCollection({ finished: false, finishedBy: 'hit-limit', truncated: true }) });
    const response = await runStripchatFollowsCollect(request(), dashboardSender());
    expect(response.ok).toBe(false);
    if (response.ok) return;
    expect(response.reason).toBe('follows-not-loaded');
    expect(response.tab?.finishedBy).toBe('hit-limit');
    expect((response as { collection?: unknown }).collection).toBeUndefined();
    expect(stub.injections).toHaveLength(1);
    expect(stub.removed).toHaveLength(1);
  });

  it('总数未知但已确认滚完 ⇒ 通过（不再拿"比自报少两成"当兜底）', async () => {
    const stub = makeChrome({ tabs: [], resultFor: () => fullCollection({ announcedTotal: 0, renderedCount: 97, rounds: 30 }) });
    const response = await runStripchatFollowsCollect(request(), dashboardSender());
    expect(response.ok).toBe(true);
    if (!response.ok) return;
    expect(response.tab.announcedTotal).toBe(0);
    expect(response.tab.finishedBy).toBe('bottom-stable');
    expect(stub.created).toHaveLength(1);
  });

  it('标签是看不见的（visibility=hidden）：不滚满上限，立刻换前台标签再采一次', async () => {
    // 真站 12-01 实测：扩展用 active:false 自开的标签里 document.visibilityState 就是 hidden，
    // 页面只渲染到 9 条就停住；再滚满 120 轮也是 9 条。这一轮必须直接换前台，不能空转。
    let stubRef: { created: Array<{ tab: StubTab }> } | null = null;
    const stub = makeChrome({
      tabs: [],
      // 探针按"这枚标签是不是前台"回答：后台标签 visible=false，切到前台后才 visible=true
      probeFor: (tab) => (tab.active === true ? readyProbe(tab) : hiddenProbe(tab)),
    });
    stubRef = stub;
    void stubRef;
    const response = await runStripchatFollowsCollect(request(), dashboardSender());
    expect(response.ok).toBe(true);
    if (!response.ok) return;
    expect(stub.created).toHaveLength(1);
    expect(stub.activated).toEqual([stub.created[0]?.tab.id]);
    expect(stub.injections).toHaveLength(1);
    expect(response.tab.level).toBe('opened-foreground');
    expect(response.tab.visibility).toBe('visible');
    expect(stub.removed).toEqual(stub.created.map(item => item.tab.id));
    expect(response.tab.steps.some(step => step.includes('看不见的标签'))).toBe(true);
  });

  it('切到前台后还是看不见（比如整个窗口被最小化）：按"看不见标签"回失败，不交残缺列表', async () => {
    const stub = makeChrome({ tabs: [], probeFor: (tab) => hiddenProbe(tab) });
    const response = await runStripchatFollowsCollect(request(), dashboardSender());
    expect(response.ok).toBe(false);
    if (response.ok) return;
    expect(response.reason).toBe('follows-not-loaded');
    expect(response.message).toContain('看不见的浏览器标签');
    expect(stub.created).toHaveLength(1);
    expect(stub.activated).toEqual([stub.created[0]?.tab.id]);
    expect(stub.injections).toHaveLength(0);
    expect(stub.removed).toEqual(stub.created.map(item => item.tab.id));
    expect(response.tab?.visibility).toBe('hidden');
  });

  it('tabFallback:hint 时连"没有列表"也不再自动重试：关掉自开标签，只回一句人话提示', async () => {
    const stub = makeChrome({
      tabs: [],
      resultFor: () => fullCollection({ containerFound: false, renderedCount: 0, items: [], announcedTotal: null, finished: false, finishedBy: 'none' }),
    });
    const response = await runStripchatFollowsCollect(request({ tabFallback: 'hint' }), dashboardSender());
    expect(response.ok).toBe(false);
    if (response.ok) return;
    expect(response.reason).toBe('follows-container-missing');
    expect(response.message).toContain('请确认这个浏览器里已经登录');
    expect(stub.created).toHaveLength(1);
    expect(stub.created[0]?.properties?.active).toBe(false);
    expect(stub.removed).toEqual([stub.created[0]?.tab.id]);
    expect(response.tab?.tabClosed).toBe(true);
    expect(response.tab?.steps.some(step => step.includes('不再自动重试'))).toBe(true);
  });

  it('"没有列表"是从用户本来开着的标签里发现的：切它到前台再试，绝不关掉它', async () => {
    const stub = makeChrome({
      tabs: [{ id: 33, url: 'https://zh.stripchat.com/favorites', lastAccessed: 1700000000000 }],
      resultFor: (_tab, count) => (count === 1
        ? fullCollection({ containerFound: false, renderedCount: 0, items: [], announcedTotal: null, finished: false, finishedBy: 'none' })
        : fullCollection()),
    });
    const response = await runStripchatFollowsCollect(request(), dashboardSender());
    expect(response.ok).toBe(true);
    if (!response.ok) return;
    expect(stub.activated).toEqual([33]);
    expect(stub.created).toHaveLength(0);
    expect(stub.removed).toEqual([]);
    expect(response.tab.level).toBe('existing-tab');
    expect(response.tab.openedBy).toBe('user');
    expect(response.tab.tabClosed).toBe(false);
  });
});

describe('判别力：这几条行为被用例钉住', () => {
  it('① 只要存在关注页标签就能采，哪怕它既不在当前窗口也不活动（改成"只认活动标签"会红）', async () => {
    const stub = makeChrome({
      tabs: [
        { id: 1, url: 'https://javdb.com/star/zqfake', active: true, windowId: 1 },
        { id: 2, url: 'https://www.stripchat.com/favorites', active: false, windowId: 7, lastAccessed: 1700000000000 },
      ],
    });
    const response = await runStripchatFollowsCollect(request(), dashboardSender());
    expect(response.ok).toBe(true);
    if (!response.ok) return;
    // 没有"必须活动标签"这类失败，也没有要求用户切页面的说法
    expect(response.tab.level).toBe('existing-tab');
    expect(stub.chromeStub.tabs.query).toHaveBeenCalledWith({});
    expect(JSON.stringify(response)).not.toMatch(/no-active-tab|not-stripchat-tab/);
  });

  it('② 自开标签在成功、注入抛错两条路径上都会被关掉（改成不关会红）', async () => {
    const okStub = makeChrome({ tabs: [] });
    const okResponse = await runStripchatFollowsCollect(request(), dashboardSender());
    expect(okResponse.ok).toBe(true);
    expect(okStub.removed).toEqual(okStub.created.map(item => item.tab.id));

    const throwStub = makeChrome({ tabs: [], throwOnInject: true });
    const throwResponse = await runStripchatFollowsCollect(request(), dashboardSender());
    expect(throwResponse.ok).toBe(false);
    expect(throwStub.removed).toEqual(throwStub.created.map(item => item.tab.id));
    if (!throwResponse.ok) expect(throwResponse.tab?.tabClosed).toBe(true);
  });

  it('③ 渲染不足的后台结果不会当成完整列表返回（关掉三级回退就会红）', async () => {
    // 三种"没加载完"回 follows-not-loaded，一种"没有列表容器"回 follows-container-missing：四种都不许当成功返回
    const cases: Array<[Record<string, unknown>, string]> = [
      [partialCollection(), 'follows-not-loaded'],
      [fullCollection({ truncated: true }), 'follows-not-loaded'],
      [fullCollection({ renderedCount: 3, items: fullCollection().items.slice(0, 3), announcedTotal: 40, morePending: false }), 'follows-not-loaded'],
      [fullCollection({ containerFound: false, renderedCount: 0, items: [], announcedTotal: null }), 'follows-container-missing'],
    ];
    for (const [bad, reason] of cases) {
      makeChrome({ tabs: [], resultFor: () => bad });
      const response = await runStripchatFollowsCollect(request({ tabFallback: 'hint' }), dashboardSender());
      expect(response.ok).toBe(false);
      if (response.ok) return;
      expect(response.reason).toBe(reason);
      expect((response as { collection?: unknown }).collection).toBeUndefined();
    }
  });

  it('⑤ 就绪判定看容器出现，不看标签状态（改回"只等状态 complete"就会红）', async () => {
    // 真站实测过的形态：关注页挂着直播长连接，标签状态一直不到 complete，也永远不发 onUpdated 完成事件
    // 改回"只等状态"的实现：这里会等满上限、注入压根不发生 → response.ok=false，用例红
    vi.useFakeTimers();
    const stub = makeChrome({ tabs: [], createdStatus: 'loading', neverComplete: true });
    const pending = runStripchatFollowsCollect(request(), dashboardSender());
    await vi.runAllTimersAsync();
    vi.useRealTimers();
    const response = await pending;
    expect(response.ok).toBe(true);
    if (!response.ok) return;
    // 后台标签里探到容器就直接采：不必换前台，也不该多开标签
    expect(response.tab.level).toBe('opened-background');
    expect(stub.created).toHaveLength(1);
    expect(stub.injections).toHaveLength(1);
    // 容器已出现这一轮能正常进滚动轮次：采集回了几轮，返回里就记几轮
    expect(response.tab.probes).toBeGreaterThanOrEqual(1);
    expect(response.tab.readyWaitMs).toBeGreaterThanOrEqual(0);
    expect(response.tab.rounds).toBe(6);
    expect(response.tab.anchor).toBe('FavoritesList');
    expect(stub.removed).toEqual(stub.created.map(item => item.tab.id));
  });

  it('④ 按 URL 找不到关注页时不许拿别的标签凑数（随便取第一个标签就会红）', async () => {
    const stub = makeChrome({
      tabs: [
        { id: 61, url: 'https://javdb.com/star/zqfake', active: true },
        { id: 62, url: 'https://evilstripchat.com/favorites' },
        { id: 63, url: 'http://zh.stripchat.com/favorites' },
        { id: 64, url: 'https://www.stripchat.com/zqfake-alpha' },
        { id: 65, url: 'chrome://settings' },
      ],
    });
    const response = await runStripchatFollowsCollect(request(), dashboardSender());
    expect(response.ok).toBe(true);
    if (!response.ok) return;
    const selfTabId = stub.created[0]?.tab.id;
    expect(selfTabId).toBeTypeOf('number');
    expect(stub.injections.map(item => item.tabId)).toEqual([selfTabId]);
    expect(stub.created[0]?.properties).toEqual({ url: FOLLOWS_URL, active: false });
    expect(response.tab.openedBy).toBe('extension');
    expect(response.tab.steps[0]).toContain('没有找到已经打开的关注页标签');
  });
});

describe('没确认滚完就不能落笔（12-01 残缺列表事故的兜底门）', () => {
  /** 直接给入口喂一份后台回传（绕过后台本身），看它会不会把残缺列表当成能落笔的一轮。 */
  async function roundWith(response: Record<string, unknown>, apply: boolean, writes: number[]) {
    vi.stubGlobal('chrome', {
      runtime: {
        id: 'test-extension-id',
        getURL: (path: string) => `chrome-extension://test-extension-id/${path}`,
        sendMessage: (_message: unknown, callback: (value: unknown) => void) => { callback(response); },
        lastError: undefined,
      },
    });
    return runStripchatFollowRound(
      { apply },
      { loadActors: async () => [], upsertActor: async (record) => { writes.push(record.id ?? record.name ?? 1); } },
    );
  }

  it('总数未知（announcedTotal=0）且没滚到底：计划不可信，一条也不写', async () => {
    const writes: number[] = [];
    const collection = fullCollection({ announcedTotal: 0, renderedCount: 67, rounds: 8, finished: false, finishedBy: 'hit-limit' });
    const result = await roundWith({ ok: true, collection, host: 'www.stripchat.com', tab: { level: 'opened-background', openedBy: 'extension', tabId: 9, tabClosed: true, pageReached: true, containerFound: true, anchor: 'FavoritesList', probes: 3, readyWaitMs: 4000, rounds: 8, finished: false, finishedBy: 'hit-limit', itemCount: 67, renderedCount: 67, announcedTotal: 0, morePending: false, truncated: true, steps: [] } }, true, writes);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.trusted).toBe(false);
    expect(result.plan.refusal).toBe('not-finished');
    expect(result.plan.creates).toEqual([]);
    expect(result.plan.updates).toEqual([]);
    expect(result.applied).toBe(false);
    expect(result.written).toBe(0);
  });

  it('同样这批条目，确认滚完才允许落笔（门不是无脑拒）', async () => {
    const writes: number[] = [];
    const collection = fullCollection({ announcedTotal: 0, renderedCount: 97, rounds: 24, finished: true, finishedBy: 'bottom-stable' });
    const result = await roundWith({ ok: true, collection, host: 'www.stripchat.com', tab: { level: 'opened-background', openedBy: 'extension', tabId: 9, tabClosed: true, pageReached: true, containerFound: true, anchor: 'FavoritesList', probes: 3, readyWaitMs: 4000, rounds: 24, finished: true, finishedBy: 'bottom-stable', itemCount: 97, renderedCount: 97, announcedTotal: 0, morePending: false, truncated: false, steps: [] } }, true, writes);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.trusted).toBe(true);
    expect(result.plan.creates.length).toBeGreaterThan(0);
  });
});

describe('边界与回传白名单（原有条款不变）', () => {
  it('网页内容脚本没有这个入口', async () => {
    const stub = makeChrome({ tabs: [{ id: 2, url: FOLLOWS_URL }] });
    const response = await runStripchatFollowsCollect(
      request(),
      { id: 'someone-else', url: 'https://zh.stripchat.com/favorites' } as chrome.runtime.MessageSender,
    );
    expect(response).toEqual({ ok: false, reason: 'not-extension-page' });
    expect(stub.injections).toHaveLength(0);
  });

  it('采集节奏参数透传给注入函数；root 这类不可序列化入参被契约挡住', async () => {
    const stub = makeChrome({ tabs: [{ id: 2, url: FOLLOWS_URL }] });
    await runStripchatFollowsCollect(
      { type: STRIPCHAT_FOLLOWS_MESSAGE_TYPE, maxRounds: 5, settleMs: 100, stableRounds: 2, scroll: 'none' },
      dashboardSender(),
    );
    expect(stub.injections[0]?.payload).toEqual({ maxRounds: 5, settleMs: 100, stableRounds: 2, scroll: 'none' });
    expect(isStripchatFollowsRequest({ type: STRIPCHAT_FOLLOWS_MESSAGE_TYPE, root: {} })).toBe(false);
    expect(isStripchatFollowsRequest({ type: STRIPCHAT_FOLLOWS_MESSAGE_TYPE, maxRounds: -2 })).toBe(false);
    expect(isStripchatFollowsRequest({ type: STRIPCHAT_FOLLOWS_MESSAGE_TYPE, scroll: 'teleport' })).toBe(false);
    expect(isStripchatFollowsRequest({ type: STRIPCHAT_FOLLOWS_MESSAGE_TYPE, tabFallback: 'whatever' })).toBe(false);
    expect(isStripchatFollowsRequest({ type: STRIPCHAT_FOLLOWS_MESSAGE_TYPE, tabFallback: 'hint' })).toBe(true);
  });

  it('注入的仍是那个自包含采集函数', async () => {
    const stub = makeChrome({ tabs: [{ id: 2, url: FOLLOWS_URL }] });
    await runStripchatFollowsCollect(request(), dashboardSender());
    expect(stub.injections).toHaveLength(1);
    expect(stub.injections[0]?.func).toBe(collectStripchatFollows);
  });

  it('回传前按白名单重建：条目上多出来的字段与形状不对的值都带不出来', async () => {
    const smuggled = {
      ...fullCollection(),
      secretTopLevel: '整段偷带',
      items: [
        { userName: 'zqfake-alpha', platformStableId: '70000001', secret: '条目偷带', avatarUrl: 'javascript:alert(1)' },
        { userName: 'zqfake/bad/path', platformStableId: '70000002' },
        { userName: 'zqfake-huge', platformStableId: '9'.repeat(40) },
        { userName: 'zqfake-ok', platformStableId: '70000004', announcedTotal: 99 },
      ],
      announcedTotal: 'not-a-number',
    };
    makeChrome({ tabs: [{ id: 2, url: FOLLOWS_URL }], resultFor: () => smuggled });
    const response = await runStripchatFollowsCollect(request(), dashboardSender());
    // 自报总数不是数 → 无从判"明显偏少"，按可用结果返回
    expect(response.ok).toBe(true);
    if (!response.ok) return;
    const json = JSON.stringify(response);
    expect(json).not.toContain('整段偷带');
    expect(json).not.toContain('条目偷带');
    expect(json).not.toContain('javascript:');
    const names = response.collection.items.map(item => item.userName);
    expect(names).toEqual(['zqfake-alpha', 'zqfake-huge', 'zqfake-ok']);
    expect(response.collection.items.map(item => item.platformStableId)).toEqual(['70000001', undefined, '70000004']);
    expect(response.collection.announcedTotal).toBeNull();
    expect(response.collection.schemaVersion).toBe(1);
  });

  it('注入失败只回原因码，不回显异常文本', async () => {
    makeChrome({ tabs: [{ id: 2, url: FOLLOWS_URL }], throwOnInject: true });
    const response = await runStripchatFollowsCollect(request(), dashboardSender());
    expect(response.ok).toBe(false);
    if (response.ok) return;
    expect(response.reason).toBe('collect-failed');
    expect(JSON.stringify(response)).not.toContain('zqfake-secret');
  });

  it('结果形状不对（缺计数字段 / items 不是数组）按 collect-failed 处理', async () => {
    makeChrome({ tabs: [{ id: 2, url: FOLLOWS_URL }], resultFor: () => ({ containerFound: true }) });
    expect(await runStripchatFollowsCollect(request(), dashboardSender())).toMatchObject({ ok: false, reason: 'collect-failed' });
    makeChrome({ tabs: [{ id: 2, url: FOLLOWS_URL }], resultFor: () => ({ containerFound: true, renderedCount: 1, items: 'nope' }) });
    expect(await runStripchatFollowsCollect(request(), dashboardSender())).toMatchObject({ ok: false, reason: 'collect-failed' });
  });

  it('没有 scripting / tabs 能力时直接回 not-injectable', async () => {
    vi.stubGlobal('chrome', { runtime: { id: 'test-extension-id', getURL: (p: string) => `chrome-extension://test-extension-id/${p}` }, tabs: null });
    const response = await runStripchatFollowsCollect(request(), dashboardSender());
    expect(response).toEqual({ ok: false, reason: 'not-injectable' });
  });
});
