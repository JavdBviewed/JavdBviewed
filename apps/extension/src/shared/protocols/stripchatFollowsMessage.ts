/**
 * @file stripchatFollowsMessage.ts
 * @description StripChat 关注页采集的消息契约：扩展页与后台共用，不含采集实现
 * @module shared/protocols
 *
 * 只有扩展自身页面能发起（同结构探针的边界）；参数是纯 JSON 的采集节奏，
 * 后台把自包含采集函数注入当前活动标签页执行，结果原样回给发起页。
 * 采集由用户动作触发：没有定时器会走这个契约，它也不授权任何原站写入。
 */

/** 消息类型：扩展自身页面 → 后台，请求对当前活动标签页跑一次关注页采集。 */
export const STRIPCHAT_FOLLOWS_MESSAGE_TYPE = 'SITE:STRIPCHAT_FOLLOWS';

export interface StripchatFollowsRequest {
  type: typeof STRIPCHAT_FOLLOWS_MESSAGE_TYPE;
  /** 采集节奏参数（与注入函数同一套，纯数字/字符串枚举） */
  maxRounds?: number;
  settleMs?: number;
  stableRounds?: number;
  scroll?: 'page' | 'none';
}

export type StripchatFollowsFailure =
  | 'not-extension-page'
  | 'no-active-tab'
  | 'not-stripchat-tab'
  | 'not-injectable'
  | 'collect-failed';

export type StripchatFollowsResponse =
  | { ok: true; collection: import('../../features/siteSupport/adapters/stripchatFollows').StripchatFollowCollection; host: string }
  | { ok: false; reason: StripchatFollowsFailure };

/** 请求形态校验：只有这一个类型，节奏参数是可选正数/可选枚举；root 不允许从消息传入。 */
export function isStripchatFollowsRequest(message: unknown): message is StripchatFollowsRequest {
  if (!message || typeof message !== 'object' || Array.isArray(message)) return false;
  const record = message as Record<string, unknown>;
  if (record.type !== STRIPCHAT_FOLLOWS_MESSAGE_TYPE) return false;
  for (const key of ['maxRounds', 'settleMs', 'stableRounds'] as const) {
    const value = record[key];
    if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value) || value < 0)) return false;
  }
  if (record.scroll !== undefined && record.scroll !== 'page' && record.scroll !== 'none') return false;
  if ('root' in record) return false;
  return true;
}
