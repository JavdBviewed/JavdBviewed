/**
 * @file stripchatFollowsEntry.ts
 * @description StripChat 关注页采集的调用入口：扩展页控制台一行拿条目与合并计划（默认不落笔）
 * @module dashboard
 *
 * 用法（控制面板 dashboard 的开发者控制台）：
 *   1. 不用先管浏览器标签：后台会自己找关注页标签，一个都没有就自己开一个后台标签，用完关掉；
 *   2. `await window.__JAVDB_STRIPCHAT_FOLLOW__()` —— 采集 + 出合并计划，**一个字段都不写**，
 *      返回 { collection, plan, tab }，先看见数字（会新增几条/跟随几条改名/回填几条/缺编号几条），
 *      `tab` 里写着这次用的是哪一级、标签是谁开的、用完关没关、拿到多少条、页面自报多少条；
 *   3. 数字对了要落笔：`await window.__JAVDB_STRIPCHAT_FOLLOW__({ apply: true })`；
 *   4. 要交给别人：`copy(JSON.stringify(await window.__JAVDB_STRIPCHAT_FOLLOW__(), null, 2))`。
 *
 * 采集只在这一步由人发起；没有定时器、不会开页自动跑。计划不可信（缺编号占比过高）时
 * 即便传了 apply 也不会写——把 stats 带回来交人判断。
 */
import { STRIPCHAT_FOLLOWS_MESSAGE_TYPE, type StripchatFollowsResponse } from '../shared/protocols/stripchatFollowsMessage';
import type { StripchatFollowCollection, StripchatCollectOptions } from '../features/siteSupport/adapters/stripchatFollows';
import type { StripchatFollowsFallback, StripchatFollowsTabTrace } from '../shared/protocols/stripchatFollowsMessage';
import { STRIPCHAT_SITE_ID } from '../features/siteSupport/adapters/stripchat';
import { planStreamerFollowMerge, applyStreamerFollowPlan, type FollowMergePlan, type ObservedFollow } from '../features/actors/streamerFollowMerge';
import type { ActorRecord } from '../types';
import { sendRuntimeMessage } from '../platform/browser/runtimeMessages';

declare global {
  interface Window {
    __JAVDB_STRIPCHAT_FOLLOW__?: (options?: StripchatFollowRoundRequest) => Promise<StripchatFollowEntryResponse>;
  }
}

/** 一轮请求：采集节奏 + 是否落笔 + 后台标签加载不全时的做法（省略按换前台标签再试一次）。 */
export type StripchatFollowRoundRequest = StripchatCollectOptions & {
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
    };

/** 发起一次采集（后台自己找页或自己开页）。 */
async function requestCollection(options: StripchatFollowRoundRequest): Promise<StripchatFollowsResponse> {
  const { root: _root, ...serializable } = options;
  try {
    const response = await sendRuntimeMessage<StripchatFollowsResponse>({ type: STRIPCHAT_FOLLOWS_MESSAGE_TYPE, ...serializable });
    if (response && typeof response === 'object' && 'ok' in response) return response;
    return { ok: false, reason: 'collect-failed' };
  } catch {
    return { ok: false, reason: 'collect-failed' };
  }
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
  deps: { loadActors: LoadActors; upsertActor: UpsertActor; mintActorId?: MintActorId; now?: number },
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
    const result = await applyStreamerFollowPlan(plan, { upsertActor: deps.upsertActor });
    return { ok: true, collection: response.collection, plan, applied: !result.refused, written: result.written, tab: response.tab };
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

/** 挂到 window 供控制台调用（同结构探针入口的做法；重复调用不覆盖）。 */
export function installStripchatFollowConsoleEntry(host: Window = window): void {
  if (host.__JAVDB_STRIPCHAT_FOLLOW__) return;
  host.__JAVDB_STRIPCHAT_FOLLOW__ = async (options = {}) => runStripchatFollowRoundWithDb(options);
}
