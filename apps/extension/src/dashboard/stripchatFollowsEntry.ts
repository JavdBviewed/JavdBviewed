/**
 * @file stripchatFollowsEntry.ts
 * @description StripChat 关注页采集的调用入口：控制台一行先是只报数的预演，采集与写库都要显式传参
 * @module dashboard
 *
 * 用法（控制面板 dashboard 的开发者控制台）：
 *   1. `await window.__JAVDB_STRIPCHAT_FOLLOW__()` —— **默认只报数**：一条网络请求都不发、
 *      演员库一个字段都不写，只回「真跑会请求哪个地址、大概几次、会改哪张表」；
 *   2. 要真去读关注页：`await window.__JAVDB_STRIPCHAT_FOLLOW__({ collect: true })` ——
 *      采集 + 出合并计划，仍然**一个字段都不写**，返回 { collection, plan, tab }，先看见数字
 *      （会新增几条/跟随几条改名/回填几条/缺编号几条），`tab` 里写着这次用的是哪一级、
 *      标签是谁开的、用完关没关、拿到多少条、页面自报多少条；
 *   3. 数字对了要写进演员库：`await window.__JAVDB_STRIPCHAT_FOLLOW__({ apply: true })` ——
 *      采集、出计划、写之前先打一条人能看懂的提示写明改哪张表与影响多少条，然后才写；
 *   4. 要交给别人：`copy(JSON.stringify(await window.__JAVDB_STRIPCHAT_FOLLOW__({ collect: true }), null, 2))`。
 *
 * 不带参数的调用既不采也不写：控制台上随手敲一句不会改数据，也不会替人开标签页。
 * 采集只在这一步由人发起；没有定时器、不会开页自动跑。计划不可信（缺编号占比过高、
 * 没确认滚完）时即便传了 apply 也不会写——把 stats 带回来交人判断。
 */
import { STRIPCHAT_FOLLOWS_MESSAGE_TYPE, type StripchatFollowsResponse } from '../shared/protocols/stripchatFollowsMessage';
import type { StripchatFollowCollection, StripchatCollectOptions } from '../features/siteSupport/adapters/stripchatFollows';
import type { StripchatFollowsFallback, StripchatFollowsTabTrace } from '../shared/protocols/stripchatFollowsMessage';
import { STRIPCHAT_FOLLOWS_URL, STRIPCHAT_SITE_ID } from '../features/siteSupport/adapters/stripchat';
import { planStreamerFollowMerge, applyStreamerFollowPlan, type FollowMergePlan, type ObservedFollow } from '../features/actors/streamerFollowMerge';
import type { ActorRecord } from '../types';
import { sendRuntimeMessage } from '../platform/browser/runtimeMessages';

declare global {
  interface Window {
    __JAVDB_STRIPCHAT_FOLLOW__?: (options?: StripchatFollowRoundRequest) => Promise<StripchatFollowEntryOutcome>;
  }
}

/** 一轮请求：采集节奏 + 是否真去采集 + 是否写库 + 后台标签加载不全时的做法。 */
export type StripchatFollowRoundRequest = StripchatCollectOptions & {
  /** 真去读关注页（会开页/占标签、发网络请求）；省略 = 只报数不采。 */
  collect?: boolean;
  /** 把计划写进演员库（隐含 collect）；省略 = 一个字段都不写。 */
  apply?: boolean;
  stableIdMissingRatioLimit?: number;
  tabFallback?: StripchatFollowsFallback;
};

export type StripchatFollowEntryResponse =
  | { ok: false; reason: string; message?: string; tab?: StripchatFollowsTabTrace }
  | {
      ok: true;
      collection: StripchatFollowCollection;
      plan: FollowMergePlan;
      applied: boolean;
      written: number;
      tab: StripchatFollowsTabTrace;
      /** 真写时写之前打出去的那条提示原文（没写时为 undefined）。 */
      notice?: string;
    };

/**
 * 预演结果：只报数，一条请求都不发、一个字段都不写。
 * 「会写什么、真写会动多少条」要读过关注页才数得出来，所以这里只给会改哪张表与怎么继续。
 */
export type StripchatFollowPreview = {
  ok: true;
  mode: 'preview';
  applied: false;
  written: 0;
  /** 真跑会请求的地址与次数（这一步一次都不发）。 */
  requests: Array<{ url: string; times: string; why: string }>;
  /** 真写会改哪张表、改什么。 */
  writes: { table: string; what: string };
  /** 下一步怎么走（人照着敲）。 */
  next: string;
};

