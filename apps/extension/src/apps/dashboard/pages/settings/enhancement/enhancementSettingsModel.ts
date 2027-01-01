/**
 * @file enhancementSettingsModel.ts
 * @description 功能增强设置纯数据模型：默认值、映射、合并保存
 * @module apps/dashboard/pages/settings/enhancement
 */
import type { ExtensionSettings, KeywordFilterRule } from '../../../../../types';
import { getDefaultTags, ACTOR_FILTER_TAGS } from '../../../../../dashboard/config/actorFilterTags';
import {
  ACTOR_T_TAG_CODES,
  normalizeActorDefaultTags,
} from '../../../../../features/actorEnhancement/defaultTagsSelection';
import { normalizeMagnetSortMode } from '../../../../../features/magnets/application/resultSort';
import { siteDisplayName } from '../../../../../shared/siteIdentity';
import { sanitizeMissavAdDomains } from '../../../../../features/siteAdRemoval';

/**
 * MissAV 域名清单表单文本 → settings 补丁：换行/逗号分隔消毒；
 * 留空（或全非法）时省略键位=回落内置默认清单，避免把「未配置」写成「空拦截」。
 */
function buildMissavAdDomainsPatch(raw: string): { missavAdDomains?: string[] } {
  const list = sanitizeMissavAdDomains(String(raw ?? '').split(/[\n,]+/));
  return list && list.length > 0 ? { missavAdDomains: list } : {};
}
import type { MagnetSortMode } from '../../../../../features/magnets/domain/types';
import { DEFAULT_ONLINE_AVAILABILITY_SITES } from '../../../../../features/onlineAvailability';
import {
  normalizeVideoEnhancementSchedulingMode,
  type VideoEnhancementSchedulingMode,
} from '../../../../../features/videoDetail/schedulingMode';
import {
  migrateCategoryFilterState,
} from '../../../../../features/list-hiding/listHiding';

export type EnhancementSubtab = 'list' | 'video' | 'actor' | 'other';

export type PreviewSource = 'auto' | 'javdb' | 'javspyl' | 'avpreview' | 'vbgfl';
export type WatermarkPosition = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
export type ListSortingAppendStrategy = 'prompt' | 'auto-resort';
export type ListSortingPosition = 'preserve' | 'top';
export type ActorRemarksMode = 'panel' | 'inline';
export type TranslationProvider = 'traditional' | 'ai';
export type TranslationDisplayMode = 'append' | 'replace';
export type AnchorButtonPosition = 'right-center' | 'right-bottom';

export type OnlineAvailabilitySitesMap = Record<string, boolean>;

export type EnhancementSettingsFormState = {
  // —— 子标签（仅 UI）——
  // 列表页
  enableContentFilter: boolean;
  filterRules: KeywordFilterRule[];
  // —— 列表过滤（2026-09-27 IA 裁决：自「显示设置」页迁入，键命名空间不变：display.*/listEnhancement.*）——
  /** display.hideViewed */
  hideViewed: boolean;
  /** display.hideBrowsed */
  hideBrowsed: boolean;
  /** display.hideVR */
  hideVR: boolean;
  /** display.hideWant */
  hideWant: boolean;
  /** display.hideInMediaLibrary（09-30-media-library-hide-filter：隐藏媒体库已入库影片，Emby/JF/115 任一命中） */
  hideInMediaLibrary: boolean;
  /** display.hideRealWatched（09-30-media-library-hide-filter：隐藏真实已看影片，Emby/JF 进度达阈值或已标记看完） */
  hideRealWatched: boolean;
  /** listEnhancement.hideBlacklistedActorsInList */
  hideBlacklistedActorsInList: boolean;
  /** listEnhancement.hideNonFavoritedActorsInList（真白名单语义：匹配演员全部未收藏时隐藏；favorited 缺省 = 已收藏） */
  hideNonFavoritedActorsInList: boolean;
  /** listEnhancement.hideUnrecognizedActorsInList（空演员库保护：库为空时不隐藏） */
  hideUnrecognizedActorsInList: boolean;
  /** listEnhancement.hideSubscribedActorsInList（09-30：只计 enabled===true 的订阅） */
  hideSubscribedActorsInList: boolean;
  enableClickEnhancement: boolean;
  enableClickEnhancementList: boolean;
  enableClickEnhancementDetail: boolean;
  enableVideoPreview: boolean;
  enableVideoPreviewList: boolean;
  enableVideoPreviewDetail: boolean;
  previewDelay: number;
  previewVolume: number;
  preferredPreviewSource: PreviewSource;
  /** 演员穿透：列表卡片显示女性演员名 */
  enableActorPenetration: boolean;
  /** MissAV 列表卡演员穿透站点位（WP-C 范围3，默认关；JavDB 不受该位影响） */
  actorPenetrationSourceMissav: boolean;
  /** JavBus 列表卡演员穿透站点位（WP-C2 范围1，默认关；与 MissAV 位同语义，缓存键带站点前缀） */
  actorPenetrationSourceJavbus: boolean;
  /**
   * 影片类别过滤总开关（09-29-cftabs：三态下线 → 普通开关 + 每类别独立勾选）。
   * 勾选集合非空且 enableActorPenetration=true 时生效（命中=隐藏）；
   * 读时旧数据迁移：categoryFilter.enabled 缺失时按旧三态 mode 迁移（blacklist→开，whitelist→关+集合清空，off→关）（零回填）。
   */
  categoryFilterEnabled: boolean;
  /** 确认块瞬态（UI 专用，不持久化）：开关关 + 穿透关时试图开启，挂起待确认 */
  categoryFilterEnabledPending: boolean | null;
  /** listEnhancement.categoryFilter.black（'c4=17' 形式 entryKey 数组；勾选=该类别影片隐藏） */
  categoryFilterBlack: string[];
  enableActorWatermark: boolean;
  actorWatermarkPosition: WatermarkPosition;
  actorWatermarkOpacity: number;
  listColumnCount: number;
  listContainerWidth: number;
  enableContainerExpansion: boolean;
  showStatusBadge: boolean;
  enableStatusQuickAction: boolean;
  enableListFavoriteQuickAction: boolean;
  enableLibraryMatchStatus: boolean;
  /** 资源标签：列表卡片标注中字/破解等资源证据 */
  resourceTags: boolean;
  /** Emby/Jellyfin 入库显示总开关（与 emby.libraryStatus.enabled / emby.libraryEnabled 同源） */
  enableEmbyLibraryDisplay: boolean;
  /** emby.libraryStatus.showOnList：列表页显示入库状态（默认开） */
  embyLibraryShowOnList: boolean;
  /** emby.libraryStatus.onlyShowInLibraryOnList：列表页仅显示已入库胶囊（默认关） */
  embyLibraryOnlyShowInLibraryOnList: boolean;
  /** emby.libraryStatus.showOnDetail：详情页显示入库标签（默认开） */
  embyLibraryShowOnDetail: boolean;
  enableListSorting: boolean;
  listSortingAppendStrategy: ListSortingAppendStrategy;
  listSortingAutoResortPosition: ListSortingPosition;
  enablePopularityEffects: boolean;
  popularityMinRating: number;
  popularityMinRatingCount: number;
  enableScrollPaging: boolean;

  // 影片页
  videoEnhancementSchedulingMode: VideoEnhancementSchedulingMode;
  enableTranslation: boolean;
  translationProvider: TranslationProvider;
  traditionalApiKey: string;
  translateCurrentTitle: boolean;
  translationDisplayMode: TranslationDisplayMode;
  enableVideoEnhancement: boolean;
  veEnableWantSync: boolean;
  veAutoMarkWatchedAfter115: boolean;
  veAutoMarkWatchedStars: number;
  enableVideoFavoriteRating: boolean;
  veEnableExternalEntryPanel: boolean;
  veEnableOnlineAvailability: boolean;
  veShowOnlineAvailabilityFailures: boolean;
  onlineAvailabilitySites: OnlineAvailabilitySitesMap;
  veEnableExternalSearch: boolean;
  veEnableSubtitleSearch: boolean;
  veEnableRelatedLists: boolean;
  veEnableLocalListInSourceModal: boolean;
  enableActorQuickActions: boolean;
  enableCategoryQuickActions: boolean;
  veEnableActorNameMarks: boolean;
  veEnableActorRemarks: boolean;
  veActorRemarksMode: ActorRemarksMode;
  veActorRemarksTTLDays: number;
  veActorRemarksTaskTimeoutSeconds: number;
  veEnableReviewEnhancement: boolean;
  /** 页内播放：列表卡/详情封面的「在线播放」入口与弹层（videoEnhancement.enableInlinePlayer，默认关） */
  veEnableInlinePlayer: boolean;
  veEnableReviewBreaker: boolean;
  veEnableReviewMagnetLinkify: boolean;
  veEnableReviewPush115: boolean;
  veEnableFC2Breaker: boolean;
  enableAnchorOptimization: boolean;
  anchorButtonPosition: AnchorButtonPosition;
  showPreviewButton: boolean;
  enableMagnetSearch: boolean;
  enableMagnetCommentQuickSearch: boolean;
  magnetSourceSukebei: boolean;
  magnetSourceBtdig: boolean;
  magnetSourceBtsow: boolean;
  magnetSourceTorrentz2: boolean;
  magnetSourceJavbus: boolean;
  magnetSourceU9a9: boolean;
  magnetSourceSokitty: boolean;
  /** BTSearch 当前域名不可用，默认关闭，待域名恢复后手动开启 */
  magnetSourceBtsearch: boolean;
  siteAdRemovalEnabled: boolean;
  siteAdRemovalRemovePromoButtons: boolean;
  siteAdRemovalRemoveExtraAds: boolean;
  /** MissAV 广告域名清单（换行/逗号分隔文本；留空=内置默认清单）。 */
  siteAdRemovalMissavAdDomains: string;
  magnetAutoSearch: boolean;
  magnetSortMode: MagnetSortMode;
  magnetPageMaxConcurrentRequests: number;
  magnetBgGlobalMaxConcurrent: number;
  magnetBgPerHostMaxConcurrent: number;
  magnetBgPerHostRateLimitPerMin: number;
  magnetMaxResults: number;
  magnetTimeoutMs: number;

  // 演员页
  enableActorEnhancement: boolean;
  enableAutoApplyTags: boolean;
  /** 默认过滤条件 - t 码（s/p/d/c/4k/uncensored） */
  actorDefaultT: string[];
  /** 默认过滤条件 - 类别（字典 entryKey `cN=ID`） */
  actorDefaultCategories: string[];
  aeEnableActionButtons: boolean;
  /** JavBus 演员页操作按钮站点位（WP-C2 #25，默认关；仍受演员页增强全局门约束） */
  aeSiteJavbusActions: boolean;
  aeEnableTimeSegmentationDivider: boolean;
  aeTimeSegmentationMonths: number;

  // 其他
  enableSuperRanking: boolean;
  veShowLoadingIndicator: boolean;
  enablePasswordHelper: boolean;
  // 基础数据行为（访问录入番号库 / 状态网页图标，2026-11-18 增强页可见化，默认开）
  enableVisitRecording: boolean;
  enableVisitRecordingDetail: boolean;
  enableStatusFavicon: boolean;
  // 内置升格 9 项（2026-11-19 Batch B，默认开；右键后台复用 listEnhancement 既有键；
  // 例外：enableSourceInfoPanel 2026-11-22 改默认关，读侧 `=== true`）
  enableStatusTitleSuffix: boolean;
  enableNavbarBadge: boolean;
  enableEntityQuickCollection: boolean;
  enableActorSubscriptionPanel: boolean;
  enableSourceInfoPanel: boolean;
  enableFavoriteImportPanel: boolean;
  enablePageExportToolbar: boolean;
  enableInsightsCollection: boolean;
  enableRightClickBackground: boolean;
  passwordShowMethod: number;
  passwordWaitTime: number;
  enableSiteAppearance: boolean;
  siteAppearanceListCards: boolean;
  siteAppearanceDetailAndRelated: boolean;
  siteAppearanceMagnetList: boolean;
  siteAppearancePreviewImages: boolean;
  siteAppearanceAutoExpandReplaceTip: boolean;

  // 内部保留（无独立 UI 时保持兼容）
  enableListEnhancement: boolean;
  veEnableCoverImage: boolean;
};

