/**
 * @file messageQueries.ts
 * @description 消息列表的筛选、未读计数、今天/昨天/更早分组与时间文案
 * @module features/messageCenter
 */
import type {
  ClientMessage,
  MessageFilterChip,
  MessageKeyStampMap,
  MessageSource,
  MessageUnreadCounts,
} from './types';

export interface MessageQueryContext {
  readKeys: MessageKeyStampMap;
  hiddenKeys: MessageKeyStampMap;
  query?: string;
  chip?: MessageFilterChip;
}

/** 是否计入未读：已作废（show 撤回）与已过期都不计；被本地删除的不计；已读的不计 */
export function isMessageUnread(message: ClientMessage, context: MessageQueryContext): boolean {
  if (!isMessageVisible(message, context.hiddenKeys)) return false;
  if (message.recall === 'void') return false;
  if (message.expired) return false;
  return !isMessageRead(message, context.readKeys);
}

export function isMessageRead(message: ClientMessage, readKeys: MessageKeyStampMap): boolean {
  return Object.prototype.hasOwnProperty.call(readKeys, message.key);
}

export function isMessageVisible(message: ClientMessage, hiddenKeys: MessageKeyStampMap): boolean {
  return !Object.prototype.hasOwnProperty.call(hiddenKeys, message.key);
}

/** 未读按来源分别计，角标取 total */
export function countUnread(messages: ClientMessage[], context: MessageQueryContext): MessageUnreadCounts {
  const counts: MessageUnreadCounts = { total: 0, official: 0, cloud: 0, local: 0 };
  for (const message of messages) {
    if (!isMessageUnread(message, context)) continue;
    counts.total += 1;
    counts[message.source] += 1;
  }
  return counts;
}

/** 分类 chip + 搜索过滤；顺序沿用传入顺序（已按发布时间倒序） */
export function filterMessages(messages: ClientMessage[], context: MessageQueryContext): ClientMessage[] {
  const needle = (context.query ?? '').trim().toLowerCase();
  return messages.filter((message) => {
    if (!isMessageVisible(message, context.hiddenKeys)) return false;
    if (context.chip === 'unread' && !isMessageUnread(message, context)) return false;
    if (context.chip === 'official' && message.source !== 'official') return false;
    if (context.chip === 'cloud' && message.source !== 'cloud') return false;
    if (context.chip === 'local' && message.source !== 'local') return false;
    if (!needle) return true;
    return message.title.toLowerCase().includes(needle) || message.body.toLowerCase().includes(needle);
  });
}

/** chip 上的数字：全部 / 未读 / 官方 / 我的云 */
export function countForChip(
  messages: ClientMessage[],
  chip: MessageFilterChip,
  context: MessageQueryContext,
): number {
  if (chip === 'unread') return countUnread(messages, context).total;
  return messages.filter((message) => {
    if (!isMessageVisible(message, context.hiddenKeys)) return false;
    if (chip === 'official') return message.source === 'official';
    if (chip === 'cloud') return message.source === 'cloud';
    if (chip === 'local') return message.source === 'local';
    return true;
  }).length;
}

export type DayBucket = 'today' | 'yesterday' | 'earlier';

export interface DayGroup {
  bucket: DayBucket;
  label: string;
  messages: ClientMessage[];
}

const DAY_GROUP_LABEL: Record<DayBucket, string> = {
  today: '今天',
  yesterday: '昨天',
  earlier: '更早',
};

const DAY_GROUP_ORDER: readonly DayBucket[] = ['today', 'yesterday', 'earlier'];

/** 按本地日历日切「今天 / 昨天 / 更早」，空的组不返回 */
export function groupMessagesByDay(messages: ClientMessage[], now: number): DayGroup[] {
  const buckets = new Map<DayBucket, ClientMessage[]>();
  for (const message of messages) {
    const bucket = resolveDayBucket(message.publishedAt, now);
    const list = buckets.get(bucket);
    if (list) {
      list.push(message);
    } else {
      buckets.set(bucket, [message]);
    }
  }

  const groups: DayGroup[] = [];
  for (const bucket of DAY_GROUP_ORDER) {
    const list = buckets.get(bucket);
    if (!list || !list.length) continue;
    groups.push({ bucket, label: DAY_GROUP_LABEL[bucket], messages: list });
  }
  return groups;
}

/** 今天/昨天按日历日差算，超过昨天一律归「更早」 */
export function resolveDayBucket(publishedAt: number, now: number): DayBucket {
  const diffDays = Math.floor((startOfLocalDay(now) - startOfLocalDay(publishedAt)) / 86_400_000);
  if (diffDays <= 0) return 'today';
  if (diffDays === 1) return 'yesterday';
  return 'earlier';
}

function startOfLocalDay(timestamp: number): number {
  const date = new Date(timestamp);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** 今天/昨天显示 HH:mm，更早显示 MM-DD HH:mm */
export function formatMessageTime(publishedAt: number, now: number): string {
  const date = new Date(publishedAt);
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const bucket = resolveDayBucket(publishedAt, now);
  if (bucket === 'earlier') {
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${month}-${day} ${hours}:${minutes}`;
  }
  return `${hours}:${minutes}`;
}

/** 面板副标题：「4 条 · 3 条未读」 */
export function formatPanelSubtitle(total: number, unread: number): string {
  return `${total} 条 · ${unread} 条未读`;
}

/** 角标文案：0 不显示，超过 99 显示 99+ */
export function formatBadgeText(unread: number): string {
  if (unread <= 0) return '';
  if (unread > 99) return '99+';
  return String(unread);
}

/** 来源标签（不写死在各处） */
export function getSourceLabel(source: MessageSource): string {
  if (source === 'official') return '官方';
  if (source === 'local') return '本机';
  return '我的云';
}

/** 列表摘要：正文压成两行以内的纯文本 */
export function buildMessageSummary(body: string, maxLength = 120): string {
  const flat = body.replace(/\s+/g, ' ').trim();
  if (flat.length <= maxLength) return flat;
  return `${flat.slice(0, maxLength)}…`;
}

/** 正文按空行切段（MVP 不解析 markdown） */
export function splitMessageBody(body: string): string[] {
  const paragraphs = body
    .split(/\n\s*\n/)
    .map(paragraph => paragraph.trim())
    .filter(Boolean);
  if (paragraphs.length) return paragraphs;
  return body.trim() ? [body.trim()] : [];
}