/** 控制台入口的返回：预演，或真跑（含或不含写库）。 */
export type StripchatFollowEntryOutcome = StripchatFollowEntryResponse | StripchatFollowPreview;

/** 发起一次采集（后台自己找页或自己开页）。 */
async function requestCollection(options: StripchatFollowRoundRequest): Promise<StripchatFollowsResponse> {
  // apply/collect 是本层自己的闸，不往后台的采集契约里塞；root 这类不可序列化的入参同样不传
  const { root: _root, apply: _apply, collect: _collect, ...serializable } = options;
  try {
    const response = await sendRuntimeMessage<StripchatFollowsResponse>({ type: STRIPCHAT_FOLLOWS_MESSAGE_TYPE, ...serializable });
    if (response && typeof response === 'object' && 'ok' in response) return response;
    return { ok: false, reason: 'collect-failed' };
  } catch {
    return { ok: false, reason: 'collect-failed' };
  }
}

/** 写进演员库的那张表，人话名字（提示语里这样说）。 */
export const ACTORS_TABLE_LABEL = '演员库';

/**
 * 写之前那条确认提示的原文：改哪张表、影响多少条、这一轮采到多少。
 * 每条生成走同一个函数，控制台与界面两条路说的是同一句话。
 */
export function buildStripchatWriteNotice(plan: FollowMergePlan): string {
  const creates = plan.creates.length;
  const updates = plan.updates.length;
  return `[${ACTORS_TABLE_LABEL}] 开始写入：这张表会新建 ${creates} 条、更新 ${updates} 条，共 ${creates + updates} 条；`
    + `这一轮采到关注 ${plan.stats.observed} 条，其中缺平台编号 ${plan.stats.missingStableId} 条。`;
}

/** 读演员库现有记录；注入以便用例替换（页面里用 dbClient 的查询门面）。 */
export type LoadActors = () => Promise<ActorRecord[]>;
export type UpsertActor = (record: ActorRecord) => Promise<void>;
export type MintActorId = (observed: ObservedFollow) => string;

/** 缺省的内部编号：站点名 + 平台编号；没有编号的退化条目带随机尾防撞。 */
export const defaultMintActorId: MintActorId = (observed) => {
  const suffix = observed.platformStableId ?? Math.random().toString(36).slice(2, 10);
  return `${STRIPCHAT_SITE_ID}-${suffix}`;
};

/**
 * 一轮完整动作：采集 → 出计划（纯读）→ 仅当 apply:true 且计划可信才落笔。
 * 返回里 always 带 collection 与 plan，供人先看过数字再决定。
 */
export async function runStripchatFollowRound(
  options: StripchatFollowRoundRequest = {},
  deps: {
    loadActors: LoadActors;
    upsertActor: UpsertActor;
    mintActorId?: MintActorId;
    now?: number;
    /** 写之前那条确认提示打去哪（缺省 console.log；用例注入以断言先后顺序）。 */
    log?: (line: string) => void;
  },
): Promise<StripchatFollowEntryResponse> {
  const response = await requestCollection(options);
  if (!response.ok) {
    return {
      ok: false,
      reason: response.reason,
      ...(response.message ? { message: response.message } : {}),
      ...(response.tab ? { tab: response.tab } : {}),
    };
  }
  const observed: ObservedFollow[] = response.collection.items.map(item => ({
    userName: item.userName,
    ...(item.platformStableId ? { platformStableId: item.platformStableId } : {}),
    ...(item.profileUrl ? { profileUrl: item.profileUrl } : {}),
    ...(item.avatarUrl ? { avatarUrl: item.avatarUrl } : {}),
    ...(item.displayName ? { displayName: item.displayName } : {}),
  }));
  const actors = await deps.loadActors();
  const rawPlan = planStreamerFollowMerge({
    actors,
    siteId: STRIPCHAT_SITE_ID,
    observed,
    now: deps.now ?? Date.now(),
    mintActorId: deps.mintActorId ?? defaultMintActorId,
    ...(typeof options.stableIdMissingRatioLimit === 'number' ? { stableIdMissingRatioLimit: options.stableIdMissingRatioLimit } : {}),
  });
  // 没确认滚完就不可信：这一轮的条数本身是残缺的，落笔会静默少写（12-01 真站事故的形状）
  const finished = response.collection.finished === true;
  const plan: FollowMergePlan = finished ? rawPlan : { ...rawPlan, trusted: false, refusal: 'not-finished', creates: [], updates: [] };
  if (options.apply === true && plan.trusted && (plan.creates.length > 0 || plan.updates.length > 0)) {
    // 写之前先把「改哪张表、影响多少条」打给人看，再动手
    const notice = buildStripchatWriteNotice(plan);
    (deps.log ?? defaultNoticeLog)(notice);
    const result = await applyStreamerFollowPlan(plan, { upsertActor: deps.upsertActor });
    return { ok: true, collection: response.collection, plan, applied: !result.refused, written: result.written, tab: response.tab, notice };
  }
  return { ok: true, collection: response.collection, plan, applied: false, written: 0, tab: response.tab };
}

