/**
 * @file siteActorRefreshWorkflow.ts
 * @description 站点演员（没有影片的来源，如 StripChat）的「同步」：重读这一站，刷新这条记录的资料
 * @module dashboard/tabs/actors
 *
 * 演员卡片上的「同步」对所有站点都要有，但两档的走法不同：
 * - 有影片的站点（JP-AV）走 JavDB 元数据刷新，见 `metadataRefreshWorkflow`；
 * - 只有账号的来源（AV-LIVE）没有 JavDB 演员页可抓，走这一站现成的读取流程重读一遍，
 *   这条记录的名字、头像、关注状态会在这一轮里被刷新。
 *
 * 没有现成流程的站点不摆"点了没反应"的按钮：`resolveActorSiteRefresh` 返回 null，
 * 卡片把同步按钮置灰并在 title 里说明原因。
 */
import type { ActorRecord } from '../../../types';
import { actorSiteHasVideos, actorSourceLabel, resolveActorSource } from '../../../features/actors';
import { STRIPCHAT_SITE_ID } from '../../../features/siteSupport/adapters/stripchat';
import type { ActorMetadataRefreshResult, ActorRefreshChanges } from './metadataRefreshModel';

/** 一轮重读的结果：写进去几条，或者为什么没跑成。 */
export type ActorSiteRoundOutcome =
  | { ok: true; applied: boolean; written: number }
  | { ok: false; message: string };

/** 一个站点现成的读取流程登记项。 */
export interface ActorSiteRefreshSource {
  siteId: string;
  /** 跑这一站现成的读取流程；写进去多少条如实回报 */
  runRound(): Promise<ActorSiteRoundOutcome>;
}

/**
 * 已经接上"重读这一站"的站点。加站点时在这里登记一行，演员卡片上的同步按钮就自动可用；
 * 没登记的站点照实置灰，不做成一个点了没反应的按钮。
 */
export const SITE_ACTOR_REFRESH_SOURCES: readonly ActorSiteRefreshSource[] = [
  {
    siteId: STRIPCHAT_SITE_ID,
    runRound: async () => {
      // 页面依赖走动态 import：卡片的渲染只查这张表，不把采集链路拖进演员库首屏
      const { runStripchatFollowRoundWithDb } = await import('../../stripchatFollowsEntry');
      // StripChat 的现成流程就是关注页采集：跑一轮会把这批记录里变了的写回本机
      const result = await runStripchatFollowRoundWithDb({ apply: true });
      if (!result.ok) {
        return { ok: false, message: '这一站这次没读到关注页，稍后再试一次' };
      }
      return { ok: true, applied: result.applied, written: result.written };
    },
  },
];

export interface ActorSiteRefreshPlan {
  siteId: string;
  /** 站点显示名，提示语里说清刷的是哪一站 */
  siteLabel: string;
}

/** 这一站现成的读取流程；没有则 undefined。 */
export function resolveActorSiteRefreshSource(plan: ActorSiteRefreshPlan): ActorSiteRefreshSource | undefined {
  return SITE_ACTOR_REFRESH_SOURCES.find(source => source.siteId === plan.siteId);
}

/** 这一条记录该走哪条同步路径；返回 null = 这一站还没有可以重读的流程。 */
export function resolveActorSiteRefresh(
  actor: Pick<ActorRecord, 'source'> | null | undefined,
): ActorSiteRefreshPlan | null {
  if (!actor) return null;
  // 有影片的站点走 JavDB 元数据刷新，不在这条路上
  if (actorSiteHasVideos(actor)) return null;
  const siteId = resolveActorSource(actor);
  if (!SITE_ACTOR_REFRESH_SOURCES.some(source => source.siteId === siteId)) return null;
  return { siteId, siteLabel: actorSourceLabel(siteId) };
}

/**
 * 一批里同一站只重读一次：整站重读跑一遍就够了，重复跑只是把同一件事再做一次。
 * 返回 true 表示这一站这一批还没跑过、该跑。
 */
export function claimSiteRound(claimed: Set<string>, siteId: string): boolean {
  if (claimed.has(siteId)) return false;
  claimed.add(siteId);
  return true;
}

export interface ActorSiteRefreshWorkflowDeps {
  runRound(plan: ActorSiteRefreshPlan): Promise<ActorSiteRoundOutcome>;
  reloadActors(): Promise<void>;
  refreshStats(): Promise<void>;
  dispatchDataUpdated(): void;
  log(level: 'INFO' | 'WARN', message: string, data?: unknown): void | Promise<void>;
}

/** 这一轮改的是整站的记录，没有逐字段的对比，所以字段变化一项都不报。 */
const NO_FIELD_CHANGES: ActorRefreshChanges = {
  nameChanged: false,
  avatarChanged: false,
  genderChanged: false,
  categoryChanged: false,
};

export async function refreshSiteActorWorkflow(
  actor: Pick<ActorRecord, 'id' | 'source'>,
  deps: ActorSiteRefreshWorkflowDeps,
): Promise<ActorMetadataRefreshResult> {
  const plan = resolveActorSiteRefresh(actor);
  if (!plan) {
    throw new Error('这一站没有可以重读的入口');
  }

  const outcome = await deps.runRound(plan);

  if (!outcome.ok) {
    void deps.log('WARN', '站点演员同步没有完成', {
      actorId: actor.id,
      siteId: plan.siteId,
      message: outcome.message,
    });
    return {
      success: false,
      changes: NO_FIELD_CHANGES,
      siteRefresh: { siteLabel: plan.siteLabel, written: null, message: outcome.message },
    };
  }

  const written = outcome.applied ? outcome.written : 0;
  if (written > 0) {
    await deps.reloadActors();
    await deps.refreshStats();
    deps.dispatchDataUpdated();
  }
  void deps.log('INFO', '站点演员同步完成', {
    actorId: actor.id,
    siteId: plan.siteId,
    written,
  });

  return {
    success: true,
    changes: NO_FIELD_CHANGES,
    siteRefresh: { siteLabel: plan.siteLabel, written },
  };
}
