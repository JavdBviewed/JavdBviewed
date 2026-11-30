/**
 * @file streamerRenameFollow.ts
 * @description 主播改名跟随的状态机（纯函数）：平台反查结果由调用方注入，本模块不碰页面也不碰网络
 * @module features/actors
 *
 * 为什么能自动跟随：凭据来自平台本身——在平台搜索旧 ID，平台会说这个旧 ID 属于谁。
 * 我们不算相似度。所以只有"唯一命中且平台承认这是他的历史 ID"才自动改；
 * 多候选、命中的人不在关注列表里、平台没标注历史 ID，一律摆到界面上等人点。
 * 反查失败不猜测：记一次失败，退避到下一轮再试。
 */
import type { ActorIdentity, ActorRecord } from '../../types';
import { findActorIdentity, unionFormerNames } from './actorIdentity';

/** 平台反查回来的一个候选账号。 */
export interface RenameCandidate {
  /** 平台返回的用户名 */
  name: string;
  /** 该平台上的主页地址 */
  url?: string;
  /** 平台内不随用户名变的编号；页面没给就留空 */
  platformStableId?: string;
}

/**
 * 平台反查结果，由采集层解析页面后注入。
 * - `unavailable`：请求失败或解析不出来 —— 没有任何凭据可用
 * - `noResult`：搜到了零条结果
 * - `candidates`：搜到一条或多条
 */
export type RenameLookup =
  | { status: 'unavailable'; reason?: string }
  | { status: 'noResult' }
  | {
      status: 'candidates';
      candidates: RenameCandidate[];
      /** 平台是否把被查询的旧名标注成该账号的历史 ID */
      platformMarksAsFormer: boolean;
    };

/** 待人确认的改名项。出现在界面列表里，一次点确认，不弹窗。 */
export interface PendingRenameReview {
  actorId: string;
  siteId: string;
  /** 本地记的、此刻在平台取不到的旧名 */
  staleName: string;
  /** 为什么要人确认 */
  reason: 'multipleCandidates' | 'notMarkedAsFormer' | 'noCandidate';
  candidates: RenameCandidate[];
  /** 这一项产生的时间（Unix 毫秒） */
  foundAt: number;
}

/** 状态机的三类输出。 */
export type RenameFollowOutcome =
  | { kind: 'follow'; identity: ActorIdentity }
  | { kind: 'confirmNeeded'; review: PendingRenameReview }
  | { kind: 'backoff'; failures: number; retryAt: number; reason: string };

export interface RenameFollowInput {
  actor: ActorRecord;
  /** 查询用的失效旧名；缺省取该平台身份的当前名 */
  staleName?: string;
  siteId: string;
  lookup: RenameLookup;
  /** 本轮时刻（Unix 毫秒），由调用方传入，便于用例复算 */
  now: number;
  /** 该身份此前连续反查失败的次数 */
  priorFailures?: number;
  /** 单次退避时长（毫秒）；连续失败按次数线性放大，沿用调用方现有扫描退避口径 */
  backoffMs?: number;
}

/** 默认退避：一次 6 小时，失败越多等越久，最长一天。上限由调用方按扫描节奏收紧。 */
export const DEFAULT_RENAME_BACKOFF_MS = 6 * 60 * 60 * 1000;

/**
 * 一天最多做多少次旧名反查的默认值，调用方可注入覆盖（不写死、也不做配置界面）。
 *
 * 依据：改名是小概率事件——按现有 299 个订阅规模，一天真正需要反查的失效身份通常只有几个，
 * 60 次足够用完还留足余量；再叠上"每轮每个失效身份最多查一次"，正常一轮根本到不了这个数。
 * 这个数字要等用户确认才算定稿，所以只作默认值，采集层可以按站点规模传别的值。
 */
export const DEFAULT_RENAME_DAILY_LOOKUP_LIMIT = 60;

/** 当前名不该同时出现在历史名里（改名绕回老名字时会出现这种重叠）。 */
function withoutCurrent(names: readonly string[], current: string): string[] {
  return names.filter(name => name && name !== current);
}

/** 反查配额：本轮查过谁、今天用掉多少次、算的是哪一天。 */
export interface RenameLookupBudget {
  /** 本轮已经反查过的身份键；同一轮里每个失效身份最多查一次 */
  queriedThisRound: string[];
  /** 当天已用次数 */
  usedToday: number;
  /** 当天标识（UTC 日期）；换天自动清零 */
  dayKey: string;
}

/** 空配额（一轮刚开始）。 */
export function createRenameLookupBudget(now: number): RenameLookupBudget {
  return { queriedThisRound: [], usedToday: 0, dayKey: renameDayKey(now) };
}

