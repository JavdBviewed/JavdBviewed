/**
 * @file syncRowExecutors.ts
 * @description 单站视图「这个站点能同步什么」每一行的现成执行者：唯一一张表，画不画按钮与点了派发什么都读它
 * @module apps/dashboard/pages/dataSync
 *
 * 立约原因（12-08）：这一页每一行都画一枚「同步」，但 `dashboard/tabs/sync.ts` 原来的
 * `syncContent` 只把行名拼进提示文案，动作一律走站点级——点「演员库」实际跑的是
 * 「已观看 + 想看」，一个字都不碰演员库。界面说做 A、机器做 B，就是名字骗人。
 *
 * 口径（用户 12-08 定的判定依据）：**先用现成执行者逐行核对，对不上就不许留按钮。**
 * 这张表同时是「这一行有没有按钮」与「这个按钮派发什么」的同一出处，
 * 所以两边不可能各说一套；对应关系由 `tests/regression/syncRowButtonHonesty.test.ts` 钉住。
 *
 * 逐行核对（12-08，按仓里真在跑的流程对，不按行名想当然）：
 *  - **演员库 / JavDB**：`dashboard/dataSync/syncers/actorSync.ts` 走
 *    `features/actors/actorSync.ts`，抓 JavDB 收藏演员页、把记录写成 `source:'javdb'`
 *    （`features/actors/actorSync.ts:288-292`），写的正是行尾那个计数读的同一张表
 *    （`platform/storage/indexedDbActorsStats.ts` 按 `source` 分组）
 *    → 有真实执行者，派发既有的 `'actors'` 同步类型。
 *    这条流程在 12-01 改版（`a70588390` 删掉旧选项格）之后界面上再没有派发点，本表把它接回来。
 *  - **演员库 / StripChat**：这一站的演员来自 `runStripchatFollowRound`，
 *    而那一条就是卡上「立即同步」本身在做的事 → 行里不再重复一枚按钮。
 *  - **番号库**：行尾计数读按站点的影片状态表（`SITE_MOVIE:COUNT_BY_SITE`），
 *    填它的是站点级那一次拉取（已观看 + 想看，`syncers/allSync.ts:86`/`:132`）——
 *    与卡上「立即同步」同一件事 → 行里不重复画按钮。
 *  - **新作品队列**：行里本来就写着「全站共用，不分站点」，现成入口是新作品页的
 *    「立即检查」与后台订阅闹钟（`features/newWorks/scheduler.ts`、`dashboard/tabs/newWorks.ts`），
 *    数据同步页没有「只查这一站新作品」的流程 → 不画按钮。
 *  - **增强信息**：导演、系列、发行日期是开影片页时按番号现取的，没有整站拉取这一说 → 不画按钮。
 */

/** 一行的现成执行者：一条仓里真在跑的流程，加上它实际管哪一站。 */
export interface SyncRowExecutor {
  /** 执行者的稳定标识（只给用例与日志看，不进界面文案） */
  id: string;
  /** 这条流程实际写的是哪一站；只有这一站的视图里这一行才画按钮 */
  siteId: string;
  /** 派发时沿用的既有同步类型（`dashboard/config/syncConfig.ts` 的 SyncType，一个都不新增） */
  syncType: 'actors';
}

/**
 * 行名 → 现成执行者。没有这一项 = 这一行没有「按这一站单独做一次」的现成流程，界面不画按钮。
 *
 * 键必须与 `siteSyncModel.buildSiteContentRows` 画的行名逐字一致（同源锁在回归用例里）。
 */
export const SYNC_ROW_EXECUTORS: Readonly<Record<string, SyncRowExecutor | null>> = {
  演员库: { id: 'javdbActorSync', siteId: 'javdb', syncType: 'actors' },
  番号库: null,
  新作品队列: null,
  增强信息: null,
};

/**
 * 不画按钮的行补的那句人话：说清这一项到底在哪儿做，不留一个点不动的按钮冒充能力。
 * 键 = 行名；`跟随站点级` 那两句与 `siteId` 无关，因为它们的含义就是「上面那一次已经带上」。
 */
export const SYNC_ROW_NO_BUTTON_NOTE: Readonly<Record<string, string>> = {
  演员库: '跟着上面那一次一起处理',
  番号库: '跟着上面那一次一起处理',
  新作品队列: '去新作品页点「立即检查」，或等后台自动检查',
  增强信息: '开影片页时按番号现取，没有整站拉取',
};

/** 这一站这一行的现成执行者；站点不符或没有登记就是 null（不画按钮）。 */
export function resolveSyncRowExecutor(
  siteId: string,
  rowName: string,
): SyncRowExecutor | null {
  const executor = SYNC_ROW_EXECUTORS[rowName];
  if (!executor) return null;
  return executor.siteId === siteId ? executor : null;
}

/** 这一站这一行该不该画按钮——`siteSyncModel` 与 `tabs/sync.ts` 都问这一个问题。 */
export function canSyncRow(siteId: string, rowName: string): boolean {
  return resolveSyncRowExecutor(siteId, rowName) !== null;
}

/** 不画按钮时写在行尾的那句话；行名没登记说明时回一句不带承诺的话，不留空。 */
export function syncRowNote(rowName: string): string {
  return SYNC_ROW_NO_BUTTON_NOTE[rowName] || '这一项没有单独的一次可做';
}
