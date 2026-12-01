/**
 * @file siteSyncModel.ts
 * @description 数据同步页的视图模型：站点总览的卡片与单站视图，全部由现成来源拼装
 * @module apps/dashboard/pages/dataSync
 *
 * 这一层只吃"已经存在的数字与登记"，不读存储、不发请求、不排任务：
 * - 站点清单来自站点登记表（`features/siteSupport/domain/dataKinds` 的那张表）
 * - 登录态通道来自会话同步的站点名单与取用清单（`features/cloudSync/siteSessionVault`
 *   与 `shared/protocols/siteSessionCookies`）
 * - 条数来自演员库与番号库的现有统计
 *
 * 界面上任何"没有来源"的格子一律留空并写明原因，不用编出来的数字填空位。
 */

/** 站点在数据同步这件事上的三种来历，全部由登记表判定，不看站点名硬分支。 */
export type SiteSyncChannel =
  /** 有可上传的站点会话：云端拿这份登录态可以直接拉数据 */
  | 'cloud-session'
  /** 登记了会话清单但标注不上传（或压根没有会话通道）：数据只从本机页面来 */
  | 'no-session-upload'
  /** 站点登记表里没有这一站：只在数据里见过它的名字 */
  | 'unregistered';

/** 单张站点卡片的渲染结果。 */
export interface SiteSyncCardModel {
  siteId: string;
  /** 给用户看的站点名 */
  name: string;
  channel: SiteSyncChannel;
  /** 状态胶囊文案 */
  stateText: string;
  /** 胶囊的强调色档位（只影响样式类名，不影响内容） */
  stateTone: 'ready' | 'local' | 'unknown';
  /** 会话来源那一行 */
  sessionText: string;
  /** 可同步内容的小标签 */
  kindChips: string[];
  /** 卡片底部那句说明 */
  noteText: string;
  /** 上次同步时间；没有来源时为 null，界面就不渲染这一行 */
  lastSyncText: string | null;
}

/** 单站视图里"这个站点能同步什么"的一行。 */
export interface SiteContentRowModel {
  /** 行名（演员库 / 番号库 / 新作品队列 / 增强信息） */
  name: string;
  /** 这一行装什么 */
  description: string;
  /** 条数文案；没有可查的数就为 null */
  countText: string | null;
  /** 状态文案；没有依据就为 null */
  stateText: string | null;
  /** 这一行能不能点（点了有真实动作可做） */
  actionable: boolean;
}

/** 顶部「今天」汇总条的一格。 */
export interface TodayMetricModel {
  label: string;
  /** 数值文案；没有来源时为 null，界面显示占位并写明原因 */
  valueText: string | null;
  /** 数值下面那行小字 */
  noteText: string;
  /** 是否属于"确实没有记录来源"的空格（用于样式与用例断言） */
  missingSource: boolean;
}

/** 拼装卡片需要的现成来源，全部由上层读取后注入。 */
export interface SiteSyncEntryInput {
  siteId: string;
  /** 站点登记表里这一站的数据种类；未登记的站点传空数组 */
  dataKinds: readonly string[];
  /** 站点登记表里有没有这一站 */
  registered: boolean;
  /** 会话同步的站点名单里有这一站，且取用清单可直接用 */
  hasUploadableSession: boolean;
  /** 演员库里这一站的记录数；查不到传 null */
  actorCount: number | null;
  /** 番号库里这一站的记录数；查不到传 null */
  movieCount: number | null;
  /**
   * 这一站最近一次同步的时刻（Unix 毫秒）。
   * 仓里目前没有任何地方按站点记过同步时刻，取数层因此一律留空；
   * 有了真实来源再填这一格，界面不会自己编一个时间出来。
   */
  lastSyncAt?: number | null;
  /** 线路管理表里的展示名（JavDB / JavBus / MissAV）；没有就留空 */
  lineLabel?: string;
  /** 演员来源表里的展示名（如 StripChat）；没有就留空 */
  actorSourceLabel?: string;
}

/** 视图模型的输入。 */
export interface SiteSyncModelInput {
  sites: readonly SiteSyncEntryInput[];
  /** 云端自动同步设置（features/cloudSync/autoSyncSettings 的读取结果） */
  autoSync: { enabled: boolean; intervalMinutes: number };
  /** 新作品队列的总条数（全站共用一个队列，不分站点）；查不到传 null */
  newWorkTotal: number | null;
  /** 当前时刻（Unix 毫秒），由调用方给，便于用例固定 */
  now: number;
}

/** 站点登记表里数据种类的中文名。没登记过的种类原样显示。 */
const DATA_KIND_LABELS: Readonly<Record<string, string>> = {
  video: '影片资料',
  newWork: '新作品',
  enhancedData: '增强信息',
};

/** 各行的说明文案（大白话，与设计稿口径一致）。 */
const CONTENT_DESCRIPTIONS: Readonly<Record<string, string>> = {
  actor: '姓名、别名、头像、作品列表',
  video: '标题、封面、演员、标签、评分',
  newWork: '关注演员的新作条目（含未读）',
  enhancedData: '按番号补全导演、系列、发行日期',
};

/** 站点标识给用户看的名字：先查线路表，再查演员来源表，都没有就原样显示站点名。 */
export function siteDisplayName(
  siteId: string,
  labels: { lineLabel?: string; actorSourceLabel?: string } = {},
): string {
  const candidate = labels.lineLabel || labels.actorSourceLabel || '';
  return candidate.trim() || siteId;
}

/** 判定这一站的来历：只看登记表给的布尔事实，不比较站点名。 */
export function resolveSiteChannel(
  entry: Pick<SiteSyncEntryInput, 'registered' | 'hasUploadableSession'>,
): SiteSyncChannel {
  if (!entry.registered) return 'unregistered';
  return entry.hasUploadableSession ? 'cloud-session' : 'no-session-upload';
}

