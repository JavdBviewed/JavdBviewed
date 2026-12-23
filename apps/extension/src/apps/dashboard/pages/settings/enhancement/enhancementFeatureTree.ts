/**
 * @file enhancementFeatureTree.ts
 * @description V4 增强设置页功能树注册表：卡 ↔ slug ↔ 主开关键 ↔ 分组；
 *              #enh-<slug> / #orchestrator 锚点编解码；优先级中文胶囊（接真 listCardPriority）。
 *              注册表是左树渲染与深链锚点的单一事实源（Batch A / P2）。
 * @module apps/dashboard/pages/settings/enhancement
 */
import { getListCardPriority } from './listCardPriority';
// 站点外观包停用总闸（12-02）：卡与树行的开关形态按它派生，恢复该常量即回到 toggle。
import { SITE_APPEARANCE_ENABLED } from '../../../../../features/siteAppearance';

export type EnhancementFeatureTabId = 'list' | 'video' | 'actor' | 'other';

/**
 * 行内开关策略：
 * - toggle：行内开关直接读写 masterKey；
 * - alwaysOn：卡主开关为 disabled 恒开断言的卡（高清封面、列表显示控制），行内无开关（置「—」）；
 * - none：无单一总开关的卡，masterKey 为行内开关的代理键（渲染层标注）。
 * - external：开关由后端态控制（跨线路登录态），树只读；
 * - disabled：功能整体停用（总闸关闭），卡内与树内都不出可动开关，并按「关闭」渲染，
 *             避免留下点了没反应的入口；masterKey 保留仅作字段归属与恢复参照。
 */
export type FeatureSwitchMode = 'toggle' | 'alwaysOn' | 'none' | 'external' | 'disabled';

export type EnhancementFeatureNode = {
  /** 锚点标识：#enh-<slug>，kebab-case，全局唯一，避开保留字 */
  slug: string;
  /** 卡名 = ENHANCEMENT_FEATURE_META key（=data-enhancement-feature 值） */
  title: string;
  tabId: EnhancementFeatureTabId;
  /** 主开关 form 键（toggle 写入时由视图层断言回 keyof form）；
   *  alwaysOn 行树内不再消费此键（渲染层只判 switchMode 出「—」），保留仅作展示口径与
   *  变更日志「字段→卡名」归属（settingsChangeLog FIELD_CARD_INDEX），不得随手删改。 */
  masterKey: string | null;
  switchMode: FeatureSwitchMode;
};

export const ENHANCEMENT_FEATURE_TABS: Array<{ tabId: EnhancementFeatureTabId; label: string }> = [
  { tabId: 'list', label: '列表页' },
  { tabId: 'video', label: '影片页' },
  { tabId: 'actor', label: '演员页' },
  { tabId: 'other', label: '全局与其他' },
];

/**
 * 49 卡 + 跨线路登录态 = 50 节点全量注册表（顺序=舞台/树内展示顺序，与四个 Tab 组件现场渲染顺序一致）。
 * masterKey 依据各 Section 首个受控开关考证（2026-11-19 P1；
 * 内置升格 9 卡随 Batch B 合流补笔收录，masterKey=enhancementSettingsModel form 键）。
 */
