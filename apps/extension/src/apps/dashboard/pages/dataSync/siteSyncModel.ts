/**
 * @file siteSyncModel.ts
 * @description 数据同步页的视图模型：站点总览的卡片与单站视图，全部由现成来源拼装
 * @module apps/dashboard/pages/dataSync
 *
 * 这一层只吃"已经存在的数字与登记"，不读存储、不发请求、不排任务：
 * - 站点清单来自站点登记表（`features/siteSupport/domain/dataKinds` 的那张表）
 * - 登录态通道与会话规格来自 `features/cloudSync/siteSessionVault` 与
 *   `shared/protocols/siteSessionCookies`
 * - 条数来自演员库与番号库的现有统计
 * - 同步时刻来自同步结束回调记下的那一个键（`platform/storage/siteLastSync`）
 *
 * 界面上任何"没有来源"的话一律不说：不断言登录态有效与否，不摆没记过的数字。
 */

/** 站点在数据同步这件事上的三种来历，全部由登记表判定，不看站点名硬分支。 */
export type SiteSyncChannel =
  /** 有可上传的站点会话：云端拿这份登录态可以直接拉数据 */
  | 'cloud-session'
  /** 登记了会话清单但标注不上传（或压根没有会话通道）：数据只从本机页面来 */
  | 'no-session-upload'
  /** 登记了"这一站的登录态要上云"，但要取哪几项还没核实：核实之前一项都不传 */
  | 'session-unverified'
  /** 站点登记表里没有这一站：只在数据里见过它的名字 */
  | 'unregistered';

/** 本机登录态的只读探针结果（只有布尔与时刻，没有任何 cookie 名或值）。 */
export interface LocalSessionPresence {
  /** 这一站有没有可检查的会话规格；没有就不去断言有没有登录态 */
  checkable: boolean;
  present: boolean;
  /** 本机那份登录态的过期时刻（Unix 毫秒）；浏览器会话键没有过期时间，为 null */
  expiresAt: number | null;
}

/** 单张站点卡片的渲染结果。 */
export interface SiteSyncCardModel {
  siteId: string;
  /** 给用户看的站点名 */
  name: string;
  channel: SiteSyncChannel;
  /** 状态胶囊文案：只说事实，不断言有效性 */
  stateText: string;
  /** 胶囊的强调色档位（只影响样式类名，不影响内容） */
  stateTone: 'ready' | 'local' | 'unknown';
  /** 会话来源那一行 */
  sessionText: string;
  /** 可同步内容的小标签 */
  kindChips: string[];
  /** 小标签为空时那句说明：分得清"这一站本来就没有影片类内容"与"这一站没登记" */
  kindChipsNote: string;
  /** 卡片底部那句说明 */
  noteText: string;
  /** 这一站最近一次同步完成的时间文案；没记过就是"从未同步" */
  lastSyncText: string;
}

/** 单站视图里"这个站点能同步什么"的一行。 */
export interface SiteContentRowModel {
  /** 行名（演员库 / 番号库 / 新作品队列 / 增强信息） */
  name: string;
  /** 这一行装什么 */
  description: string;
  /** 条数文案；没有可查的数就为 null */
  countText: string | null;
  /** 这一行能不能点（点了有真实动作可做） */
  actionable: boolean;
}

/** 顶部「今天」汇总条的一格。 */
export interface TodayMetricModel {
  label: string;
  valueText: string;
  /** 数值下面那行小字 */
  noteText: string;
}

