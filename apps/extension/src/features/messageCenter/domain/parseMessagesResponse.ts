/**
 * @file parseMessagesResponse.ts
 * @description 把 /v1/messages 的未知响应体收敛成可靠的远端消息模型
 * @module features/messageCenter
 */
import type {
  RecallPolicy,
  RemoteMessage,
  RemoteMessageKind,
  RemoteMessageLink,
  RemoteMessageSeverity,
  RemoteMessageStatus,
  SourceMessagesPayload,
} from './types';

const KIND_SET: readonly RemoteMessageKind[] = ['announcement', 'system', 'cloud'];
const SEVERITY_SET: readonly RemoteMessageSeverity[] = ['normal', 'notice', 'important'];
const RECALL_POLICY_SET: readonly RecallPolicy[] = ['show', 'remove', 'keep'];

/**
 * 解析 `GET /v1/messages` 响应体。
 * 结构不合法（不是对象 / 没有 messages 数组）时返回 null，由调用方按来源失败处理；
 * 单条不合法只跳过该条，不让一条脏数据拖垮整个来源。
 */
export function parseMessagesResponse(raw: unknown): SourceMessagesPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  if (!Array.isArray(record.messages)) return null;

  const messages: RemoteMessage[] = [];
  for (const entry of record.messages) {
    const normalized = normalizeRemoteMessage(entry);
    if (normalized) messages.push(normalized);
  }

  const serverRevision = toFiniteNumber(record.serverRevision, 0);

  return { messages, serverRevision };
}

/** 把单条远端消息收敛为内部模型；id/title/publishedAt 缺失则丢弃 */
export function normalizeRemoteMessage(raw: unknown): RemoteMessage | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;

  const id = typeof record.id === 'string' ? record.id.trim() : '';
  const title = typeof record.title === 'string' ? record.title.trim() : '';
  if (!id || !title) return null;

  const publishedAt = toFiniteNumber(record.publishedAt, Number.NaN);
  if (!Number.isFinite(publishedAt)) return null;

  const kind = pickEnum(record.kind, KIND_SET, 'announcement');
  const severity = pickEnum(record.severity, SEVERITY_SET, 'normal');
  const status: RemoteMessageStatus = record.status === 'recalled' ? 'recalled' : 'active';
  const recallPolicy = pickEnum(record.recallPolicy, RECALL_POLICY_SET, undefined);
  const recallReason = typeof record.recallReason === 'string' && record.recallReason.trim()
    ? record.recallReason.trim()
    : undefined;
  const expiresAt = toFiniteNumber(record.expiresAt, Number.NaN);

  const message: RemoteMessage = {
    id,
    revision: toFiniteNumber(record.revision, 0),
    kind,
    severity,
    title,
    body: typeof record.body === 'string' ? record.body : '',
    publishedAt,
    status,
  };

  const links = normalizeLinks(record.links);
  if (links.length) message.links = links;
  if (Number.isFinite(expiresAt)) message.expiresAt = expiresAt;
  if (recallPolicy) message.recallPolicy = recallPolicy;
  if (recallReason) message.recallReason = recallReason;

  return message;
}

function normalizeLinks(raw: unknown): RemoteMessageLink[] {
  if (!Array.isArray(raw)) return [];
  const links: RemoteMessageLink[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    const url = typeof record.url === 'string' ? record.url.trim() : '';
    if (!isHttpUrl(url)) continue;
    const label = typeof record.label === 'string' && record.label.trim() ? record.label.trim() : url;
    links.push({ label, url });
  }
  return links;
}

/** 只接受 http/https 链接，javascript: / data: 之类一律丢弃 */
export function isHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function pickEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T;
function pickEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: undefined): T | undefined;
function pickEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T | undefined): T | undefined {
  if (typeof value === 'string' && (allowed as readonly string[]).includes(value)) {
    return value as T;
  }
  return fallback;
}

function toFiniteNumber(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}