/** 按 UTC 日期算的天标识。 */
export function renameDayKey(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

/** 这个身份本轮还可以反查一次吗（每轮每个失效身份最多一次 + 当天总量上限）。 */
export function canLookupRename(
  budget: RenameLookupBudget,
  identityKey: string,
  now: number,
  dailyLimit: number = DEFAULT_RENAME_DAILY_LOOKUP_LIMIT,
): boolean {
  if (!identityKey) return false;
  const today = renameDayKey(now);
  // 换天了，旧的计数与本轮记录都不作数
  if (budget.dayKey !== today) return true;
  if (budget.queriedThisRound.includes(identityKey)) return false;
  return budget.usedToday < dailyLimit;
}

/** 记下一次反查：本轮不再重复查同一个身份，当天计数加一。返回新配额，不改入参。 */
export function recordRenameLookup(
  budget: RenameLookupBudget,
  identityKey: string,
  now: number,
): RenameLookupBudget {
  const today = renameDayKey(now);
  const rollover = budget.dayKey !== today;
  return {
    dayKey: today,
    usedToday: (rollover ? 0 : budget.usedToday) + 1,
    queriedThisRound: rollover ? [identityKey] : [...budget.queriedThisRound, identityKey],
  };
}

function buildReview(input: RenameFollowInput, staleName: string, reason: PendingRenameReview['reason'], candidates: RenameCandidate[]): RenameFollowOutcome {
  return {
    kind: 'confirmNeeded',
    review: {
      actorId: input.actor.id,
      siteId: input.siteId,
      staleName,
      reason,
      candidates,
      foundAt: input.now,
    },
  };
}

function buildBackoff(input: RenameFollowInput, staleName: string, reason: string): RenameFollowOutcome {
  const failures = (input.priorFailures ?? 0) + 1;
  const step = input.backoffMs ?? DEFAULT_RENAME_BACKOFF_MS;
  return { kind: 'backoff', failures, retryAt: input.now + failures * step, reason: reason || staleName };
}

/**
 * 判定一次改名反查该怎么处理。
 *
 * 唯一自动改的路径：候选恰好一条，且平台把被查的旧名标注为该账号的历史 ID。
 * 其余一律不改数据：多候选/没标注/零候选交给人确认，请求失败只记失败退避。
 */
export function decideRenameFollow(input: RenameFollowInput): RenameFollowOutcome {
  const known = findActorIdentity(input.actor, input.siteId);
  const staleName = (input.staleName ?? known?.current ?? '').trim();
  const lookup = input.lookup;

  if (lookup.status === 'unavailable') {
    return buildBackoff(input, staleName, lookup.reason ?? '反查请求未完成');
  }
  if (lookup.status === 'noResult') {
    return buildBackoff(input, staleName, '平台没有返回结果');
  }

  const candidates = (lookup.candidates ?? []).filter(candidate => candidate?.name);
  if (candidates.length === 0) {
    return buildBackoff(input, staleName, '平台没有返回结果');
  }
  if (candidates.length > 1) {
    return buildReview(input, staleName, 'multipleCandidates', candidates);
  }
  if (!lookup.platformMarksAsFormer) {
    return buildReview(input, staleName, 'notMarkedAsFormer', candidates);
  }

  const hit = candidates[0];
  const identity = known
    ? { ...known }
    : { siteId: input.siteId, current: staleName, former: [] as string[], currentUrl: hit.url ?? '', confirmedAt: 0 };
  const previous = staleName || identity.current;
  // 旧名进历史；换成 P→Q→P 这种绕回来的情况，此刻的当前名要从历史里挪出来
  const former = withoutCurrent(
    previous && previous !== hit.name
      ? unionFormerNames(identity.former, [previous])
      : unionFormerNames(identity.former, []),
    hit.name,
  );
  const platformStableId = hit.platformStableId ?? identity.platformStableId;

  return {
    kind: 'follow',
    identity: {
      siteId: identity.siteId,
      current: hit.name,
      former,
      currentUrl: hit.url ?? identity.currentUrl,
      confirmedAt: input.now,
      ...(platformStableId ? { platformStableId } : {}),
    },
  };
}

/**
 * 把跟随结果写回记录：换当前名、历史名并入、刷新确认时间，内部编号与别名一动不动。
 * 展示名与主页跟着当前用户名走，因为界面显示的就是"他现在的 ID"。
 */
export function applyRenameFollow(
  actor: ActorRecord,
  outcome: RenameFollowOutcome,
  now: number,
): { actor: ActorRecord; applied: boolean } {
  if (outcome.kind !== 'follow') return { actor, applied: false };
  const identity = outcome.identity;
  const others = (actor.identities ?? []).filter(item => item.siteId !== identity.siteId);
  // 用户手动改过展示名时不抢他的名字；身份列表和主页照旧更新
  const displayLocked = (actor.manuallyEditedFields ?? []).includes('name');
  return {
    applied: true,
    actor: {
      ...actor,
      name: displayLocked ? actor.name : identity.current,
      profileUrl: identity.currentUrl,
      identities: [...others, identity],
      updatedAt: now,
    },
  };
}

/**
 * 人点了确认：把选中的候选当成新当前名，走和自动跟随一样的落数据路径。
 * 候选不在列表里（对不上）时不做任何改动。
 */
export function applyConfirmedRename(
  actor: ActorRecord,
  review: PendingRenameReview,
  chosenName: string,
  now: number,
): { actor: ActorRecord; applied: boolean } {
  const hit = review.candidates.find(candidate => candidate.name === chosenName);
  if (!hit) return { actor, applied: false };
  const known = findActorIdentity(actor, review.siteId);
  const previous = review.staleName || known?.current || '';
  const identity: ActorIdentity = {
    siteId: review.siteId,
    current: hit.name,
    former: previous && previous !== hit.name
      ? unionFormerNames(known?.former, [previous])
      : unionFormerNames(known?.former, []),
    currentUrl: hit.url ?? known?.currentUrl ?? actor.profileUrl,
    confirmedAt: now,
    ...(hit.platformStableId ?? known?.platformStableId
      ? { platformStableId: hit.platformStableId ?? known?.platformStableId }
      : {}),
  };
  return applyRenameFollow(actor, { kind: 'follow', identity }, now);
}