export const ENHANCEMENT_FEATURE_TREE: EnhancementFeatureNode[] = [
  // —— 列表页 ——
  { slug: 'content-filter', title: '内容过滤', tabId: 'list', masterKey: 'enableContentFilter', switchMode: 'toggle' },
  { slug: 'click-enhancement', title: '点击增强', tabId: 'list', masterKey: 'enableClickEnhancement', switchMode: 'toggle' },
  { slug: 'video-preview', title: '视频预览', tabId: 'list', masterKey: 'enableVideoPreview', switchMode: 'toggle' },
  { slug: 'hd-cover', title: '高清封面', tabId: 'list', masterKey: 'enableHighQualityCover', switchMode: 'alwaysOn' },
  { slug: 'actor-watermark', title: '演员水印', tabId: 'list', masterKey: 'enableActorWatermark', switchMode: 'toggle' },
  { slug: 'actor-penetration', title: '演员穿透', tabId: 'list', masterKey: 'enableActorPenetration', switchMode: 'toggle' },
  // 卡首行 enableListDisplayControl 为 disabled 恒开断言（纯展示键，不在 form），列数/容器宽度子项照常可调；
  // masterKey 保留仅服务变更日志字段归属，树行 alwaysOn 后不再消费（11-20-tree-forced-toggle 报障修复）
  { slug: 'list-display-control', title: '列表显示控制', tabId: 'list', masterKey: 'enableContainerExpansion', switchMode: 'alwaysOn' },
  // 快捷操作卡无单一总开关（3 独立开关），行内开关代理为状态快捷标识键
  { slug: 'quick-actions', title: '快捷操作', tabId: 'list', masterKey: 'enableStatusQuickAction', switchMode: 'none' },
  { slug: 'resource-tags', title: '资源标签', tabId: 'list', masterKey: 'resourceTags', switchMode: 'toggle' },
  // Emby/Jellyfin 入库显示（12-23）：列表卡片三态胶囊与详情页入库标签；masterKey 为增强页表单键，
  // 写回时同步 emby.libraryStatus.enabled 与 emby.libraryEnabled（与资料库设置页同源）。
  { slug: 'emby-library-display', title: 'Emby/Jellyfin 入库显示', tabId: 'list', masterKey: 'enableEmbyLibraryDisplay', switchMode: 'toggle' },

  // 用户在旧设置页关掉之后，新页面把子开关全画成「可开」，点了都不生效——这里把它端上界面。
  // 列表增强总闸（12-08）：列表页所有增强的总开关。以前模型里有这个字段、设置页一个控件都没有，
  { slug: 'list-enhancement-master', title: '列表增强总闸', tabId: 'list', masterKey: 'enableListEnhancement', switchMode: 'toggle' },
  // —— 影片页 ——
  { slug: 'detail-enhancement', title: '详情页增强', tabId: 'video', masterKey: 'enableVideoEnhancement', switchMode: 'toggle' },
  { slug: 'actor-name-enhancement', title: '演员名称增强', tabId: 'video', masterKey: 'veEnableActorNameMarks', switchMode: 'toggle' },
  { slug: 'category-quick-actions', title: '类别快捷操作', tabId: 'video', masterKey: 'enableCategoryQuickActions', switchMode: 'toggle' },
  { slug: 'smart-title-translation', title: '智能标题翻译', tabId: 'video', masterKey: 'enableTranslation', switchMode: 'toggle' },
  { slug: 'want-sync-behavior', title: '状态标记/数据行为', tabId: 'video', masterKey: 'veEnableWantSync', switchMode: 'none' },
  { slug: 'video-favorite-rating', title: '影片页收藏与评分', tabId: 'video', masterKey: 'enableVideoFavoriteRating', switchMode: 'toggle' },
  { slug: 'external-entry-panel', title: '外部入口面板', tabId: 'video', masterKey: 'veEnableExternalEntryPanel', switchMode: 'toggle' },
  { slug: 'related-lists-unlock', title: '相关清单解锁', tabId: 'video', masterKey: 'veEnableRelatedLists', switchMode: 'toggle' },
  { slug: 'local-list-in-source', title: '源站存入清单集成 Jav助手清单', tabId: 'video', masterKey: 'veEnableLocalListInSourceModal', switchMode: 'toggle' },
  { slug: 'actor-remarks', title: '演员备注', tabId: 'video', masterKey: 'veEnableActorRemarks', switchMode: 'toggle' },
  { slug: 'review-enhancement', title: '评论区增强', tabId: 'video', masterKey: 'veEnableReviewEnhancement', switchMode: 'toggle' },
  { slug: 'fc2-breaker', title: '破解FC2拦截', tabId: 'video', masterKey: 'veEnableFC2Breaker', switchMode: 'toggle' },
  { slug: 'anchor-optimization', title: '锚点优化', tabId: 'video', masterKey: 'enableAnchorOptimization', switchMode: 'toggle' },
  { slug: 'magnet-search', title: '磁力资源搜索', tabId: 'video', masterKey: 'enableMagnetSearch', switchMode: 'toggle' },
  // 页内播放（12-15 MVP）：列表卡封面左下 / 详情封面右下的「在线播放」入口与弹层播放器；
  // 数据侧键为 videoEnhancement.enableInlinePlayer（默认关），masterKey 只是设置表单键。
  { slug: 'inline-player', title: '页内播放', tabId: 'video', masterKey: 'veEnableInlinePlayer', switchMode: 'toggle' },
  // —— 演员页 ——
  { slug: 'actor-action-buttons', title: '演员操作按钮', tabId: 'actor', masterKey: 'aeEnableActionButtons', switchMode: 'toggle' },
  { slug: 'actor-category-filter', title: '影片类别过滤', tabId: 'actor', masterKey: 'enableActorEnhancement', switchMode: 'toggle' },
  { slug: 'actor-time-segmentation', title: '影片分段显示', tabId: 'actor', masterKey: 'aeEnableTimeSegmentationDivider', switchMode: 'toggle' },
  // —— 全局与其他 ——
  { slug: 'library-match', title: '本地媒体库匹配', tabId: 'other', masterKey: 'enableLibraryMatchStatus', switchMode: 'toggle' },
  // 停用期登记 disabled 且 masterKey 置空：树行出「—」并按「关闭」渲染、不计入开启数（不留可点的死开关）。
  // masterKey 的真实键为 enableSiteAppearance，总闸改回 true 后本行自动恢复 toggle 形态。
  {
    slug: 'site-appearance',
    title: 'JavDB 页面外观包',
    tabId: 'other',
    masterKey: SITE_APPEARANCE_ENABLED ? 'enableSiteAppearance' : null,
    switchMode: SITE_APPEARANCE_ENABLED ? 'toggle' : 'disabled',
  },
  { slug: 'list-sorting', title: '排序增强', tabId: 'other', masterKey: 'enableListSorting', switchMode: 'toggle' },
  { slug: 'popularity-effects', title: '影片热度特效', tabId: 'other', masterKey: 'enablePopularityEffects', switchMode: 'toggle' },
  { slug: 'scroll-paging', title: '启用滚动翻页', tabId: 'other', masterKey: 'enableScrollPaging', switchMode: 'toggle' },
  { slug: 'super-ranking', title: '超级排行榜', tabId: 'other', masterKey: 'enableSuperRanking', switchMode: 'toggle' },
  { slug: 'loading-indicator', title: '显示加载指示器', tabId: 'other', masterKey: 'veShowLoadingIndicator', switchMode: 'toggle' },
  { slug: 'password-helper', title: '密码显示助手', tabId: 'other', masterKey: 'enablePasswordHelper', switchMode: 'toggle' },
  { slug: 'ad-removal', title: '去除原站广告', tabId: 'other', masterKey: 'siteAdRemovalEnabled', switchMode: 'toggle' },
  { slug: 'visit-recording', title: '访问录入番号库', tabId: 'other', masterKey: 'enableVisitRecording', switchMode: 'toggle' },
  { slug: 'status-favicon', title: '更换网页图标', tabId: 'other', masterKey: 'enableStatusFavicon', switchMode: 'toggle' },
  // —— 内置升格 9 卡（Batch B，2026-11-19 合流补笔；顺序=OtherTab 现场渲染顺序，masterKey 为 form 键） ——
  { slug: 'status-title-suffix', title: '标签页标题状态后缀', tabId: 'other', masterKey: 'enableStatusTitleSuffix', switchMode: 'toggle' },
  { slug: 'navbar-badge', title: '导航栏助手角标', tabId: 'other', masterKey: 'enableNavbarBadge', switchMode: 'toggle' },
  { slug: 'right-click-background', title: '右键后台开新标签', tabId: 'other', masterKey: 'enableRightClickBackground', switchMode: 'toggle' },
  { slug: 'entity-quick-collection', title: '实体快捷收藏', tabId: 'other', masterKey: 'enableEntityQuickCollection', switchMode: 'toggle' },
  { slug: 'actor-subscription-panel', title: '演员订阅入口', tabId: 'other', masterKey: 'enableActorSubscriptionPanel', switchMode: 'toggle' },
  { slug: 'source-info-panel', title: '来源资料面板', tabId: 'other', masterKey: 'enableSourceInfoPanel', switchMode: 'toggle' },
  { slug: 'favorite-import-panel', title: '原站收藏导入面板', tabId: 'other', masterKey: 'enableFavoriteImportPanel', switchMode: 'toggle' },
  { slug: 'page-export-toolbar', title: '清单页导出工具', tabId: 'other', masterKey: 'enablePageExportToolbar', switchMode: 'toggle' },
  { slug: 'insights-collection', title: '观影数据采集', tabId: 'other', masterKey: 'enableInsightsCollection', switchMode: 'toggle' },
  // 跨线路登录态：主开关走 JAVDB_CROSSLINE:SET_ENABLED 消息（后端态，非 form 键），树上只读
  { slug: 'crossline-session', title: '跨线路登录态', tabId: 'other', masterKey: null, switchMode: 'external' },
];

