/**
 * @file config.ts
 * @description config
 * @module features/listEnhancement
 */
import type { PreviewSourceName } from '../../previews';

export interface ListDisplayControlConfig {
  enabled: boolean;
  columnCount: number;
  containerWidth: number;
  enableContainerExpansion: boolean;
}

export interface PopularityEffectsConfig {
  enabled: boolean;
  minRating: number;
  minRatingCount: number;
}

export type ListSortMode =
  | 'original'
  | 'rating-desc'
  | 'rating-count-desc';
export type ListSortingAppendStrategy = 'prompt' | 'auto-resort';
export type ListSortingPositionStrategy = 'preserve' | 'top';

export interface ListSortingConfig {
  enabled: boolean;
  appendStrategy: ListSortingAppendStrategy;
  autoResortPosition: ListSortingPositionStrategy;
}

export interface ListEnhancementConfig {
  enabled: boolean;
  enableClickEnhancement: boolean;
  enableClickEnhancementList?: boolean;
  enableClickEnhancementDetail?: boolean;
  enableVideoPreview: boolean;
  enableVideoPreviewList?: boolean;
  enableVideoPreviewDetail?: boolean;
  enableListOptimization: boolean;
  enableScrollPaging: boolean;
  enableHighQualityCover: boolean;
  previewDelay: number;
  previewVolume: number;
  enableRightClickBackground: boolean;
  preferredPreviewSource?: 'auto' | 'javdb' | 'javspyl' | 'avpreview' | 'vbgfl';
  enableActorWatermark?: boolean;
  actorWatermarkPosition?: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
  actorWatermarkOpacity?: number;
  /** JavBus 卡片美化层：封面换源图（800px）并放大 1.3 倍；排序/热度/水印/播放/胶囊叠在其上。默认开。 */
  enableCardBeautify?: boolean;
  hideBlacklistedActorsInList?: boolean;
  hideNonFavoritedActorsInList?: boolean;
  hideUnrecognizedActorsInList?: boolean;
  /** 命中「启用中订阅」演员的作品在列表页隐藏（09-30-popup-actorfilter-subscribed，默认关） */
  hideSubscribedActorsInList?: boolean;
  /** 演员穿透：在列表卡片显示女性演员名（默认关闭） */
  enableActorPenetration?: boolean;
  /**
   * 演员穿透站点位（WP-C 范围3，2026-11-16）：总开关 enableActorPenetration=true 时，
   * 仅这里显式置 true 的非 JavDB 站点才由 installers 装配的 siteCardActors 句柄发起详情抓取。
   * JavDB 侧不受本键影响（继续走遗留列表增强管线）；缺省=关，存量用户零行为变化。
   */
  actorPenetrationSources?: { javbus?: boolean; missav?: boolean };
  /**
   * 影片类别过滤（旧键，兼容）：09-29-cftabs 起运行时以 categoryFilter.enabled 为准
   * （enabled 缺失时按本键读取）。保存路径仍同步写入（=总开关态），供旧读取点兜底。
   */
  enableCategoryFilter?: boolean;
  /**
   * 类别过滤（09-29-cftabs：三态下线 → 总开关 + 每类别独立勾选）：
   * enabled=总开关；black='c4=17' 形式 entryKey（勾选=该类别影片隐藏）。
   * 依赖演员穿透（复用同一详情请求/缓存）。
   */
  categoryFilter?: { enabled?: boolean; black: string[] };
  /** 演员名称标识：对穿透卡片演员名做收藏/订阅/黑名单着色与悬浮提示（默认开） */
  enableActorNameMarks?: boolean;
  listDisplayControl?: ListDisplayControlConfig;
  showStatusBadge?: boolean;
  enableStatusQuickAction?: boolean;
  enableListFavoriteQuickAction?: boolean;
  resourceTags?: boolean;
  popularityEffects?: PopularityEffectsConfig;
  sorting?: ListSortingConfig;
}

export interface VideoPreviewSource {
  url: string;
  type: string;
  source?: PreviewSourceName;
}

export interface VideoPreviewOptions {
  cacheKey: string;
  code: string;
  onCacheError?: () => void;
}

export function createDefaultListEnhancementConfig(): ListEnhancementConfig {
  return {
    enabled: false,
    enableClickEnhancement: true,
    enableClickEnhancementList: true,
    enableClickEnhancementDetail: true,
    enableVideoPreview: true,
    enableVideoPreviewList: true,
    enableVideoPreviewDetail: true,
    enableListOptimization: true,
    enableScrollPaging: false,
    enableHighQualityCover: true,
    previewDelay: 1000,
    previewVolume: 0.2,
    enableRightClickBackground: true,
    enableActorWatermark: false,
    actorWatermarkPosition: 'top-right',
    actorWatermarkOpacity: 0.8,
    enableCardBeautify: true,
    hideBlacklistedActorsInList: false,
    hideNonFavoritedActorsInList: false,
    hideUnrecognizedActorsInList: false,
    hideSubscribedActorsInList: false,
    enableActorPenetration: false,
    enableCategoryFilter: false,
    categoryFilter: { enabled: false, black: [] },
    enableActorNameMarks: true,
    listDisplayControl: {
      enabled: true,
      columnCount: 4,
      containerWidth: 100,
      enableContainerExpansion: false,
    },
    showStatusBadge: true,
    enableStatusQuickAction: true, // 用户拍板 2026-11-16 翻默认：列表卡状态快捷按钮默认开启
    enableListFavoriteQuickAction: false,
    resourceTags: false,
    popularityEffects: {
      enabled: false,
      minRating: 4,
      minRatingCount: 350,
    },
    sorting: {
      enabled: false,
      appendStrategy: 'prompt',
      autoResortPosition: 'preserve',
    },
  };
}

/**
 * 跨站列表卡演员穿透（siteCardActors installer）的门控判定：
 * 列表增强总开关 + 演员穿透开关 + 站点位显式为 true 才放行。
 * JavDB 恒返回 false——它的穿透由遗留 listEnhancementManager 管线负责，避免两套实现重复抓取。
 */
export function isSiteCardActorPenetrationEnabled(
  config: ListEnhancementConfig | undefined,
  siteId: keyof ListEnhancementConfig['actorPenetrationSources'] | string,
): boolean {
  if (!config || config.enabled !== true) return false;
  if (config.enableActorPenetration !== true) return false;
  if (siteId === 'javdb') return false;
  const sources = config.actorPenetrationSources;
  if (!sources) return false;
  return sources[siteId as keyof typeof sources] === true;
}