export const ENHANCEMENT_SUBTABS: { id: EnhancementSubtab; label: string }[] = [
  { id: 'list', label: '列表页增强' },
  { id: 'video', label: '影片页增强' },
  { id: 'actor', label: '演员页增强' },
  { id: 'other', label: '其他增强' },
];

export const PREVIEW_SOURCE_OPTIONS: { value: PreviewSource; label: string }[] = [
  { value: 'auto', label: '自动（推荐）' },
  { value: 'javdb', label: siteDisplayName('javdb') },
  { value: 'javspyl', label: 'JavSpyl' },
  { value: 'avpreview', label: 'AVPreview' },
  { value: 'vbgfl', label: '厂牌规则（VBGFL）' },
];

export const WATERMARK_POSITION_OPTIONS: { value: WatermarkPosition; label: string }[] = [
  { value: 'top-left', label: '左上' },
  { value: 'top-right', label: '右上' },
  { value: 'bottom-left', label: '左下' },
  { value: 'bottom-right', label: '右下' },
];

export const LIST_SORTING_APPEND_OPTIONS: { value: ListSortingAppendStrategy; label: string }[] = [
  { value: 'prompt', label: '提示后手动重新排序' },
  { value: 'auto-resort', label: '自动重新排序已加载影片' },
];

export const LIST_SORTING_POSITION_OPTIONS: { value: ListSortingPosition; label: string }[] = [
  { value: 'preserve', label: '保持当前位置' },
  { value: 'top', label: '回到排序结果顶部' },
];

export const ACTOR_REMARKS_MODE_OPTIONS: { value: ActorRemarksMode; label: string }[] = [
  { value: 'panel', label: '面板' },
  { value: 'inline', label: '内嵌胶囊' },
];

export const TRANSLATION_PROVIDER_OPTIONS: { value: TranslationProvider; label: string }[] = [
  { value: 'traditional', label: 'Google 翻译' },
  { value: 'ai', label: 'AI 翻译' },
];

export const TRANSLATION_DISPLAY_MODE_OPTIONS: {
  value: TranslationDisplayMode;
  label: string;
}[] = [
  { value: 'append', label: '保留原始（追加显示）' },
  { value: 'replace', label: '替换原始标题' },
];

export const ANCHOR_POSITION_OPTIONS: { value: AnchorButtonPosition; label: string }[] = [
  { value: 'right-center', label: '右侧中央' },
  { value: 'right-bottom', label: '右下角' },
];

export const VIDEO_ENHANCEMENT_SCHEDULING_MODE_OPTIONS: {
  value: VideoEnhancementSchedulingMode;
  label: string;
}[] = [
  { value: 'smart', label: '智能调度（推荐）' },
  { value: 'immediate', label: '打开后立即增强' },
];