export const ENHANCEMENT_FEATURE_TITLES: string[] = ENHANCEMENT_FEATURE_TREE.map((n) => n.title);

export function findFeatureNodeBySlug(slug: string | null | undefined): EnhancementFeatureNode | undefined {
  if (!slug) return undefined;
  return ENHANCEMENT_FEATURE_TREE.find((n) => n.slug === slug);
}

export function findFeatureNodeByTitle(title: string): EnhancementFeatureNode | undefined {
  return ENHANCEMENT_FEATURE_TREE.find((n) => n.title === title);
}

export function featureTitleBySlug(slug: string): string | undefined {
  return findFeatureNodeBySlug(slug)?.title;
}

// —— 锚点编解码（纯函数，hashchange 监听在页面组件内挂） ——

export const FEATURE_HASH_PREFIX = '#enh-';
export const ORCH_ANCHOR_HASH = '#orchestrator';

export type ParsedEnhancementHash =
  | { view: 'orchestrator' }
  | { view: 'cards'; slug: string | null };

export function encodeFeatureHash(slug: string): string {
  return `${FEATURE_HASH_PREFIX}${slug}`;
}

/**
 * 解析当前页锚点：
 * - '#orchestrator'（可带 query）→ 调度中心视图；
 * - '#enh-<slug>' → 卡片视图 + 选中（未知 slug 降级 slug=null，不误跳）；
 * - 其余（含 '#tab-settings/…' 老页签 hash、空串）→ null，调用方保持原逻辑。
 */