/** 单站视图底部那一小块「最近一次同步」。 */
export interface LastSyncSummaryModel {
  /** 这一站最近一次同步完成的说明 */
  siteText: string;
  /** 云端同步最近一次的说明 */
  cloudText: string;
  /** 失败原因（有就带，没有就不写） */
  reasonText: string | null;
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
  /** 这一站的登录态要不要传云端（登记表写死，不由清单状态倒推） */
  sessionUploadNeeded: boolean;
  /** 演员库里这一站的记录数；查不到传 null */
  actorCount: number | null;
  /** 番号库里这一站的记录数；查不到传 null */
  movieCount: number | null;
  /** 这一站最近一次同步完成的时刻（Unix 毫秒）；没记过传 null */
  lastSyncAt?: number | null;
  /** 本机登录态探针；查不到传 null */
  sessionPresence?: LocalSessionPresence | null;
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
  /** 云端同步最近一次失败留痕（features/cloudSync/autoSyncFailureStore 的读取结果） */
  lastFailure: { at: number; code: string; message: string } | null;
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

/**
 * 判定这一站的来历：只看登记表给的布尔事实，不比较站点名。
 *
 * 「要不要上云」与「清单核实了没有」是两件事，必须分开判：12-03 实测到只按后者倒推时，
 * 同一张卡片上胶囊说"登录态不上传"、按钮说"先补齐登记"，两句互相打脸。
 */
export function resolveSiteChannel(
  entry: Pick<SiteSyncEntryInput, 'registered' | 'hasUploadableSession'> & { sessionUploadNeeded?: boolean },
): SiteSyncChannel {
  if (!entry.registered) return 'unregistered';
  // 没给这一条时按"要上云"处理：宁可多说一句"还没核实"，也不能把待核实糊成"这一站不需要"。
  if (entry.sessionUploadNeeded === false) return 'no-session-upload';
  if (!entry.hasUploadableSession) return 'session-unverified';
  return 'cloud-session';
}

/**
 * 小标签空了要说哪一句。
 *
 * 空集有两种完全不同的来历，混成一句会让人白跑：
 * - 站点登记了、但按设计没有影片类内容（StripChat 只有主播账号）→ 说"只同步主播记录"，
 *   并且本机一条都还没有时直说没有记录；
 * - 站点压根没登记 → 说"没有登记可同步内容"。
 */
export function buildKindChipsNote(
  entry: Pick<SiteSyncEntryInput, 'registered' | 'dataKinds'>,
  actorCount: number | null,
): string {
  if (!entry.registered) return '没有登记可同步内容';
  if (entry.dataKinds.length > 0) return '';
  return typeof actorCount === 'number' && actorCount > 0 ? '只同步主播记录' : '本机还没有这一站的记录';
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

/** 把时刻说成"12-01 11:38"；没有时刻就返回 null。 */
export function formatClockTime(timestamp: number | null | undefined, now: number): string | null {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp) || timestamp <= 0) return null;
  const date = new Date(timestamp);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mi = String(date.getMinutes()).padStart(2, '0');
  return sameYear ? `${mm}-${dd} ${hh}:${mi}` : `${date.getFullYear()}-${mm}-${dd} ${hh}:${mi}`;
}

/** 千分位的条数文案，例如 1020 → "1,020 条"。 */
export function formatCountText(count: number | null | undefined): string | null {
  if (typeof count !== 'number' || !Number.isFinite(count)) return null;
  return `${count.toLocaleString('en-US')} 条`;
}

/**
 * 状态胶囊：只说本机查得到的事实。
 * 这一页不下"有效 / 无效"这类结论——那要真去站点试一次才知道；
 * 有效性判断在云端管理台那一页做。这里只报"存着没有"与"什么时候过期"。
 */
