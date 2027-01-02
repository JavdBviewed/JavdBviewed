/**
 * @file types.ts
 * @description 消息中心领域类型：远端消息模型、来源、客户端展示态
 * @module features/messageCenter
 */

/** 消息来源：官方 Server、用户自建 Cloud，或本机扩展事件（线路更新/新作品/月报/Cloud 登录状态） */
export type MessageSource = 'official' | 'cloud' | 'local';

/** 消息类型（与三端契约同构） */
export type RemoteMessageKind = 'announcement' | 'system' | 'cloud';

/** 严重度：普通 / 注意 / 重要 */
export type RemoteMessageSeverity = 'normal' | 'notice' | 'important';

/** 消息状态 */
export type RemoteMessageStatus = 'active' | 'recalled';

/** 撤回后客户端怎么处理 */
export type RecallPolicy = 'show' | 'remove' | 'keep';

/** 消息附带的链接 */
export interface RemoteMessageLink {
  label: string;
  url: string;
}

/** 远端消息（官方与我的云同构） */
export interface RemoteMessage {
  id: string;
  /** 每次修改 +1，客户端据此判断是否需要更新本地副本 */
  revision: number;
  kind: RemoteMessageKind;
  severity: RemoteMessageSeverity;
  title: string;
  body: string;
  links?: RemoteMessageLink[];
  /** 发布时间，Unix 毫秒 */
  publishedAt: number;
  /** 过期时间，Unix 毫秒；过了之后仍可读正文，但链接禁用 */
  expiresAt?: number;
  status: RemoteMessageStatus;
  recallPolicy?: RecallPolicy;
  recallReason?: string;
}

/** 单来源的拉取结果 */
export interface SourceMessagesPayload {
  messages: RemoteMessage[];
  serverRevision: number;
}

/** 客户端展示用的撤回效果 */
export type ClientRecallEffect =
  | 'none'        // 未撤回
  | 'void'        // show：保留条目、置灰并禁用链接
  | 'possibly-expired'; // keep：保留原样，只标「可能已过期」

/** 打完来源、合并去重、套完撤回与过期判定后的客户端消息 */
export interface ClientMessage {
  source: MessageSource;
  id: string;
  /** 本地唯一键：`${source}:${id}` */
  key: string;
  revision: number;
  kind: RemoteMessageKind;
  severity: RemoteMessageSeverity;
  title: string;
  body: string;
  links: RemoteMessageLink[];
  publishedAt: number;
  expiresAt?: number;
  /** expiresAt 已过 */
  expired: boolean;
  /** 撤回处理结果；remove 与不认识的 recalled 已在合并阶段剔除，不会出现在列表里 */
  recall: ClientRecallEffect;
  recallReason?: string;
}

/** 来源拉取状态 */
export type SourceFetchStatus = 'ok' | 'failed';

/** 单来源一次拉取的结果（失败时不抛错，由调用方决定回退缓存） */
export interface SourceFetchOutcome {
  source: MessageSource;
  status: SourceFetchStatus;
  payload?: SourceMessagesPayload;
  error?: string;
}

/** 本地缓存里一份来源快照 */
export interface SourceCacheRecord {
  revision: number;
  messages: RemoteMessage[];
  fetchedAt: number;
}

/**
 * 单来源增量拉取游标：
 * - revision：上次成功拉取时服务端返回的 serverRevision，下次增量作为 since；
 * - version：上次请求用的客户端版本号，版本变化会改变服务端可见消息集合，需要重新全量；
 * - lastFullAt：上次 since=0 全量成功的时间（Unix 毫秒），用于定时全量对账；
 * - incrementalCount：自上次全量后已完成的增量次数，达到阈值后触发一次全量对账。
 */
export interface SourceCursor {
  revision: number;
  version: string;
  lastFullAt: number;
  incrementalCount: number;
}

/** 按来源各存一份游标 */
export type SourceCursorMap = Partial<Record<MessageSource, SourceCursor>>;

/** 已读记录：key -> 已读时间（Unix 毫秒） */
export type MessageKeyStampMap = Record<string, number>;

/** 来源状态（unknown = 本次未尝试，沿用缓存） */
export type SourceViewStatus = 'ok' | 'failed' | 'unknown';

/** 面板渲染用的完整快照 */
export interface MessageCenterSnapshot {
  messages: ClientMessage[];
  readKeys: MessageKeyStampMap;
  hiddenKeys: MessageKeyStampMap;
  unread: MessageUnreadCounts;
  sourceStatus: Record<MessageSource, SourceViewStatus>;
  sourceErrors: Partial<Record<MessageSource, string>>;
  /** 本次刷新失败但本地有上一次结果的来源（列表照旧显示旧结果） */
  staleSources: MessageSource[];
  /** 本次刷新失败且本地没有缓存的来源（该来源这一行为空） */
  missingSources: MessageSource[];
  /** 最近一次成功拉取的时间 */
  fetchedAt: number;
  /** 本地是否有任意一份来源缓存 */
  hasCache: boolean;
}

/** 未读计数（按来源分别计，角标为和） */
export interface MessageUnreadCounts {
  total: number;
  official: number;
  cloud: number;
  local: number;
}

/** 分类 chip */
export type MessageFilterChip = 'all' | 'unread' | 'official' | 'cloud' | 'local';