/** 把毫秒差说成"2 分钟前"这类人话；没有时刻就返回 null。 */
export function formatRelativeTime(timestamp: number | null | undefined, now: number): string | null {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp) || timestamp <= 0) return null;
  const diffMs = Math.max(0, now - timestamp);
  const minute = 60 * 1000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (diffMs < minute) return '刚刚';
  if (diffMs < hour) return `${Math.floor(diffMs / minute)} 分钟前`;
  if (diffMs < day) return `${Math.floor(diffMs / hour)} 小时前`;
  return `${Math.floor(diffMs / day)} 天前`;
}

/** 千分位的条数文案，例如 1020 → "1,020 条"。 */
export function formatCountText(count: number | null | undefined): string | null {
  if (typeof count !== 'number' || !Number.isFinite(count)) return null;
  return `${count.toLocaleString('en-US')} 条`;
}

/** 一张站点卡片。 */
export function buildSiteCard(
  entry: SiteSyncEntryInput,
  options: { lineLabel?: string; actorSourceLabel?: string; lastSyncAt?: number | null; now: number },
): SiteSyncCardModel {
  const channel = resolveSiteChannel(entry);
  const chips = entry.dataKinds
    .map(kind => DATA_KIND_LABELS[kind] || kind);
  // 演员库这一项看的是库里有没有这一站的记录，不是看站点名
  if (typeof entry.actorCount === 'number' && entry.actorCount > 0 && !chips.includes('演员库')) {
    chips.unshift('演员库');
  }

  const channelCopy = {
    'cloud-session': { state: '登录态可上云', tone: 'ready' as const, session: '会话来自扩展上传', note: '云端可直接拉取' },
    'no-session-upload': { state: '登录态不上传', tone: 'local' as const, session: '不需要上传登录态', note: '数据在你已打开的页面里读取' },
    unregistered: { state: '站点未登记', tone: 'unknown' as const, session: '只在数据里见过这一站', note: '没有登记的同步通道，只在你本机' },
  }[channel];

  return {
    siteId: entry.siteId,
    name: siteDisplayName(entry.siteId, { lineLabel: options.lineLabel, actorSourceLabel: options.actorSourceLabel }),
    channel,
    stateText: channelCopy.state,
    stateTone: channelCopy.tone,
    sessionText: channelCopy.session,
    kindChips: chips,
    noteText: channelCopy.note,
    lastSyncText: formatRelativeTime(options.lastSyncAt ?? null, options.now),
  };
}

/** 总览页：站点卡片列表。 */
export function buildSiteCards(input: SiteSyncModelInput): SiteSyncCardModel[] {
  return input.sites.map(entry => buildSiteCard(entry, {
    now: input.now,
    lineLabel: entry.lineLabel,
    actorSourceLabel: entry.actorSourceLabel,
    lastSyncAt: entry.lastSyncAt ?? null,
  }));
}

/** 「今天」汇总条。三个没有记录来源的格子如实留空。 */
export function buildTodayMetrics(input: SiteSyncModelInput): TodayMetricModel[] {
  const autoPlan: TodayMetricModel = input.autoSync.enabled
    ? {
      label: '自动计划',
      valueText: `每 ${input.autoSync.intervalMinutes} 分钟一次`,
      noteText: '云端自动同步的开关与间隔在设置页',
      missingSource: false,
    }
    : { label: '自动计划', valueText: '无', noteText: '同步都由你点击触发', missingSource: false };

  return [
    { label: '同步批次', valueText: null, noteText: '还没有按批次记录同步，这里不填估计数', missingSource: true },
    { label: '失败条目', valueText: null, noteText: '失败只写进运行日志，没有按天汇总', missingSource: true },
    { label: '等待你处理', valueText: null, noteText: '没有一份提前记下来的待办清单，只有重新登录时才知道要处理', missingSource: true },
    autoPlan,
  ];
}

/** 单站视图：这个站点能同步什么。 */
export function buildSiteContentRows(entry: SiteSyncEntryInput, input: SiteSyncModelInput): SiteContentRowModel[] {
  const rows: SiteContentRowModel[] = [];

  rows.push({
    name: '演员库',
    description: CONTENT_DESCRIPTIONS.actor || '',
    countText: formatCountText(entry.actorCount),
    stateText: null,
    actionable: true,
  });

  if (entry.dataKinds.includes('video')) {
    rows.push({
      name: '番号库',
      description: CONTENT_DESCRIPTIONS.video || '',
      countText: formatCountText(entry.movieCount),
      stateText: null,
      actionable: true,
    });
  }

  if (entry.dataKinds.includes('newWork')) {
    rows.push({
      name: '新作品队列',
      description: CONTENT_DESCRIPTIONS.newWork || '',
      // 队列是全站共用的，没有按站点拆开，所以这里不冒充"这一站的条数"
      countText: input.newWorkTotal === null ? null : '全站共用，不分站点',
      stateText: null,
      actionable: true,
    });
  }

  if (entry.dataKinds.includes('enhancedData')) {
    rows.push({
      name: '增强信息',
      description: CONTENT_DESCRIPTIONS.enhancedData || '',
      countText: '按需',
      stateText: null,
      actionable: true,
    });
  }

  return rows;
}

/** 单站视图的状态行：只说得上来的那几句，缺的部分不写。 */
export function buildSiteStatusLine(card: SiteSyncCardModel): string {
  const parts = [card.stateText, card.sessionText];
  if (card.lastSyncText) parts.splice(1, 0, `上次同步 ${card.lastSyncText}`);
  return parts.join(' · ');
}
