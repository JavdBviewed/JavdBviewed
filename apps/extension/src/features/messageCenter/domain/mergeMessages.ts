/**
 * @file mergeMessages.ts
 * @description 合并官方 / 我的云两个来源：按 (source,id) 去重、套撤回三档与过期判定、按发布时间排序
 * @module features/messageCenter
 */
import type {
  ClientMessage,
  ClientRecallEffect,
  MessageSource,
  RemoteMessage,
} from './types';

export interface MergeMessagesInput {
  official?: RemoteMessage[];
  cloud?: RemoteMessage[];
  /** 本机扩展事件（线路更新 / 新作品 / 月报 / Cloud 登录状态），不走远端撤回 */
  local?: RemoteMessage[];
  /** 当前时间（Unix 毫秒），注入以便测试 */
  now: number;
}

export interface MergeMessagesResult {
  /** 通过撤回过滤的客户端消息，按 publishedAt 倒序（同时间按 key 升序稳定排序） */
  messages: ClientMessage[];
  /** 被撤回处理剔除的消息键（remove / 不认识的 recalled），调用方应从本地已读与删除记录里清掉 */
  purgeReadKeys: string[];
}

type SourcedMessage = { source: MessageSource; message: RemoteMessage };

/** 本地唯一的消息键：来源 + 稳定 id */
export function buildMessageKey(source: MessageSource, id: string): string {
  return `${source}:${id}`;
}

/**
 * 合并两个来源并逐个套用客户端口径：
 * - 去重：同一来源同一 id 只保留 revision 较高的一条（revision 相同保留先到的）；
 * - recalled + show：保留条目，recall='void'（展示层置灰 + 「该消息已作废」+ 链接禁用）；
 * - recalled + remove：从列表移除并交给调用方清本地已读；
 * - recalled + keep：保留原样，recall='possibly-expired'（只标「可能已过期」）；
 * - recalled 但 recallPolicy 缺失/不认识：客户端不认这一档，直接过滤掉，不展示可能失效的链接；
 * - active 且 expiresAt 已过：expired=true（正文可读、链接禁用、不计未读）。
 */
export function mergeMessages(input: MergeMessagesInput): MergeMessagesResult {
  const official = dedupeSource(input.official ?? [], 'official');
  const cloud = dedupeSource(input.cloud ?? [], 'cloud');
  const local = dedupeSource(input.local ?? [], 'local');
  const combined: SourcedMessage[] = [...official, ...cloud, ...local];

  const messages: ClientMessage[] = [];
  const purgeReadKeys: string[] = [];

  for (const item of combined) {
    const key = buildMessageKey(item.source, item.message.id);
    const recallOutcome = resolveRecall(item.message);

    if (recallOutcome === 'drop') {
      // remove 与不认识的 recalled 都不进列表，同时清掉本地已读记录，避免未读虚高
      purgeReadKeys.push(key);
      continue;
    }

    const expired = typeof item.message.expiresAt === 'number'
      && Number.isFinite(item.message.expiresAt)
      && input.now >= item.message.expiresAt;

    const clientMessage: ClientMessage = {
      source: item.source,
      id: item.message.id,
      key,
      revision: item.message.revision,
      kind: item.message.kind,
      severity: item.message.severity,
      title: item.message.title,
      body: item.message.body,
      links: item.message.links ? [...item.message.links] : [],
      publishedAt: item.message.publishedAt,
      expired,
      recall: recallOutcome,
    };

    if (typeof item.message.expiresAt === 'number' && Number.isFinite(item.message.expiresAt)) {
      clientMessage.expiresAt = item.message.expiresAt;
    }
    if (item.message.recallReason) {
      clientMessage.recallReason = item.message.recallReason;
    }

    messages.push(clientMessage);
  }

  messages.sort(compareByPublishedAtDesc);

  return { messages, purgeReadKeys };
}

/** 同一来源内按 id 去重：revision 高者胜出；相同 revision 保留先到的 */
function dedupeSource(list: RemoteMessage[], source: MessageSource): SourcedMessage[] {
  const byId = new Map<string, RemoteMessage>();
  for (const message of list) {
    const existing = byId.get(message.id);
    if (!existing || message.revision > existing.revision) {
      byId.set(message.id, message);
    }
  }
  return [...byId.values()].map(message => ({ source, message }));
}

/**
 * 决定一条消息的撤回展示档：
 * - 返回 'drop' 表示不进列表（并清本地已读）；
 * - 其余返回客户端可展示的撤回效果。
 */
function resolveRecall(message: RemoteMessage): ClientRecallEffect | 'drop' {
  if (message.status !== 'recalled') return 'none';

  switch (message.recallPolicy) {
    case 'show':
      return 'void';
    case 'keep':
      return 'possibly-expired';
    case 'remove':
    default:
      // remove 是移除；recallPolicy 缺失/不认识时按「客户端不认这一档」过滤，宁可少显示
      return 'drop';
  }
}

function compareByPublishedAtDesc(left: ClientMessage, right: ClientMessage): number {
  if (right.publishedAt !== left.publishedAt) return right.publishedAt - left.publishedAt;
  return left.key < right.key ? -1 : left.key > right.key ? 1 : 0;
}
