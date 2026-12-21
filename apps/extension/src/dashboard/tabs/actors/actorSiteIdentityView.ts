/**
 * @file actorSiteIdentityView.ts
 * @description 站点演员卡片上要显示的资料：名字、站点名、平台 ID、历史 ID 与关注状态
 * @module dashboard/tabs/actors
 *
 * 来源站点没有影片、没有导演、没有增强信息，这些一块都不出现在这里；站点名就是它自己的名字，
 * 不再归到一个类别里。
 *
 * 这里只给卡片正文取字段。以前那张"看资料"弹窗已经按用户要求去掉（有了编辑功能就不需要它），
 * 弹窗专用的整块 HTML 与历史 ID 列表渲染一并删掉；还在用的字段（站点名、关注状态、曾用 ID）
 * 一个都没少，卡片正文照旧取它们。
 */
import type { ActorIdentity, ActorRecord } from '../../../types';
import { actorSourceLabel, findActorIdentity, resolveActorSource } from '../../../features/actors';

export interface IdentityFormerName {
  name: string;
  /** 历史名各自的确切确认时间页面没存（只存最近一次），列表统一显示这条身份的确认时间 */
  confirmedAt: number;
}

/** 站点演员卡片正文里的字段（卡片渲染用；不再有独立资料卡）。 */
export interface ActorSiteCardDetail {
  /** 展示名（当前 ID） */
  displayName: string;
  /** 内部编号：改名换平台都不变，界面说"这是我们库里的编号" */
  internalId: string;
  /** 平台显示名，例如 StripChat */
  siteLabel: string;
  /** 平台标识 */
  siteId: string;
  /** 当前 ID（平台此刻能访问到的那个用户名） */
  currentId: string;
  /** 历史 ID 列表 */
  formerNames: IdentityFormerName[];
  /** 主页 */
  homeUrl: string;
  /** 头像 */
  avatarUrl: string;
  /** 关注状态文案 */
  followText: string;
  /** 是否关注（界面按此决定星标） */
  followed: boolean;
  /** 最近一次平台确认时间；没有则 0 */
  lastConfirmedAt: number;
}

/**
 * 从演员记录取出这个人在站点上的资料。没有任何身份信息时按记录本身兜底，
 * 卡片仍只显示这些字段——不去凑作品数、也不显示导演。
 */
export function buildActorSiteIdentity(actor: ActorRecord, siteId?: string): ActorSiteCardDetail {
  const identity: ActorIdentity | undefined = siteId
    ? findActorIdentity(actor, siteId)
    : (findActorIdentity(actor, resolveActorSource(actor)) ?? (actor.identities ?? [])[0]);
  const followed = actor.favorited !== false;
  const fallbackPlatform = actorSourceLabel(actor.source);

  return {
    displayName: identity?.current || actor.name,
    internalId: actor.id,
    siteLabel: identity?.siteId ? actorSourceLabel(identity.siteId) : fallbackPlatform,
    siteId: identity?.siteId ?? String(actor.source ?? ''),
    currentId: identity?.current || actor.name,
    formerNames: (identity?.former ?? []).map(name => ({
      name,
      confirmedAt: identity?.confirmedAt ?? 0,
    })),
    homeUrl: identity?.currentUrl || actor.profileUrl || '',
    avatarUrl: actor.avatarUrl ?? '',
    followText: followed ? '已关注' : '未关注',
    followed,
    lastConfirmedAt: identity?.confirmedAt ?? 0,
  };
}