export function buildSessionStateText(
  entry: SiteSyncEntryInput,
  now: number,
): { text: string; tone: SiteSyncCardModel['stateTone'] } {
  const channel = resolveSiteChannel(entry);
  if (channel === 'unregistered') return { text: '站点未登记', tone: 'unknown' };
  if (channel === 'no-session-upload') return { text: '登录态不上传', tone: 'local' };
  if (channel === 'session-unverified') return { text: '登录态待核实', tone: 'unknown' };
  const presence = entry.sessionPresence;
  if (!presence || !presence.checkable) return { text: '登录态可上云', tone: 'ready' };
  if (!presence.present) return { text: '本地没有该站登录态', tone: 'unknown' };
  const until = formatClockTime(presence.expiresAt, now);
  return {
    text: until ? `本地存有该站登录态 · 到 ${until} 过期` : '本地存有该站登录态 · 浏览器会话期间有效',
    tone: 'ready',
  };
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

  const sessionCopy = {
    'cloud-session': '会话来自扩展上传',
    'no-session-upload': '不需要上传登录态',
    'session-unverified': '登录态要上云，但要取哪几项还没核实',
    unregistered: '只在数据里见过这一站',
  }[channel];
  const noteCopy = {
    'cloud-session': '云端可直接拉取',
    'no-session-upload': '数据在你已打开的页面里读取',
    'session-unverified': '核实之前一项都不传',
    unregistered: '没有登记的同步通道，只在你本机',
  }[channel];
  const state = buildSessionStateText(entry, options.now);
  const lastSync = formatRelativeTime(options.lastSyncAt ?? null, options.now);

  return {
    siteId: entry.siteId,
    name: siteDisplayName(entry.siteId, { lineLabel: options.lineLabel, actorSourceLabel: options.actorSourceLabel }),
    channel,
    stateText: state.text,
    stateTone: state.tone,
    sessionText: sessionCopy,
    kindChips: chips,
    kindChipsNote: buildKindChipsNote(entry, entry.actorCount),
    noteText: noteCopy,
    // 没记过就说"从未同步"，不拿别的数字顶
    lastSyncText: lastSync ? `上次同步 ${lastSync}` : '从未同步',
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

/**
 * 「今天」汇总条：只留有真实来源的三格。
 * 原来的同步批次、失败条目、等待你处理三格没有记录来源，已经删掉，不拿估算撑位。
 */
export function buildTodayMetrics(input: SiteSyncModelInput): TodayMetricModel[] {
  const autoPlan: TodayMetricModel = input.autoSync.enabled
    ? {
      label: '云端自动同步',
      valueText: `每 ${input.autoSync.intervalMinutes} 分钟`,
      noteText: '默认开启，可在设置里关掉；本页按钮是立刻执行一次',
    }
    : {
      label: '云端自动同步',
      valueText: '已关掉',
      noteText: '本页按钮是立刻执行一次',
    };

  const failure = input.lastFailure;
  const lastResult: TodayMetricModel = failure
    ? {
      label: '最近一次同步结果',
      valueText: '没成功',
      noteText: `${formatClockTime(failure.at, input.now) ?? '时间未记'} · ${failure.message}`,
    }
    : {
      label: '最近一次同步结果',
      valueText: '没有失败记录',
      noteText: '这一条只在同步失败时留下，成功或还没跑过都是这样',
    };

  const storedSites = input.sites.filter(entry => entry.sessionPresence?.checkable && entry.sessionPresence.present).length;
  const sessionCount: TodayMetricModel = {
    label: '本地存有登录态的站点',
    valueText: `${storedSites} 站`,
    noteText: '只数本机浏览器里存着登录态、且登记了会话通道的站点',
  };

  return [autoPlan, lastResult, sessionCount];
}

/** 单站视图：这个站点能同步什么。 */
export function buildSiteContentRows(entry: SiteSyncEntryInput, input: SiteSyncModelInput): SiteContentRowModel[] {
  const rows: SiteContentRowModel[] = [];

  rows.push({
    name: '演员库',
    description: CONTENT_DESCRIPTIONS.actor || '',
    countText: formatCountText(entry.actorCount),
    actionable: true,
  });

  if (entry.dataKinds.includes('video')) {
    rows.push({
      name: '番号库',
      description: CONTENT_DESCRIPTIONS.video || '',
      countText: formatCountText(entry.movieCount),
      actionable: true,
    });
  }

  if (entry.dataKinds.includes('newWork')) {
    rows.push({
      name: '新作品队列',
      description: CONTENT_DESCRIPTIONS.newWork || '',
      // 队列是全站共用的（记录里没有站点这一项），所以这里不摆"这一站的条数"，
      // 也不摆全站合计冒充分站数字
      countText: '全站共用，不分站点',
      actionable: true,
    });
  }

  if (entry.dataKinds.includes('enhancedData')) {
    rows.push({
      name: '增强信息',
      description: CONTENT_DESCRIPTIONS.enhancedData || '',
      countText: '按需',
      actionable: true,
    });
  }

  return rows;
}

/** 单站视图底部那一小块：这一站的同步时刻 + 云端最近一次结果。 */
export function buildLastSyncSummary(entry: SiteSyncEntryInput, input: SiteSyncModelInput): LastSyncSummaryModel {
  const siteSync = formatRelativeTime(entry.lastSyncAt ?? null, input.now);
  const failure = input.lastFailure;
  return {
    siteText: siteSync ? `这一站最近一次同步完成于 ${siteSync}` : '这一站从未同步',
    cloudText: failure
      ? `云端同步最近一次没成功：${formatClockTime(failure.at, input.now) ?? '时间未记'}`
      : '云端同步没有失败记录',
    reasonText: failure ? failure.message : null,
  };
}

/** 单站视图的状态行：只说得上来的那几句。 */
export function buildSiteStatusLine(card: SiteSyncCardModel): string {
  return [card.stateText, card.sessionText, card.lastSyncText].join(' · ');
}