/**
 * 页面里跑一轮关注的现成入口：自己取本机记录、跑一轮、把变了的写回去。
 * 演员卡片上的「同步」与控制台入口都走这一条，不各写一份取数逻辑。
 */
export async function runStripchatFollowRoundWithDb(
  options: StripchatFollowRoundRequest = {},
): Promise<StripchatFollowEntryResponse> {
  // 页面依赖走动态 import：控制台入口与演员库点击都不该把它拖进首屏
  const { dbActorsQuery, dbActorsPut } = await import('./dbClient');
  const loadActors: LoadActors = async () => {
    const all: ActorRecord[] = [];
    const pageSize = 500;
    for (let offset = 0; ; offset += pageSize) {
      const page = await dbActorsQuery({ offset, limit: pageSize, site: STRIPCHAT_SITE_ID });
      all.push(...page.items);
      if (all.length >= page.total || page.items.length === 0) break;
    }
    return all;
  };
  return runStripchatFollowRound(options, { loadActors, upsertActor: dbActorsPut });
}

/** 缺省的提示出口：控制台上打一行，打不出去也不影响写（不该因为日志失败把数据丢了）。 */
function defaultNoticeLog(line: string): void {
  try {
    console.log(line);
  } catch {
    // 控制台不可用就不打，写这条路照走
  }
}

/**
 * 只报数的预演：这一行会请求哪个地址、大概几次、会改哪张表。
 * 不发请求、不读库、不写库，连标签页都不碰。
 */
export function describeStripchatFollowPreview(): StripchatFollowPreview {
  return {
    ok: true,
    mode: 'preview',
    applied: false,
    written: 0,
    requests: [
      {
        url: STRIPCHAT_FOLLOWS_URL,
        times: '1 次页面加载（已有开着的关注页标签就直接用它，没有才自己开一个，用完关掉）',
        why: '读这份关注列表（含按需滚动，滚动本身是同一次页面加载里的动作）',
      },
    ],
    writes: {
      table: ACTORS_TABLE_LABEL,
      what: '按关注列表新建演员记录、跟随改名、回填平台编号；默认一条都不写，传 apply: true 才写',
    },
    next: `先看数字：await window.__JAVDB_STRIPCHAT_FOLLOW__({ collect: true })；`
      + `数字对了再写：await window.__JAVDB_STRIPCHAT_FOLLOW__({ apply: true })`,
  };
}

/**
 * 控制台入口真正跑的那一层：默认只报数；`collect` 才真去读关注页；`apply` 才写演员库。
 * 界面上的「同步」不走这里（它明确要写，直接调 runStripchatFollowRoundWithDb）。
 */
export async function runStripchatFollowEntry(
  options: StripchatFollowRoundRequest = {},
): Promise<StripchatFollowEntryOutcome> {
  const wantsNetwork = options.apply === true || options.collect === true;
  if (!wantsNetwork) return describeStripchatFollowPreview();
  return runStripchatFollowRoundWithDb(options);
}

/** 挂到 window 供控制台调用（同结构探针入口的做法；重复调用不覆盖）。 */
export function installStripchatFollowConsoleEntry(host: Window = window): void {
  if (host.__JAVDB_STRIPCHAT_FOLLOW__) return;
  host.__JAVDB_STRIPCHAT_FOLLOW__ = async (options = {}) => runStripchatFollowEntry(options);
}