export const MAGNET_SORT_OPTIONS: { value: MagnetSortMode; label: string }[] = [
  { value: 'default', label: '默认排序' },
  { value: 'quality', label: '质量优先' },
  { value: 'seeders', label: '做种优先' },
  { value: 'size', label: '文件大小优先' },
  { value: 'date', label: '日期优先' },
  { value: 'subtitle', label: '字幕优先' },
];

export const PASSWORD_SHOW_METHOD_OPTIONS = [
  { value: '0', label: '鼠标悬浮在密码框上时' },
  { value: '1', label: '双击密码框时' },
  { value: '2', label: '单击密码框时' },
  { value: '3', label: '按下Ctrl并单击密码框时' },
] as const;

export const AUTO_MARK_STARS_OPTIONS = [
  { value: '0', label: '不评分' },
  { value: '1', label: '1星' },
  { value: '2', label: '2星' },
  { value: '3', label: '3星' },
  { value: '4', label: '4星' },
  { value: '5', label: '5星' },
] as const;

export const ACTOR_DEFAULT_TAG_OPTIONS = ACTOR_FILTER_TAGS.map((t) => ({
  value: t.value,
  label: t.label,
}));

/** 仅 t 码选项（basic + quality 组）：P2 起 ActorTab 默认过滤条件分区展示。 */
export const ACTOR_T_TAG_OPTIONS = ACTOR_DEFAULT_TAG_OPTIONS.filter((o) =>
  (ACTOR_T_TAG_CODES as readonly string[]).includes(o.value),
);

export const ONLINE_AVAILABILITY_SITE_OPTIONS = DEFAULT_ONLINE_AVAILABILITY_SITES.map((s) => ({
  key: s.key,
  name: s.name,
  enabled: s.enabled,
}));

function defaultOnlineAvailabilitySites(): OnlineAvailabilitySitesMap {
  const map: OnlineAvailabilitySitesMap = {};
  for (const s of DEFAULT_ONLINE_AVAILABILITY_SITES) {
    map[s.key] = s.enabled !== false;
  }
  return map;
}

export const DEFAULT_ENHANCEMENT_SETTINGS_FORM: EnhancementSettingsFormState = {
  enableContentFilter: false,
  filterRules: [],
  hideViewed: false,
  hideBrowsed: false,
  hideVR: false,
  hideWant: false,
  hideInMediaLibrary: false,
  hideRealWatched: false,
  hideBlacklistedActorsInList: false,
  hideNonFavoritedActorsInList: false,
  hideUnrecognizedActorsInList: false,
  hideSubscribedActorsInList: false,
  enableClickEnhancement: true,
  enableClickEnhancementList: true,
  enableClickEnhancementDetail: true,
  enableVideoPreview: true,
  enableVideoPreviewList: true,
  enableVideoPreviewDetail: true,
  previewDelay: 1000,
  previewVolume: 0.2,
  preferredPreviewSource: 'auto',
  enableActorPenetration: false,
  actorPenetrationSourceMissav: false,
  actorPenetrationSourceJavbus: false,
  categoryFilterEnabled: false,
  categoryFilterEnabledPending: null,
  categoryFilterBlack: [],
  enableActorWatermark: false,
  actorWatermarkPosition: 'top-right',
  actorWatermarkOpacity: 0.8,
  listColumnCount: 4,
  listContainerWidth: 100,
  enableContainerExpansion: false,
  showStatusBadge: true,
  enableStatusQuickAction: true, // 用户拍板 2026-11-16 翻默认：列表卡状态快捷按钮默认开启
  enableListFavoriteQuickAction: false,
  enableLibraryMatchStatus: false,
  resourceTags: false,
  enableEmbyLibraryDisplay: false,
  embyLibraryShowOnList: true,
  embyLibraryOnlyShowInLibraryOnList: false,
  embyLibraryShowOnDetail: true,
  enableListSorting: false,
  listSortingAppendStrategy: 'prompt',
  listSortingAutoResortPosition: 'preserve',
  enablePopularityEffects: false,
  popularityMinRating: 4,
  popularityMinRatingCount: 350,
  enableScrollPaging: false,

  videoEnhancementSchedulingMode: 'smart',
  enableTranslation: false,
  translationProvider: 'traditional',
  traditionalApiKey: '',
  translateCurrentTitle: true,
  translationDisplayMode: 'append',
  enableVideoEnhancement: true,
  veEnableWantSync: true,
  veAutoMarkWatchedAfter115: true,
  veAutoMarkWatchedStars: 4,
  enableVideoFavoriteRating: true,
  veEnableExternalEntryPanel: true,
  veEnableOnlineAvailability: true,
  veShowOnlineAvailabilityFailures: true,
  onlineAvailabilitySites: defaultOnlineAvailabilitySites(),
  veEnableExternalSearch: true,
  veEnableSubtitleSearch: true,
  veEnableRelatedLists: true,
  veEnableLocalListInSourceModal: true,
  enableActorQuickActions: true,
  enableCategoryQuickActions: true,
  veEnableActorNameMarks: true,
  veEnableActorRemarks: false,
  veActorRemarksMode: 'panel',
  veActorRemarksTTLDays: 0,
  veActorRemarksTaskTimeoutSeconds: 10,
  veEnableReviewEnhancement: false,
  veEnableInlinePlayer: false,
  veEnableReviewBreaker: false,
  veEnableReviewMagnetLinkify: true,
  veEnableReviewPush115: true,
  veEnableFC2Breaker: false,
  enableAnchorOptimization: false,
  anchorButtonPosition: 'right-center',
  showPreviewButton: true,
  enableMagnetSearch: false,
  enableMagnetCommentQuickSearch: false,
  magnetSourceSukebei: true,
  magnetSourceBtdig: true,
  magnetSourceBtsow: true,
  magnetSourceTorrentz2: false,
  magnetSourceJavbus: false,
  magnetSourceU9a9: true,
  magnetSourceSokitty: true,
  magnetSourceBtsearch: false,
  siteAdRemovalEnabled: true,
  siteAdRemovalRemovePromoButtons: true,
  siteAdRemovalRemoveExtraAds: false,
  siteAdRemovalMissavAdDomains: '',
  magnetAutoSearch: false,
  magnetSortMode: 'default',
  magnetPageMaxConcurrentRequests: 2,
  magnetBgGlobalMaxConcurrent: 4,
  magnetBgPerHostMaxConcurrent: 1,
  magnetBgPerHostRateLimitPerMin: 12,
  magnetMaxResults: 15,
  magnetTimeoutMs: 6000,

  enableActorEnhancement: true,
  enableAutoApplyTags: true,
  actorDefaultT: getDefaultTags(),
  actorDefaultCategories: [],
  aeEnableActionButtons: true,
  aeSiteJavbusActions: false,
  aeEnableTimeSegmentationDivider: false,
  aeTimeSegmentationMonths: 6,

  enableSuperRanking: true,
  veShowLoadingIndicator: true,
  enablePasswordHelper: false,
  enableVisitRecording: true,
  enableVisitRecordingDetail: true,
  enableStatusFavicon: true,
  enableStatusTitleSuffix: true,
  enableNavbarBadge: true,
  enableEntityQuickCollection: true,
  enableActorSubscriptionPanel: true,
  enableSourceInfoPanel: false, // 2026-11-22 默认关闭（无键=关，仅显式 true 开）
  enableFavoriteImportPanel: true,
  enablePageExportToolbar: true,
  enableInsightsCollection: true,
  enableRightClickBackground: true,
  passwordShowMethod: 0,
  passwordWaitTime: 300,
  enableSiteAppearance: false,
  siteAppearanceListCards: true,
  siteAppearanceDetailAndRelated: true,
  siteAppearanceMagnetList: true,
  siteAppearancePreviewImages: true,
  siteAppearanceAutoExpandReplaceTip: false,

  enableListEnhancement: true,
  veEnableCoverImage: true,
};

