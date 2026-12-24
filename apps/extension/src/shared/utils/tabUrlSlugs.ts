/**
 * @file tabUrlSlugs.ts
 * @description 地址栏锚点 slug 与内部 tabId 的双向映射（纯函数，无副作用）
 * @module shared/utils
 *
 * 落位说明：表放在 shared 而不是 dashboard/tabs，是因为 features/ 里的内容脚本也要拼
 * 深链（`dashboard.html#tab-actors` 之类），而依赖方向只允许 features → shared；
 * 表放在 dashboard 下就只能在 features 里各写一份 slug，改一处漏一处。
 * 同目录的 siteListNavigation.ts 也读这张表，收藏中心的地址只有一处定义。
 *
 * 为什么要多这一层：tabId 同时是 DOM 容器 id、模块注册表键、生命周期事件的 detail，
 * 全仓近两百处引用（css 选择器、事件负载、测试夹具都按它写）；直接改名会把内部分辨率
 * 一起改掉。而地址栏要的是「分区前缀 + 一眼看懂」的名字——`#tab-sync` 落在
 * 「任务与备份 · 数据同步」上，谁看都以为它是整个同步分区。所以只在 URL 边界翻译：
 * 写 hash 走 toTabSlug，读 hash 走 fromTabSlug，内部一律继续用 tabId。
 *
 * 旧锚点（就是老的 tabId）必须继续可用：书签、别的页面上的链接、别人记的笔记都写着
 * `#tab-sync`。LEGACY_TAB_SLUG_ALIASES 把它们折到新锚点，地址栏随即就地改写，
 * 刷新与收藏都留在新地址（与设置页退役子路由同款做法）。
 */

/** 内部 tabId → 地址栏 slug（canonical，一一对应） */
export const TAB_ID_TO_SLUG = {
  'tab-home': 'tab-home',
  'tab-records': 'tab-info-records',
  'tab-actors': 'tab-info-actors',
  'tab-new-works': 'tab-info-new-works',
  'tab-lists': 'tab-info-lists',
  'tab-recycle-bin': 'tab-info-recycle',
  'tab-media': 'tab-media-library',
  'tab-sync': 'tab-tasks-sync',
  'tab-drive115-tasks': 'tab-tasks-115',
  'tab-image-search': 'tab-tasks-image-search',
  'tab-backup': 'tab-tasks-backup',
  'tab-insights': 'tab-reports-insights',
  'tab-logs': 'tab-reports-logs',
  'tab-settings': 'tab-settings',
} as const;

export type DashboardTabSlug = (typeof TAB_ID_TO_SLUG)[keyof typeof TAB_ID_TO_SLUG];

/** 地址栏 slug → 内部 tabId（由上一张表求逆，避免两张表各写一份、改一处漏一处） */
export const SLUG_TO_TAB_ID: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(TAB_ID_TO_SLUG).map(([tabId, slug]) => [slug, tabId]),
);

/**
 * 旧锚点 → 新锚点。旧锚点就是改造前的 tabId：`#tab-sync` 的深链一夜之间不能变成首页。
 * tab-home / tab-settings 名字没变，不登记。
 */
export const LEGACY_TAB_SLUG_ALIASES: Readonly<Record<string, DashboardTabSlug>> = {
  'tab-records': 'tab-info-records',
  'tab-actors': 'tab-info-actors',
  'tab-new-works': 'tab-info-new-works',
  'tab-lists': 'tab-info-lists',
  'tab-recycle-bin': 'tab-info-recycle',
  'tab-media': 'tab-media-library',
  'tab-sync': 'tab-tasks-sync',
  'tab-drive115-tasks': 'tab-tasks-115',
  'tab-backup': 'tab-tasks-backup',
  'tab-insights': 'tab-reports-insights',
  'tab-logs': 'tab-reports-logs',
};

/** tabId → 地址栏 slug；未登记的（旧「来源资料」等）原样返回，交给 navModel 的转发表处理 */
export function toTabSlug(tabId: string): string {
  return (TAB_ID_TO_SLUG as Readonly<Record<string, string>>)[tabId] ?? tabId;
}

/**
 * 地址栏 slug（新锚点或旧锚点）→ 内部 tabId。
 * 认不出的 slug 原样返回：解析层随后按「找不到这一页」回落首页，不在这里抛。
 */
export function fromTabSlug(slug: string): string {
  const canonicalSlug = LEGACY_TAB_SLUG_ALIASES[slug] ?? slug;
  return SLUG_TO_TAB_ID[canonicalSlug] ?? canonicalSlug;
}

/**
 * 把一段 hash 的第一节换成 canonical 锚点，其余子路径原样保留。
 *
 * 只改第一节：`#tab-sync/115` → `#tab-tasks-sync/115`；
 * 无 hash 返回空串；认不出的第一节原样保留（宁可不改，也不把地址改成别处）。
 */
export function canonicalTabHash(hash: string | null | undefined): string {
  const raw = (hash ?? '').trim();
  if (!raw || raw === '#') return '';
    const body = raw.startsWith('#') ? raw.slice(1) : raw;
    if (!body) return '';
    const queryIndex = body.indexOf('?');
    const pathPart = queryIndex >= 0 ? body.slice(0, queryIndex) : body;
    const queryPart = queryIndex >= 0 ? body.slice(queryIndex) : '';
    const [head, ...rest] = pathPart.split('/');
    const slug = toTabSlug(fromTabSlug(head));
    if (slug === head) return `#${body}`;
    const rebuilt = rest.length ? [slug, ...rest].join('/') : slug;
    return `#${rebuilt}${queryPart}`;
}