export const ENHANCEMENT_PAGE_HASH_PREFIX = '#tab-settings/enhancement-settings/';

/** 给裸锚点（#enh-xxx / #orchestrator）补 dashboard 前缀；其他 hash 原样返回。
 *  dashboard 全局导航按 hash 首段解析 tab，裸 #enh- 会命不中 tab 被弹回首页，故落页必须带前缀。 */
export function toDashboardHash(anchor: string): string {
  if (anchor === ORCH_ANCHOR_HASH || anchor.startsWith(`${ORCH_ANCHOR_HASH}?`) || anchor.startsWith(FEATURE_HASH_PREFIX)) {
    return ENHANCEMENT_PAGE_HASH_PREFIX + anchor.slice(1);
  }
  return anchor;
}

export function parseEnhancementHash(hash: string): ParsedEnhancementHash | null {
  const raw = String(hash || '');
  if (raw === ORCH_ANCHOR_HASH || raw.startsWith(`${ORCH_ANCHOR_HASH}?`)) {
    return { view: 'orchestrator' };
  }
  if (!raw.startsWith('#')) return null;
  const segments = raw.slice(1).split('/');
  const bareFeaturePrefix = FEATURE_HASH_PREFIX.slice(1);
  const bareOrch = ORCH_ANCHOR_HASH.slice(1);
  for (const segment of segments) {
    if (segment === bareOrch || segment.startsWith(`${bareOrch}?`)) {
      return { view: 'orchestrator' };
    }
    if (segment.startsWith(bareFeaturePrefix)) {
      const slug = segment.slice(bareFeaturePrefix.length).split(/[?#]/)[0];
      if (!slug) return null;
      return { view: 'cards', slug: findFeatureNodeBySlug(slug) ? slug : null };
    }
  }
  return null;
}

// —— 优先级中文胶囊（接真 getListCardPriority，无映射不显） ——

export type FeaturePriorityBadge = {
  text: '即时' | '常规' | '空闲';
  /** 演示样式类名口径：b-high/b-idle 两档配色 */
  tone: 'b-high' | 'b-idle';
  tooltip: string;
};

const PHASE_TO_CN: Record<string, { text: FeaturePriorityBadge['text']; tone: FeaturePriorityBadge['tone'] }> = {
  critical: { text: '即时', tone: 'b-high' },
  high: { text: '即时', tone: 'b-high' },
  deferred: { text: '常规', tone: 'b-idle' },
  idle: { text: '空闲', tone: 'b-idle' },
};

export function getFeaturePriorityBadge(title: string): FeaturePriorityBadge | null {
  const info = getListCardPriority(title);
  if (!info) return null;
  const cn = PHASE_TO_CN[info.phase];
  if (!cn) return null;
  return { ...cn, tooltip: info.tooltip };
}