function parseNumber(v: unknown, fallback: number): number {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? '').trim());
  return Number.isFinite(n) ? n : fallback;
}

function parseIntSafe(v: unknown, fallback: number): number {
  const n = typeof v === 'number' ? Math.trunc(v) : parseInt(String(v ?? '').trim(), 10);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function normalizePreviewSource(v: unknown): PreviewSource {
  const s = String(v || '');
  if (s === 'javdb' || s === 'javspyl' || s === 'avpreview' || s === 'vbgfl' || s === 'auto') {
    return s;
  }
  return 'auto';
}

function normalizeWatermarkPosition(v: unknown): WatermarkPosition {
  const s = String(v || '');
  if (
    s === 'top-left' ||
    s === 'top-right' ||
    s === 'bottom-left' ||
    s === 'bottom-right'
  ) {
    return s;
  }
  return 'top-right';
}

function normalizeAppendStrategy(v: unknown): ListSortingAppendStrategy {
  return v === 'auto-resort' ? 'auto-resort' : 'prompt';
}

function normalizeSortPosition(v: unknown): ListSortingPosition {
  return v === 'top' ? 'top' : 'preserve';
}

function normalizeRemarksMode(v: unknown): ActorRemarksMode {
  return v === 'inline' ? 'inline' : 'panel';
}

function normalizeProvider(v: unknown): TranslationProvider {
  return v === 'ai' ? 'ai' : 'traditional';
}

function normalizeDisplayMode(v: unknown): TranslationDisplayMode {
  return v === 'replace' ? 'replace' : 'append';
}

function normalizeAnchorPos(v: unknown): AnchorButtonPosition {
  return v === 'right-bottom' ? 'right-bottom' : 'right-center';
}

function mapOnlineSites(raw: unknown): OnlineAvailabilitySitesMap {
  const base = defaultOnlineAvailabilitySites();
  if (!raw || typeof raw !== 'object') return base;
  const src = raw as Record<string, unknown>;
  const next = { ...base };
  for (const key of Object.keys(base)) {
    if (typeof src[key] === 'boolean') next[key] = src[key] as boolean;
  }
  // 保留未知 key
  for (const [k, v] of Object.entries(src)) {
    if (typeof v === 'boolean') next[k] = v;
  }
  return next;
}

function mapFilterRules(raw: unknown): KeywordFilterRule[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((r): r is KeywordFilterRule => !!r && typeof r === 'object')
    .map((r, i) => ({
      id: String((r as KeywordFilterRule).id || `rule-${i}`),
      name: String((r as KeywordFilterRule).name || `规则 ${i + 1}`),
      keyword: String((r as KeywordFilterRule).keyword || ''),
      isRegex: !!(r as KeywordFilterRule).isRegex,
      caseSensitive: !!(r as KeywordFilterRule).caseSensitive,
      action: (r as KeywordFilterRule).action || 'hide',
      enabled: (r as KeywordFilterRule).enabled !== false,
      fields: Array.isArray((r as KeywordFilterRule).fields)
        ? (r as KeywordFilterRule).fields
        : (['title'] as KeywordFilterRule['fields']),
      style: (r as KeywordFilterRule).style,
      message: (r as KeywordFilterRule).message,
      releaseDateRange: (r as KeywordFilterRule).releaseDateRange,
    }));
}

/**
 * 类别勾选切换（09-29-cftabs 纯函数回归锁）：
 *   checked=true → key 进入隐藏集合；checked=false → 移出（幂等）。
 * 历史回归：ListTab 类别勾选曾把两分支写反（勾选=删除），受控组件回渲
 * 表现为「点击勾选框状态永不变化」，本函数+单测锁死该语义。
 */
export function toggleCategoryBlackKey(
  black: readonly string[],
  key: string,
  checked: boolean,
): string[] {
  const next = new Set(black);
  if (checked) next.add(key);
  else next.delete(key);
  return Array.from(next);
}

/**
 * 从完整设置映射为增强设置表单
 */
export function mapSettingsToEnhancementForm(
  settings: Partial<ExtensionSettings> | null | undefined,
): EnhancementSettingsFormState {
  const s = (settings || {}) as any;
  const ux = s.userExperience || {};
  const le = s.listEnhancement || {};
  const ldc = le.listDisplayControl || {};
  const pop = le.popularityEffects || {};
  const sorting = le.sorting || {};
  const ve = s.videoEnhancement || {};
  const de = s.dataEnhancement || {};
  const tr = s.translation || {};
  const ae = s.actorEnhancement || {};
  // P2：旧 defaultTags（string[] 混排）/ 新对象形统一经 normalizeActorDefaultTags 拆分
  const normalizedDefaultTags = normalizeActorDefaultTags((ae as any).defaultTags);
  const ms = s.magnetSearch || {};
  const sa = s.siteAdRemoval || {};
  const msSources = ms.sources || {};
  const cc = ms.concurrency || {};
  const ao = s.anchorOptimization || {};
  const ph = s.passwordHelper || {};
  const cf = s.contentFilter || {};
  const display = s.display || {};
  const siteAppearance = s.siteAppearance || {};
  const libraryMatchStatus = s.libraryMatchStatus ?? le.libraryMatchStatus ?? {};
  const emby = s.emby || {};
  const embyLibraryStatus = emby.libraryStatus || {};
  // 与资料库设置页同口径：新数据看 libraryEnabled，旧数据（无拆分字段）回退 enabled 总闸 + 入库主闸
  const hasNewEmbyFields = 'recognitionEnabled' in emby || 'libraryEnabled' in emby;
  const embyLibraryEnabled = hasNewEmbyFields
    ? emby.libraryEnabled === true
    : emby.enabled === true && embyLibraryStatus.enabled === true;
  // 09-29-cftabs：类别过滤读时旧三态迁移（enabled 缺失→blacklist 开 / whitelist 关+集合清空 / off 关）
  const categoryFilterState = migrateCategoryFilterState(le);

  return {
    enableContentFilter: !!(ux.enableContentFilter ?? cf.enabled),
    filterRules: mapFilterRules(cf.keywordRules),
    // 列表过滤（自「显示设置」页迁入；display.*/listEnhancement.* 键命名空间不变，存量零回填）
    hideViewed: !!display.hideViewed,
    hideBrowsed: !!display.hideBrowsed,
    hideVR: !!display.hideVR,
    hideWant: !!display.hideWant,
    hideInMediaLibrary: !!display.hideInMediaLibrary,
    hideRealWatched: !!display.hideRealWatched,
    hideBlacklistedActorsInList: !!le.hideBlacklistedActorsInList,
    hideNonFavoritedActorsInList: !!le.hideNonFavoritedActorsInList,
    hideUnrecognizedActorsInList: le.hideUnrecognizedActorsInList === true,
    hideSubscribedActorsInList: le.hideSubscribedActorsInList === true,
    enableClickEnhancement: le.enableClickEnhancement !== false,
    enableClickEnhancementList: le.enableClickEnhancementList !== false,
    enableClickEnhancementDetail: le.enableClickEnhancementDetail !== false,
    enableVideoPreview: le.enableVideoPreview !== false,
    enableVideoPreviewList: le.enableVideoPreviewList !== false,
    enableVideoPreviewDetail: le.enableVideoPreviewDetail !== false,
    previewDelay: parseIntSafe(le.previewDelay, DEFAULT_ENHANCEMENT_SETTINGS_FORM.previewDelay),
    previewVolume: clamp(
      parseNumber(le.previewVolume, DEFAULT_ENHANCEMENT_SETTINGS_FORM.previewVolume),
      0,
      1,
    ),
    preferredPreviewSource: normalizePreviewSource(le.preferredPreviewSource),
    enableActorPenetration: le.enableActorPenetration === true,
    actorPenetrationSourceMissav: (le.actorPenetrationSources as { missav?: boolean } | undefined)?.missav === true,
    actorPenetrationSourceJavbus: (le.actorPenetrationSources as { javbus?: boolean } | undefined)?.javbus === true,
    // 09-29-cftabs：三态下线 → 总开关（读迁移见 categoryFilterState），存量用户零回填
    categoryFilterEnabled: categoryFilterState.enabled,
    categoryFilterEnabledPending: null,
    categoryFilterBlack: categoryFilterState.black,
    enableActorWatermark: le.enableActorWatermark === true,
    actorWatermarkPosition: normalizeWatermarkPosition(le.actorWatermarkPosition),
    actorWatermarkOpacity: clamp(
      parseNumber(
        le.actorWatermarkOpacity,
        DEFAULT_ENHANCEMENT_SETTINGS_FORM.actorWatermarkOpacity,
      ),
      0,
      1,
    ),
    listColumnCount: clamp(
      parseIntSafe(ldc.columnCount, DEFAULT_ENHANCEMENT_SETTINGS_FORM.listColumnCount),
      1,
      8,
    ),
    listContainerWidth: clamp(
      parseIntSafe(ldc.containerWidth, DEFAULT_ENHANCEMENT_SETTINGS_FORM.listContainerWidth),
      50,
      200,
    ),
    enableContainerExpansion: ldc.enableContainerExpansion === true,
    showStatusBadge: le.showStatusBadge !== false,
    enableStatusQuickAction: le.enableStatusQuickAction === true,
    enableListFavoriteQuickAction: le.enableListFavoriteQuickAction === true,
    enableLibraryMatchStatus: libraryMatchStatus.enabled === true,
    resourceTags: le.resourceTags === true,
    enableEmbyLibraryDisplay: embyLibraryEnabled,
    embyLibraryShowOnList: embyLibraryStatus.showOnList !== false,
    embyLibraryOnlyShowInLibraryOnList: embyLibraryStatus.onlyShowInLibraryOnList === true,
    embyLibraryShowOnDetail: embyLibraryStatus.showOnDetail !== false,
    enableListSorting: sorting.enabled === true,
    listSortingAppendStrategy: normalizeAppendStrategy(sorting.appendStrategy),
    listSortingAutoResortPosition: normalizeSortPosition(sorting.autoResortPosition),
    enablePopularityEffects: pop.enabled === true,
    popularityMinRating: clamp(
      parseNumber(pop.minRating, DEFAULT_ENHANCEMENT_SETTINGS_FORM.popularityMinRating),
      0,
      5,
    ),
    popularityMinRatingCount: Math.max(
      0,
      Math.round(
        parseNumber(
          pop.minRatingCount,
          DEFAULT_ENHANCEMENT_SETTINGS_FORM.popularityMinRatingCount,
        ),
      ),
    ),
    enableScrollPaging: le.enableScrollPaging === true,

    videoEnhancementSchedulingMode: normalizeVideoEnhancementSchedulingMode(ve.schedulingMode),
    enableTranslation: !!de.enableTranslation,
    translationProvider: normalizeProvider(tr.provider),
    traditionalApiKey: String(tr.traditional?.apiKey ?? ''),
    translateCurrentTitle: tr.targets ? tr.targets.currentTitle !== false : true,
    translationDisplayMode: normalizeDisplayMode(tr.displayMode),
    enableVideoEnhancement: ve.enabled !== false,
    veEnableWantSync: ve.enableWantSync !== false,
    veAutoMarkWatchedAfter115: ve.autoMarkWatchedAfter115 !== false,
    veAutoMarkWatchedStars: clamp(
      parseIntSafe(ve.autoMarkWatchedStars, DEFAULT_ENHANCEMENT_SETTINGS_FORM.veAutoMarkWatchedStars),
      0,
      5,
    ),
    enableVideoFavoriteRating: ve.enableVideoFavoriteRating !== false,
    veEnableExternalEntryPanel: ve.enableExternalEntryPanel !== false,
    veEnableOnlineAvailability: ve.enableOnlineAvailability !== false,
    veShowOnlineAvailabilityFailures: ve.showOnlineAvailabilityFailures === true,
    onlineAvailabilitySites: mapOnlineSites(ve.onlineAvailabilitySites),
    veEnableExternalSearch: ve.enableExternalSearch !== false,
    veEnableSubtitleSearch: ve.enableSubtitleSearch !== false,
    veEnableRelatedLists: ve.enableRelatedLists !== false,
    veEnableLocalListInSourceModal: ve.enableLocalListInSourceModal !== false,
    enableActorQuickActions: ve.enableActorQuickActions !== false,
    enableCategoryQuickActions: ve.enableCategoryQuickActions !== false,
    veEnableActorNameMarks: ve.enableActorNameMarks !== false,
    veEnableActorRemarks: ve.enableActorRemarks === true,
    veActorRemarksMode: normalizeRemarksMode(ve.actorRemarksMode),
    veActorRemarksTTLDays: Math.max(
      0,
      parseIntSafe(ve.actorRemarksTTLDays, DEFAULT_ENHANCEMENT_SETTINGS_FORM.veActorRemarksTTLDays),
    ),
    veActorRemarksTaskTimeoutSeconds: Math.max(
      10,
      parseIntSafe(
        ve.actorRemarksTaskTimeoutSeconds,
        DEFAULT_ENHANCEMENT_SETTINGS_FORM.veActorRemarksTaskTimeoutSeconds,
      ),
    ),
    veEnableReviewEnhancement: ve.enableReviewEnhancement === true,
    veEnableInlinePlayer: ve.enableInlinePlayer === true,
    veEnableReviewBreaker: ve.enableReviewBreaker !== false,
    veEnableReviewMagnetLinkify: ve.enableReviewMagnetLinkify !== false,
    veEnableReviewPush115: ve.enableReviewPush115 !== false,
    veEnableFC2Breaker: ve.enableFC2Breaker !== false,
    enableAnchorOptimization: !!(ux.enableAnchorOptimization ?? ao.enabled),
    anchorButtonPosition: normalizeAnchorPos(ao.buttonPosition),
    showPreviewButton: ao.showPreviewButton !== false,
    enableMagnetSearch: !!ux.enableMagnetSearch,
    enableMagnetCommentQuickSearch: ux.enableMagnetCommentQuickSearch === true,
    magnetSourceSukebei: msSources.sukebei !== false,
    magnetSourceBtdig: msSources.btdig !== false,
    magnetSourceBtsow: msSources.btsow !== false,
    magnetSourceTorrentz2: !!msSources.torrentz2,
    magnetSourceJavbus: !!msSources.javbus,
    // 旧配置缺键时：u9a9/sokitty 默认开启，btsearch 默认关闭
    magnetSourceU9a9: msSources.u9a9 !== false,
    magnetSourceSokitty: msSources.sokitty !== false,
    magnetSourceBtsearch: msSources.btsearch === true,
    siteAdRemovalEnabled: sa.enabled !== false,
    siteAdRemovalRemovePromoButtons: sa.removePromoButtons !== false,
    siteAdRemovalRemoveExtraAds: sa.removeExtraAds === true,
    siteAdRemovalMissavAdDomains: Array.isArray(sa.missavAdDomains) ? sa.missavAdDomains.join('\n') : '',
    magnetAutoSearch: ms.autoSearch === true,
    magnetSortMode: normalizeMagnetSortMode(ms.sortMode),
    magnetPageMaxConcurrentRequests: parseIntSafe(
      cc.pageMaxConcurrentRequests,
      DEFAULT_ENHANCEMENT_SETTINGS_FORM.magnetPageMaxConcurrentRequests,
    ),
    magnetBgGlobalMaxConcurrent: parseIntSafe(
      cc.bgGlobalMaxConcurrent,
      DEFAULT_ENHANCEMENT_SETTINGS_FORM.magnetBgGlobalMaxConcurrent,
    ),
    magnetBgPerHostMaxConcurrent: parseIntSafe(
      cc.bgPerHostMaxConcurrent,
      DEFAULT_ENHANCEMENT_SETTINGS_FORM.magnetBgPerHostMaxConcurrent,
    ),
    magnetBgPerHostRateLimitPerMin: parseIntSafe(
      cc.bgPerHostRateLimitPerMin,
      DEFAULT_ENHANCEMENT_SETTINGS_FORM.magnetBgPerHostRateLimitPerMin,
    ),
    magnetMaxResults: parseIntSafe(ms.maxResults, DEFAULT_ENHANCEMENT_SETTINGS_FORM.magnetMaxResults),
    magnetTimeoutMs: parseIntSafe(ms.timeoutMs, DEFAULT_ENHANCEMENT_SETTINGS_FORM.magnetTimeoutMs),

    enableActorEnhancement:
      ux.enableActorEnhancement !== undefined
        ? !!ux.enableActorEnhancement
        : ae.enabled !== false,
    enableAutoApplyTags: ae.autoApplyTags !== false,
    actorDefaultT: normalizedDefaultTags.t,
    actorDefaultCategories: normalizedDefaultTags.categories,
    aeEnableActionButtons: ae.enableActionButtons !== false,
    aeSiteJavbusActions: (ae.sites as { javbus?: boolean } | undefined)?.javbus === true,
    aeEnableTimeSegmentationDivider: ae.enableTimeSegmentationDivider === true,
    aeTimeSegmentationMonths: clamp(
      parseIntSafe(
        ae.timeSegmentationMonths,
        DEFAULT_ENHANCEMENT_SETTINGS_FORM.aeTimeSegmentationMonths,
      ),
      1,
      24,
    ),

    enableSuperRanking: ux.enableSuperRanking !== false,
    veShowLoadingIndicator: ve.showLoadingIndicator !== false,
    enablePasswordHelper: !!ux.enablePasswordHelper,
    enableVisitRecording: ux.enableVisitRecording !== false,
    enableVisitRecordingDetail: ux.enableVisitRecordingDetail !== false,
    enableStatusFavicon: ux.enableStatusFavicon !== false,
    enableStatusTitleSuffix: ux.enableStatusTitleSuffix !== false,
    enableNavbarBadge: ux.enableNavbarBadge !== false,
    enableEntityQuickCollection: ux.enableEntityQuickCollection !== false,
    enableActorSubscriptionPanel: ux.enableActorSubscriptionPanel !== false,
    enableSourceInfoPanel: ux.enableSourceInfoPanel === true,
    enableFavoriteImportPanel: ux.enableFavoriteImportPanel !== false,
    enablePageExportToolbar: ux.enablePageExportToolbar !== false,
    enableInsightsCollection: ux.enableInsightsCollection !== false,
    enableRightClickBackground: le.enableRightClickBackground !== false,
    passwordShowMethod: parseIntSafe(
      ph.showMethod,
      DEFAULT_ENHANCEMENT_SETTINGS_FORM.passwordShowMethod,
    ),
    passwordWaitTime: parseIntSafe(
      ph.waitTime,
      DEFAULT_ENHANCEMENT_SETTINGS_FORM.passwordWaitTime,
    ),
    enableSiteAppearance: siteAppearance.enabled === true,
    siteAppearanceListCards: siteAppearance.listCards !== false,
    siteAppearanceDetailAndRelated: siteAppearance.detailAndRelated !== false,
    siteAppearanceMagnetList: siteAppearance.magnetList !== false,
    siteAppearancePreviewImages: siteAppearance.previewImages !== false,
    siteAppearanceAutoExpandReplaceTip: siteAppearance.autoExpandReplaceTip === true,

    enableListEnhancement:
      ux.enableListEnhancement !== undefined
        ? !!ux.enableListEnhancement
        : le.enabled !== false,
    veEnableCoverImage: ve.enableCoverImage !== false,
  };
}

/**
 * 合并表单回完整设置（对齐遗留 doSaveSettings）
 */
export function applyEnhancementFormToSettings(
  current: ExtensionSettings,
  form: EnhancementSettingsFormState,
): ExtensionSettings {
  const existingList = (current as any).listEnhancement || {};
  const existingLdc = existingList.listDisplayControl || {};
  const existingPop = existingList.popularityEffects || {};
  const existingSorting = existingList.sorting || {};
  const existingMs = (current as any).magnetSearch || {};
  const existingDisplay = (current as any).display || {};
  const existingEmby = (current as any).emby || {};
  const existingEmbyLibraryStatus = existingEmby.libraryStatus || {};
  // 主开关拆分口径：旧数据无拆分字段时，recognitionEnabled 回填自 enabled 总闸
  const hasNewEmbyFields = 'recognitionEnabled' in existingEmby || 'libraryEnabled' in existingEmby;
  const embyRecognitionEnabled = hasNewEmbyFields
    ? existingEmby.recognitionEnabled === true
    : existingEmby.enabled === true;
  const embyLibraryEnabled = form.enableEmbyLibraryDisplay;

  return {
    ...current,
    // 列表过滤：display.* 键（自「显示设置」页迁入，展开保留未知键）
    display: {
      ...existingDisplay,
      hideViewed: form.hideViewed,
      hideBrowsed: form.hideBrowsed,
      hideVR: form.hideVR,
      hideWant: form.hideWant,
      hideInMediaLibrary: form.hideInMediaLibrary,
      hideRealWatched: form.hideRealWatched,
    },
    libraryMatchStatus: {
      ...((current as any).libraryMatchStatus || {}),
      enabled: form.enableLibraryMatchStatus,
      sources: {
        drive115: true,
        emby: true,
        ...((current as any).libraryMatchStatus?.sources || {}),
      },
    },
    magnetSearch: {
      ...existingMs,
      sources: {
        sukebei: form.magnetSourceSukebei,
        btdig: form.magnetSourceBtdig,
        btsow: form.magnetSourceBtsow,
        torrentz2: form.magnetSourceTorrentz2,
        javbus: form.magnetSourceJavbus,
        u9a9: form.magnetSourceU9a9,
        sokitty: form.magnetSourceSokitty,
        btsearch: form.magnetSourceBtsearch,
        custom: Array.isArray(existingMs.sources?.custom) ? existingMs.sources.custom : [],
      },
      autoSearch: form.magnetAutoSearch,
      sortMode: normalizeMagnetSortMode(form.magnetSortMode),
      maxResults: form.magnetMaxResults,
      timeoutMs: form.magnetTimeoutMs,
      concurrency: {
        ...(existingMs.concurrency || {}),
        pageMaxConcurrentRequests: form.magnetPageMaxConcurrentRequests,
        bgGlobalMaxConcurrent: form.magnetBgGlobalMaxConcurrent,
        bgPerHostMaxConcurrent: form.magnetBgPerHostMaxConcurrent,
        bgPerHostRateLimitPerMin: form.magnetBgPerHostRateLimitPerMin,
      },
    },
    // Emby/Jellyfin 入库显示：只改 libraryStatus 的四个键与同源总闸，保留 mediaServers/apiKey 等其他字段
    emby: {
      ...existingEmby,
      enabled: embyRecognitionEnabled || embyLibraryEnabled,
      recognitionEnabled: embyRecognitionEnabled,
      libraryEnabled: embyLibraryEnabled,
      libraryStatus: {
        ...existingEmbyLibraryStatus,
        enabled: embyLibraryEnabled,
        showOnList: form.embyLibraryShowOnList,
        onlyShowInLibraryOnList: form.embyLibraryOnlyShowInLibraryOnList,
        showOnDetail: form.embyLibraryShowOnDetail,
      },
    },
    siteAdRemoval: {
      enabled: form.siteAdRemovalEnabled,
      removePromoButtons: form.siteAdRemovalRemovePromoButtons,
      removeExtraAds: form.siteAdRemovalRemoveExtraAds,
      ...buildMissavAdDomainsPatch(form.siteAdRemovalMissavAdDomains),
    },
    dataEnhancement: {
      ...((current as any).dataEnhancement || {}),
      enableMultiSource: false,
      enableVideoPreview: form.enableVideoPreview,
      enableTranslation: form.enableTranslation,
    },
    videoEnhancement: {
      ...((current as any).videoEnhancement || {}),
      enabled: form.enableVideoEnhancement,
      schedulingMode: form.videoEnhancementSchedulingMode,
      enableCoverImage: form.veEnableCoverImage,
      showLoadingIndicator: form.veShowLoadingIndicator,
      enableReviewEnhancement: form.veEnableReviewEnhancement,
      enableInlinePlayer: form.veEnableInlinePlayer,
      enableReviewBreaker: form.veEnableReviewBreaker,
      enableFC2Breaker: form.veEnableFC2Breaker,
      enableReviewMagnetLinkify: form.veEnableReviewMagnetLinkify,
      enableReviewPush115: form.veEnableReviewPush115,
      enableWantSync: form.veEnableWantSync,
      autoMarkWatchedAfter115: form.veAutoMarkWatchedAfter115,
      autoMarkWatchedStars: form.veAutoMarkWatchedStars,
      enableActorRemarks: form.veEnableActorRemarks,
      enableActorNameMarks: form.veEnableActorNameMarks,
      enableRelatedLists: form.veEnableRelatedLists,
      enableLocalListInSourceModal: form.veEnableLocalListInSourceModal,
      enableExternalEntryPanel: form.veEnableExternalEntryPanel,
      enableExternalSearch: form.veEnableExternalSearch,
      enableOnlineAvailability: form.veEnableOnlineAvailability,
      showOnlineAvailabilityFailures: form.veShowOnlineAvailabilityFailures,
      onlineAvailabilitySites: { ...form.onlineAvailabilitySites },
      enableSubtitleSearch: form.veEnableSubtitleSearch,
      actorRemarksMode: form.veActorRemarksMode,
      actorRemarksTTLDays: form.veActorRemarksTTLDays,
      actorRemarksTaskTimeoutSeconds: form.veActorRemarksTaskTimeoutSeconds,
      enableVideoFavoriteRating: form.enableVideoFavoriteRating,
      enableActorQuickActions: form.enableActorQuickActions,
      enableCategoryQuickActions: form.enableCategoryQuickActions,
    },
    translation: {
      ...((current as any).translation || {}),
      provider: form.translationProvider,
      traditional: {
        service: 'google',
        apiKey: form.traditionalApiKey.trim() || undefined,
        sourceLanguage: 'ja',
        targetLanguage: 'zh-CN',
      },
      ai: {
        useGlobalModel: true,
      },
      displayMode: form.translationDisplayMode,
      targets: {
        currentTitle: form.translateCurrentTitle,
      },
    },
    userExperience: {
      ...((current as any).userExperience || {}),
      enableContentFilter: form.enableContentFilter,
      enableKeyboardShortcuts: false,
      enableMagnetSearch: form.enableMagnetSearch,
      enableMagnetCommentQuickSearch: form.enableMagnetCommentQuickSearch,
      enableAnchorOptimization: form.enableAnchorOptimization,
      enableListEnhancement: form.enableListEnhancement,
      enableActorEnhancement: form.enableActorEnhancement,
      showEnhancedTooltips: false,
      enablePasswordHelper: form.enablePasswordHelper,
      enableSuperRanking: form.enableSuperRanking,
      enableVisitRecording: form.enableVisitRecording,
      enableVisitRecordingDetail: form.enableVisitRecordingDetail,
      enableStatusFavicon: form.enableStatusFavicon,
      enableStatusTitleSuffix: form.enableStatusTitleSuffix,
      enableNavbarBadge: form.enableNavbarBadge,
      enableEntityQuickCollection: form.enableEntityQuickCollection,
      enableActorSubscriptionPanel: form.enableActorSubscriptionPanel,
      enableSourceInfoPanel: form.enableSourceInfoPanel,
      enableFavoriteImportPanel: form.enableFavoriteImportPanel,
      enablePageExportToolbar: form.enablePageExportToolbar,
      enableInsightsCollection: form.enableInsightsCollection,
    },
    passwordHelper: {
      ...((current as any).passwordHelper || {}),
      showMethod: form.passwordShowMethod,
      waitTime: form.passwordWaitTime,
    },
    siteAppearance: {
      enabled: form.enableSiteAppearance,
      listCards: form.siteAppearanceListCards,
      detailAndRelated: form.siteAppearanceDetailAndRelated,
      magnetList: form.siteAppearanceMagnetList,
      previewImages: form.siteAppearancePreviewImages,
      autoExpandReplaceTip: form.siteAppearanceAutoExpandReplaceTip,
    },
    anchorOptimization: {
      ...((current as any).anchorOptimization || {}),
      enabled: form.enableAnchorOptimization,
      showPreviewButton: form.showPreviewButton,
      buttonPosition: form.anchorButtonPosition,
    },
    listEnhancement: {
      ...existingList,
      enabled: form.enableListEnhancement,
      enableClickEnhancement: form.enableClickEnhancement,
      enableClickEnhancementList: form.enableClickEnhancementList,
      enableClickEnhancementDetail: form.enableClickEnhancementDetail,
      enableVideoPreview: form.enableVideoPreview,
      enableVideoPreviewList: form.enableVideoPreviewList,
      enableVideoPreviewDetail: form.enableVideoPreviewDetail,
      enableScrollPaging: form.enableScrollPaging,
      enableListOptimization: true,
      previewDelay: form.previewDelay,
      previewVolume: form.previewVolume,
      enableRightClickBackground: form.enableRightClickBackground,
      preferredPreviewSource: form.preferredPreviewSource,
      enableActorPenetration: form.enableActorPenetration,
      // WP-C 范围3 + WP-C2 范围1：站点位保留既有其它键，写 MissAV/JavBus 两位（JavDB 无位，遗留管线不受影响）
      actorPenetrationSources: {
        ...(existingList.actorPenetrationSources || {}),
        missav: form.actorPenetrationSourceMissav,
        javbus: form.actorPenetrationSourceJavbus,
      },
      // 09-29-cftabs：三态下线 → enabled + black（black=勾选手要隐藏的类别集合）；
      // 同步写旧键 enableCategoryFilter = form.categoryFilterEnabled：布尔语义现与旧键完全一致，
      // 保留供旧读取点（listEnhancementManager 旧键回退读 / 旧版本）兼容兜底。
      enableCategoryFilter: form.categoryFilterEnabled,
      categoryFilter: (() => {
        const cf: Record<string, unknown> = { ...(existingList.categoryFilter || {}) };
        delete cf.mode; // 三态键已下线：保存时删除（一次性迁移；读时以 enabled 为准）
        cf.enabled = form.categoryFilterEnabled;
        cf.black = [...form.categoryFilterBlack];
        return cf;
      })(),
      hideBlacklistedActorsInList: form.hideBlacklistedActorsInList,
      hideNonFavoritedActorsInList: form.hideNonFavoritedActorsInList,
      hideUnrecognizedActorsInList: form.hideUnrecognizedActorsInList,
      hideSubscribedActorsInList: form.hideSubscribedActorsInList,
      enableActorWatermark: form.enableActorWatermark,
      actorWatermarkPosition: form.actorWatermarkPosition,
      actorWatermarkOpacity: form.actorWatermarkOpacity,
      listDisplayControl: {
        ...existingLdc,
        enabled: true,
        columnCount: form.listColumnCount,
        containerWidth: form.listContainerWidth,
        enableContainerExpansion: form.enableContainerExpansion,
      },
      showStatusBadge: form.showStatusBadge,
      enableStatusQuickAction: form.enableStatusQuickAction,
      enableListFavoriteQuickAction: form.enableListFavoriteQuickAction,
      resourceTags: form.resourceTags,
      popularityEffects: {
        ...existingPop,
        enabled: form.enablePopularityEffects,
        minRating: clamp(form.popularityMinRating, 0, 5),
        minRatingCount: Math.max(0, Math.round(form.popularityMinRatingCount)),
      },
      sorting: {
        ...existingSorting,
        enabled: form.enableListSorting,
        appendStrategy: form.listSortingAppendStrategy,
        autoResortPosition: form.listSortingAutoResortPosition,
      },
    },
    actorEnhancement: {
      ...((current as any).actorEnhancement || {}),
      enabled: form.enableActorEnhancement,
      autoApplyTags: form.enableAutoApplyTags,
      defaultTags: { t: [...form.actorDefaultT], categories: [...form.actorDefaultCategories] },
      defaultSortType: 0,
      enableActionButtons: form.aeEnableActionButtons,
      // WP-C2 #25：站点位保留其它键，仅写 JavBus 位（默认 false；全局门在上层仍约束）
      sites: {
        ...(((current as any).actorEnhancement?.sites) || {}),
        javbus: form.aeSiteJavbusActions,
      },
      enableTimeSegmentationDivider: form.aeEnableTimeSegmentationDivider,
      timeSegmentationMonths: form.aeTimeSegmentationMonths,
    },
    // 09-30「隐藏」子开关概念移除：写侧按 ContentFilterConfig 声明的三键重建，
    // 不再展开旧对象（废弃键因此停写，同 categoryFilter.mode 下线口径）；
    // 读侧忽略旧键、不做主动迁移脚本（升级用户表现为 hide 规则直接按「启用」生效）。
    // showFilteredCount 非本页表单字段，按存量值透传（缺省视为 true，与 manager 默认一致）。
    contentFilter: {
      enabled: form.enableContentFilter,
      showFilteredCount: (current as any).contentFilter?.showFilteredCount !== false,
      keywordRules: form.filterRules.map((r) => ({ ...r })),
    },
  };
}

/**
 * 轻量校验
 */
export function validateEnhancementForm(form: EnhancementSettingsFormState): {
  isValid: boolean;
  errors: string[];
  warnings: string[];
} {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (form.previewDelay < 100 || form.previewDelay > 5000) {
    errors.push('预览延迟须在 100–5000 ms');
  }
  if (form.previewVolume < 0 || form.previewVolume > 1) {
    errors.push('预览音量须在 0–1');
  }
  if (form.listColumnCount < 1 || form.listColumnCount > 8) {
    errors.push('列表列数须在 1–8');
  }
  if (form.aeTimeSegmentationMonths < 1 || form.aeTimeSegmentationMonths > 24) {
    errors.push('时间阈值须在 1–24 月');
  }
  if (form.passwordWaitTime < 0 || form.passwordWaitTime > 2000) {
    errors.push('密码等待时间须在 0–2000 ms');
  }
  if (form.enableMagnetSearch) {
    const anySource =
      form.magnetSourceSukebei ||
      form.magnetSourceBtdig ||
      form.magnetSourceBtsow ||
      form.magnetSourceTorrentz2 ||
      form.magnetSourceJavbus ||
      form.magnetSourceU9a9 ||
      form.magnetSourceSokitty ||
      form.magnetSourceBtsearch;
    if (!anySource) warnings.push('磁力搜索已开启但未选择任何搜索源');
  }
  if (form.enableTranslation && form.translationProvider === 'ai') {
    warnings.push('AI 翻译需先在 AI 设置中配置模型');
  }

  return { isValid: errors.length === 0, errors, warnings };
}

/**
 * 新建一条简单关键词隐藏规则
 */
export function createSimpleFilterRule(keyword: string, name?: string): KeywordFilterRule {
  const kw = keyword.trim();
  const id = `rule-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  return {
    id,
    name: (name || kw || '新规则').trim() || '新规则',
    keyword: kw,
    isRegex: false,
    caseSensitive: false,
    action: 'hide',
    enabled: true,
    fields: ['title'],
  };
}

/**
 * 切换默认演员标签
 */
export function toggleActorDefaultTag(tags: string[], value: string, enabled: boolean): string[] {
  const set = new Set(tags);
  if (enabled) set.add(value);
  else set.delete(value);
  return Array.from(set);
}

/**
 * 切换在线可用性站点
 */
export function toggleOnlineAvailabilitySite(
  sites: OnlineAvailabilitySitesMap,
  key: string,
  enabled: boolean,
): OnlineAvailabilitySitesMap {
  return { ...sites, [key]: enabled };
}

/**
 * 更新过滤规则 enabled
 */
export function setFilterRuleEnabled(
  rules: KeywordFilterRule[],
  index: number,
  enabled: boolean,
): KeywordFilterRule[] {
  if (index < 0 || index >= rules.length) return rules;
  const next = [...rules];
  next[index] = { ...next[index], enabled };
  return next;
}

/**
 * 删除过滤规则
 */
export function removeFilterRuleAt(
  rules: KeywordFilterRule[],
  index: number,
): KeywordFilterRule[] {
  if (index < 0 || index >= rules.length) return rules;
  const next = [...rules];
  next.splice(index, 1);
  return next;
}

/**
 * 动作文案
 */
/** 过滤规则日期条件的中文摘要（相对今天会明确标出，固定日期沿用原文案） */
export function getFilterDateRangeLabel(range: KeywordFilterRule['releaseDateRange']): string {
  if (!range) return '';
  const comparison = range.comparison || 'between';
  if (range.relative && (comparison === 'before' || comparison === 'after')) {
    const amount = Math.max(1, Math.floor(Number(range.relative.amount) || 1));
    const unitLabel = range.relative.unit === 'day' ? '天' : range.relative.unit === 'month' ? '个月' : '年';
    return `${comparison === 'before' ? '早于' : '晚于'} ${amount} ${unitLabel}前（相对今天）`;
  }
  switch (comparison) {
    case 'between':
      return `${range.startDate || '?'} 至 ${range.endDate || '?'}`;
    case 'before':
      return `早于 ${range.exactDate || '?'}`;
    case 'after':
      return `晚于 ${range.exactDate || '?'}`;
    case 'exact':
      return `精确匹配 ${range.exactDate || '?'}`;
    default:
      return '';
  }
}

export function getFilterActionLabel(action: KeywordFilterRule['action']): string {
  switch (action) {
    case 'hide':
      return '隐藏';
    case 'highlight':
      return '高亮';
    case 'blur':
      return '模糊';
    case 'mark':
      return '标记';
    default:
      return String(action);
  }
}
