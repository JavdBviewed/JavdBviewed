/**
 * @file streamerFollowMerge.ts
 * @description 关注页采集结果 → 演员记录的合并计划：改名跟随全自动，缺编号只按名字回填
 * @module features/actors
 *
 * 两条路径，凭据不同（决策依据见任务线 research）：
 * - **主路径（有平台编号）**：`data-model-id` 是平台自己渲染的不可变编号。同一编号出现新的
 *   用户名 ⇒ 旧名并入 `former[]`、`current` 换新名，**不需要人工确认**——这里没有猜测成分，
 *   是平台承认"这个编号就是这个人"。实现上直接复用 `decideRenameFollow` + `applyRenameFollow`：
 *   把"编号相同的观测"构造成"唯一候选且平台标注为同一账号"的反查结果，走同一落数据路径。
 * - **兜底路径（缺平台编号）**：条目只有用户名 ⇒ 只按当前用户名对齐回填头像/主页，
 *   **绝不自动改名**（没凭据就不改），也不进"待确认"制造噪音；旧名反查那套
 *   （唯一候选自动跟 / 多候选交人确认）仍留在 `identityRenameFollow.ts` 服务编号缺失的身份。
 *
 * 防污染闸（lead 拍板的阈值，默认 10%，可注入）：缺编号条目占比超过上限 ⇒ 整轮不可信，
 * 一个字段都不写，只回诊断数字。防的是一次页面改版把已有身份关系写坏——这批数据一旦写进去，
 * 内部编号和历史名关系就生成了，事后纠正得手工清，所以宁可整轮不落笔。
 *
 * 计划与落笔分开：`planStreamerFollowMerge` 是纯函数（apply:false 形态 = 只调它看数字）；
 * `applyStreamerFollowPlan` 只负责按计划调注入的 upsert，不可信的计划直接拒绝执行。
 */
import type { ActorIdentity, ActorRecord } from '../../types';
import { resolveActorSource } from '../../shared/records/actorSource';
import { findActorIdentity } from './actorIdentity';
import { applyRenameFollow, decideRenameFollow, type RenameLookup } from './identityRenameFollow';

/** 采集层交给合并层的一条关注观测。 */
export interface ObservedFollow {
  /** 用户名（当前） */
  userName: string;
  /** 平台不可变编号；缺 = 这条只能走兜底路径 */
  platformStableId?: string;
  /** 当前主页 */
  profileUrl?: string;
  /** 头像 */
  avatarUrl?: string;
  /** 疑似显示名（alt）；合并层现在不采信，只在计划里透传供报告 */
  displayName?: string;
}

/** 一轮合并的数字汇总（报告、界面提示都用这一份）。 */
export interface FollowMergeStats {
  /** 交给合并层的观测条数（去重前） */
  observed: number;
  /** 去重后实际处理的观测数 */
  deduped: number;
  /** 其中缺平台编号的条数 */
  missingStableId: number;
  /** 缺编号占比（0-1；observed=0 时为 0） */
  missingStableIdRatio: number;
  /** 会被新建的演员记录数 */
  created: number;
  /** 会被自动跟随的改名数（凭据=平台编号） */
  renamed: number;
  /** 回填了平台编号的既有身份数 */
  backfilled: number;
  /** 名字没变、只刷新头像/主页的条数 */
  refreshed: number;
  /** 完全没变化、不动的条数 */
  unchanged: number;
  /** 形状对不上（同名冲突/已处理过）被跳过的条数 */
  ambiguous: number;
}

/** 一处计划内更新（改名时附带 from/to，供报告与日志计数，不含名字以外的细节）。 */
export interface FollowMergeUpdate {
  before: ActorRecord;
  after: ActorRecord;
  /** 自动跟随的改名（有编号凭据才会出现这一项） */
  rename?: { from: string; to: string };
}

