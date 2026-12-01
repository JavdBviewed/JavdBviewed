/**
 * @file stripchatFollowsMessage.ts
 * @description StripChat 关注页采集的消息契约：扩展页与后台共用，不含采集实现
 * @module shared/protocols
 *
 * 只有扩展自身页面能发起（同结构探针的边界）；参数是纯 JSON 的采集节奏，
 * 后台自己找到（或自己开）StripChat 关注页标签，把自包含采集函数注入进去执行，结果原样回给发起页。
 * 用户不需要先把关注页切到前台：标签在哪、是谁开的、跑完关没关，都写进返回的 tab 诊断里。
 * 采集由用户动作触发：没有定时器会走这个契约，也没有"开页自动采集"，它不授权任何原站写入。
 */

/** 消息类型：扩展自身页面 → 后台，请求对 StripChat 关注页跑一次采集。 */
export const STRIPCHAT_FOLLOWS_MESSAGE_TYPE = 'SITE:STRIPCHAT_FOLLOWS';

/** 第三级回退的做法：foreground = 换前台标签再试一次；hint = 不再重试，只回一句人话提示。 */
export type StripchatFollowsFallback = 'foreground' | 'hint';

export interface StripchatFollowsRequest {
  type: typeof STRIPCHAT_FOLLOWS_MESSAGE_TYPE;
  /** 采集节奏参数（与注入函数同一套，纯数字/字符串枚举） */
  maxRounds?: number;
  settleMs?: number;
  stableRounds?: number;
  scroll?: 'page' | 'none';
  /** 后台标签里没加载完整时的做法，省略按 foreground 处理 */
  tabFallback?: StripchatFollowsFallback;
}

export type StripchatFollowsFailure =
  | 'not-extension-page'
  | 'no-tab-available'
  | 'page-not-ready'
  | 'follows-container-missing'
  | 'follows-not-loaded'
  | 'not-injectable'
  | 'collect-failed';

/**
 * 这一次采集用的是哪个标签页、它是怎么来的。
 * 用户不用配合浏览器标签的状态：用了哪一级、标签是谁开的、跑完关没关、
 * 滚了几轮、拿到多少条、页面自报多少条，都在这里摆出来。
 */
export interface StripchatFollowsTabTrace {
  /** 一级 existing-tab = 用你本来开着的关注页标签；二级 opened-background = 扩展自己开的后台标签；三级 opened-foreground = 扩展自己开的前台标签；none = 一个标签都没能用上 */
  level: 'existing-tab' | 'opened-background' | 'opened-foreground' | 'none';
  /** 标签是谁开的：user = 本来就有；extension = 扩展自己开的（跑完一定关掉） */
  openedBy: 'user' | 'extension';
  /** 采集用的标签页编号；一个标签都没能用上时是 null */
  tabId: number | null;
  /** 扩展自开的标签跑完关掉了没有（你本来开着的标签从不关） */
  tabClosed: boolean;
  /** 页面里是否已经出现关注列表容器（区分"页面没出来"与"页面出来了但没列表容器"） */
  pageReached: boolean;
  /** 上面的探针有没有找到列表容器 */
  containerFound: boolean;
  /** 找到的是哪一处锚点（FavoritesList / list-items-container / ModelListPrimitives__itemRoot；没找到是空串） */
  anchor: string;
  /** 就绪探针一共探了几次 */
  probes: number;
  /** 等容器出现实际花了多少毫秒（没等就是 0） */
  readyWaitMs: number;
  /** 采集那一轮页面的可见性：`visible` / `hidden`（后台标签是否被压住，看这个而不是猜） */
  visibility: string;
  /** 实际滚了几轮 */
  rounds: number;
  /** 这一轮是否确认滚完（假 = 残缺列表，绝不能当全量写库） */
  finished: boolean;
  /** 这次是怎么判定完成的：bottom-stable / announced-total / hit-limit / none */
  finishedBy: import('../../features/siteSupport/adapters/stripchatFollows').StripchatFollowsFinishedBy;
  /** 拿到多少条能用的条目 */
  itemCount: number;
  /** 页面里实际渲染出多少个条目 */
  renderedCount: number;
  /** 页面自报多少条（拿不到就是 null） */
  announcedTotal: number | null;
  /** 页面说还有没加载完 */
  morePending: boolean;
  /** 轮次用完还没追平 */
  truncated: boolean;
  /** 每一级都记一笔：按走过的顺序，一条一步的白话 */
  steps: string[];
}

export type StripchatFollowsResponse =
  | { ok: true; collection: import('../../features/siteSupport/adapters/stripchatFollows').StripchatFollowCollection; host: string; tab: StripchatFollowsTabTrace }
  | { ok: false; reason: StripchatFollowsFailure; message?: string; tab?: StripchatFollowsTabTrace };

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
  if (record.tabFallback !== undefined && record.tabFallback !== 'foreground' && record.tabFallback !== 'hint') return false;
  if ('root' in record) return false;
  return true;
}