/** 合并计划。trusted=false 时 creates/updates 必为空数组，只有 stats。 */
export interface FollowMergePlan {
  /** 这一轮能不能落笔 */
  trusted: boolean;
  /** 不可信的原因（落笔被拒时给调用方复述）；not-finished = 这一轮没确认滚完，条数不可信 */
  refusal?: 'stable-scarcity' | 'not-finished';
  stats: FollowMergeStats;
  creates: ActorRecord[];
  updates: FollowMergeUpdate[];
}

export interface PlanStreamerFollowInput {
  actors: readonly ActorRecord[];
  siteId: string;
  observed: readonly ObservedFollow[];
  /** 本轮时刻（Unix 毫秒） */
  now: number;
  /** 内部编号由我们生成：新记录调这个注入函数取 id；缺省用 `<站点名>-<平台编号>`，无编号时带随机尾 */
  mintActorId?: (observed: ObservedFollow) => string;
  /**
   * 缺平台编号条目的占比上限（0-1）。超过即整轮不可信。
   * 默认 0.1：这是 lead 在 12-01 拍板的数字（卡片模板上 data-model-id 必带，
   * 成批缺失基本只能是页面改版导致的半解析），**不是用户提出的要求，待用户确认**。
   */
  stableIdMissingRatioLimit?: number;
}

/** 默认缺编号占比上限（见输入项注释的来历）。 */
export const DEFAULT_STABLE_ID_MISSING_RATIO_LIMIT = 0.1;

/** 新记录缺编号时的内部编号兜底后缀生成器（注入缺省用；有编号时直接用编号更稳）。 */
function defaultSuffix(): string {
  return Math.random().toString(36).slice(2, 10);
}

function emptyStats(observed: number): FollowMergeStats {
  return {
    observed,
    deduped: 0,
    missingStableId: 0,
    missingStableIdRatio: 0,
    created: 0,
    renamed: 0,
    backfilled: 0,
    refreshed: 0,
    unchanged: 0,
    ambiguous: 0,
  };
}

/** 把一条观测合并进某人的该站点身份：换名走既有状态机，名字没变只刷新附属字段。 */
function mergeIntoActor(
  actor: ActorRecord,
  entry: ObservedFollow,
  siteId: string,
  now: number,
): { update?: FollowMergeUpdate; kind: 'renamed' | 'backfilled' | 'refreshed' | 'unchanged' } {
  const known = findActorIdentity(actor, siteId);
  if (!known) {
    // 归这个站点管却查不到站点身份：补一条（不该发生，宁可补也不丢观测）
    const identity: ActorIdentity = {
      siteId,
      current: entry.userName,
      former: [],
      currentUrl: entry.profileUrl ?? actor.profileUrl,
      confirmedAt: now,
      ...(entry.platformStableId ? { platformStableId: entry.platformStableId } : {}),
    };
    return {
      kind: 'backfilled',
      update: { before: actor, after: { ...actor, identities: [...(actor.identities ?? []), identity], updatedAt: now } },
    };
  }
  const sameName = known.current === entry.userName;
  // 只差大小写按"同一个人换了写法"处理：当前名跟着页面渲染的 slug 走，旧写法不进历史
  //（历史名的语义是"平台承认用过的账号"，把大小写变体塞进去会污染"曾用 ID 也能搜到"这个口径）
  const caseOnly = !sameName && known.current.toLowerCase() === entry.userName.toLowerCase();
  if (sameName || caseOnly) {
    const nextIdentity: ActorIdentity = {
      ...known,
      current: entry.userName,
      ...(entry.platformStableId && !known.platformStableId ? { platformStableId: entry.platformStableId } : {}),
      ...(entry.profileUrl ? { currentUrl: entry.profileUrl } : {}),
    };
    const identityChanged = nextIdentity.platformStableId !== known.platformStableId
      || nextIdentity.currentUrl !== known.currentUrl
      || nextIdentity.current !== known.current;
    const avatarChanged = !!entry.avatarUrl && entry.avatarUrl !== actor.avatarUrl;
    if (!identityChanged && !avatarChanged) return { kind: 'unchanged' };
    const after: ActorRecord = {
      ...actor,
      identities: (actor.identities ?? []).map(item => item?.siteId === siteId ? nextIdentity : item),
      ...(avatarChanged ? { avatarUrl: entry.avatarUrl } : {}),
      updatedAt: now,
    };
    // 展示名跟着新写法走，除非用户手动锁过展示名（manuallyEditedFields 含 name 就不抢）
    const displayLocked = (actor.manuallyEditedFields ?? []).includes('name');
    if (!displayLocked && actor.name === known.current) {
      after.name = entry.userName;
    }
    return { kind: entry.platformStableId && !known.platformStableId ? 'backfilled' : 'refreshed', update: { before: actor, after } };
  }
  // 名字不同：只有拿到平台编号才有自动跟随的凭据；缺编号绝不在这条路径上改名
  if (!entry.platformStableId) return { kind: 'unchanged' };
  // 观测本身就是"平台说这个编号的当前名是 X"——构造成状态机里"唯一候选且平台承认"的输入
  const lookup: RenameLookup = {
    status: 'candidates',
    candidates: [{ name: entry.userName, ...(entry.profileUrl ? { url: entry.profileUrl } : {}), platformStableId: entry.platformStableId }],
    platformMarksAsFormer: true,
  };
  const outcome = decideRenameFollow({ actor, siteId, lookup, now });
  if (outcome.kind !== 'follow') return { kind: 'unchanged' };
  const applied = applyRenameFollow(actor, outcome, now);
  if (!applied.applied) return { kind: 'unchanged' };
  const after: ActorRecord = entry.avatarUrl ? { ...applied.actor, avatarUrl: entry.avatarUrl } : applied.actor;
  return { kind: 'renamed', update: { before: actor, after, rename: { from: known.current, to: entry.userName } } };
}

/**
 * 生成一轮合并计划（纯函数，一个字段都不写库）。
 * `apply:false` 的用法就是只调这个函数读 stats/creates/updates 的数字。
 */
export function planStreamerFollowMerge(input: PlanStreamerFollowInput): FollowMergePlan {
  const siteId = input.siteId;
  const stats = emptyStats(input.observed.length);
  const creates: ActorRecord[] = [];
  const updates: FollowMergeUpdate[] = [];
  if (!siteId || input.observed.length === 0) {
    return { trusted: true, stats, creates, updates };
  }

  // 去重：同编号一条，同用户名一条（采集层已去过一次，这里防别的调用方塞重复）
  const deduped: ObservedFollow[] = [];
  const seenStable = new Set<string>();
  const seenName = new Set<string>();
  for (const entry of input.observed) {
    const userName = typeof entry?.userName === 'string' ? entry.userName.trim() : '';
    if (!userName) continue;
    const stable = typeof entry.platformStableId === 'string' && /^\d{4,16}$/.test(entry.platformStableId) ? entry.platformStableId : undefined;
    if (stable && seenStable.has(stable)) continue;
    const nameKey = userName.toLowerCase();
    if (seenName.has(nameKey)) continue;
    if (stable) seenStable.add(stable);
    seenName.add(nameKey);
    // 重新组装而不是覆盖：形状不对的原值（'not-numeric' 一类）必须整个丢掉，
    // 否则它会穿过合并层落到身份表里
    const { platformStableId: _dropped, ...rest } = entry;
    deduped.push({ ...rest, userName, ...(stable ? { platformStableId: stable } : {}) });
  }
  stats.deduped = deduped.length;
  stats.missingStableId = deduped.filter(entry => !entry.platformStableId).length;
  stats.missingStableIdRatio = deduped.length > 0 ? stats.missingStableId / deduped.length : 0;

  // 防污染闸：缺编号占比过高 ⇒ 整轮不可信，不产出任何写操作
  const limit = typeof input.stableIdMissingRatioLimit === 'number' ? input.stableIdMissingRatioLimit : DEFAULT_STABLE_ID_MISSING_RATIO_LIMIT;
  if (deduped.length > 0 && stats.missingStableIdRatio > limit) {
    return { trusted: false, refusal: 'stable-scarcity', stats, creates: [], updates: [] };
  }

  const scoped = input.actors.filter(actor => resolveActorSource(actor) === siteId);
  const byStable = new Map<string, ActorRecord>();
  const byName = new Map<string, Array<{ actor: ActorRecord; identity: ActorIdentity }>>();
  for (const actor of scoped) {
    for (const identity of actor.identities ?? []) {
      if (identity?.siteId !== siteId) continue;
      if (identity.platformStableId && !byStable.has(identity.platformStableId)) byStable.set(identity.platformStableId, actor);
      const key = (identity.current ?? '').toLowerCase();
      if (!key) continue;
      const bucket = byName.get(key) ?? [];
      bucket.push({ actor, identity });
      byName.set(key, bucket);
    }
  }
  const touched = new Set<string>();

  for (const entry of deduped) {
    const stableHit = entry.platformStableId ? byStable.get(entry.platformStableId) : undefined;
    if (stableHit && !touched.has(stableHit.id)) {
      touched.add(stableHit.id);
      const result = mergeIntoActor(stableHit, entry, siteId, input.now);
      if (result.update) updates.push(result.update);
      stats[result.kind] += 1;
      continue;
    }
    if (stableHit && touched.has(stableHit.id)) {
      // 同一人两条观测都带编号且已被处理：形状异常，跳过不动
      stats.ambiguous += 1;
      continue;
    }
    const nameHits = byName.get(entry.userName.toLowerCase()) ?? [];
    const usable = nameHits.filter(hit => !touched.has(hit.actor.id));
    if (usable.length === 1) {
      const hit = usable[0];
      const hitStable = hit.identity.platformStableId;
      if (entry.platformStableId && hitStable && hitStable !== entry.platformStableId) {
        // 用户名此刻被另一个编号占着：这条观测要么人换了新账号、要么编号被重新分配，
        // 没有"这就是同一个人"的凭据，整条跳过等反查路径，绝不在这里硬并
        stats.ambiguous += 1;
        continue;
      }
      // 名字对得上：缺编号就只回填头像/主页；有编号且旧记录没编号就顺带补上；同名不同编号才拦下
      touched.add(hit.actor.id);
      const result = mergeIntoActor(hit.actor, entry, siteId, input.now);
      if (result.update) updates.push(result.update);
      stats[result.kind === 'renamed' ? 'ambiguous' : result.kind] += 1;
      continue;
    }
    if (usable.length > 1) {
      // 同名多条：分不清这条观测归谁，跳过
      stats.ambiguous += 1;
      continue;
    }
    // 查无此人：新建。内部编号仍由我们生成（注入），有平台编号时顺手用作 id 后缀，可复算。
    const id = input.mintActorId
      ? input.mintActorId(entry)
      : `${siteId}-${entry.platformStableId ?? defaultSuffix()}`;
    const identity: ActorIdentity = {
      siteId,
      current: entry.userName,
      former: [],
      currentUrl: entry.profileUrl ?? '',
      confirmedAt: input.now,
      ...(entry.platformStableId ? { platformStableId: entry.platformStableId } : {}),
    };
    creates.push({
      id,
      name: entry.userName,
      source: siteId,
      aliases: [],
      gender: 'unknown',
      category: 'unknown',
      ...(entry.avatarUrl ? { avatarUrl: entry.avatarUrl } : {}),
      profileUrl: entry.profileUrl ?? '',
      createdAt: input.now,
      updatedAt: input.now,
      identities: [identity],
    });
    stats.created += 1;
  }

  return { trusted: true, stats, creates, updates };
}

/**
 * 按计划落笔：只调注入的 upsert，不可信的计划一个写调用都不发。
 * 返回写了几条；refused=true 表示计划被拒（缺编号占比过高），什么都没写。
 */
export async function applyStreamerFollowPlan(
  plan: FollowMergePlan,
  deps: { upsertActor: (record: ActorRecord) => Promise<void> },
): Promise<{ refused: boolean; written: number }> {
  if (!plan.trusted) return { refused: true, written: 0 };
  const records = [...plan.creates, ...plan.updates.map(update => update.after)];
  for (const record of records) {
    await deps.upsertActor(record);
  }
  return { refused: false, written: records.length };
}
