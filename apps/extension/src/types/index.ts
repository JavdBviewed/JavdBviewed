/**
 * @file src/types/index.ts
 * @description 全局类型定义入口，汇集项目核心数据模型
 * @module types（全局公共契约，被所有层引用，修改需谨慎）
 */

// ============================================================
// 演员相关类型
// ============================================================

/**
 * 演员记录的来源。
 * - `'javdb'`：JavDB 演员（**存量数据没有这个字段，读取时一律按 `'javdb'` 处理，不迁移不回填**）
 * - `'local'`：扩展内手动创建
 * - 其余值就是站点注册表里的站点名（如 `'stripchat'`），代表那个站点的账号记录
 */
export type ActorSource = 'javdb' | 'local' | (string & {});

/**
 * 演员在某个平台上的身份。一个平台一条，记录他当前用什么账号名、以前用过哪些名字。
 *
 * 与 `aliases` 的区别（不允许混用）：`aliases` 是搜索用的艺名/译名，语义是"同一个人叫什么"；
 * 这里的 `former` 是"这个人在该平台上用过的账号"，凭据来自平台自己承认这些旧名属于同一人，
 * 可以拿它去平台反查当前身份。塞进 `aliases` 会污染搜索，也会丢掉这层可反查含义。
 */
export interface ActorIdentity {
  /** 站点标识，取站点适配层的 SiteId（如 'stripchat'） */
  siteId: string;
  /** 当前用户名：平台内此刻唯一可访问的那个 */
  current: string;
  /** 历史用户名，按确认时间正序；平台承认这些旧名属于同一个人 */
  former: string[];
  /** 当前主页 */
  currentUrl: string;
  /** 最近一次由平台确认"旧名→新名"的时间（Unix 毫秒） */
  confirmedAt: number;
  /** 平台内不随用户名变的编号；页面没给就留空，不作必需 */
  platformStableId?: string;
}

/** 演员记录 —— IndexedDB `actors` 表的完整数据结构 */
export interface ActorRecord {
  id: string;
  name: string;
  /**
   * 记录来源，值就是站点名。缺省即 `'javdb'`（存量数据全部如此），别的站点写各自站点名。
   * 读侧请用 `resolveActorSource()`，不要直接判空——判定口径集中在那里。
   */
  source?: ActorSource;
  /**
   * 各站点上的身份列表（一个站点一条）。缺省 = 没有；判断记录归哪个站点看 `source`，不看这里。
   * 内部编号 `id` 才是身份：改名、换平台都不动它。
   */
  identities?: ActorIdentity[];
  aliases: string[];                                  // 搜索匹配用的别名
  gender: 'male' | 'female' | 'unknown';
  category: 'unknown' | string;                       // 演员分类标签
  avatarUrl?: string;
  profileUrl: string;
  createdAt: number;                                  // Unix 时间戳（毫秒）
  updatedAt: number;
  deletedAt?: number;                                 // 软删除时间戳，null/undefined = 正常
  syncInfo?: {                                        // 演员同步功能维护
    source: string;
    lastSyncAt: number;
    syncStatus: 'success' | 'error' | 'pending';
  };
  worksUrl?: string;
  details?: {
    worksCount?: number;
  };
  blacklisted?: boolean;                              // 黑名单演员不显示增强信息
  favorited?: boolean;                                // 收藏状态：缺省（absent）= 已收藏，显式 false = 未收藏；判定一律 favorited !== false（与 showStatusBadge/backupRange 的 !== false 纪律一致）
  manuallyEditedFields?: string[];                    // 同步时不会覆盖这些字段
  wikiData?: {                                        // 演员元数据刷新功能获取
    age?: number;
    heightCm?: number;
    cup?: string;
    retired?: boolean;
    ig?: string;                                      // Instagram
    tw?: string;                                      // Twitter / X
    wikiUrl?: string;
    xslistUrl?: string;
    source?: 'wikipedia' | 'xslist';
    fetchedAt?: number;
  };
}

/** 演员搜索结果 —— 比 ActorRecord 精简，仅含列表展示字段 */
export interface ActorSearchResult {
  id: string;
  name: string;
  aliases: string[];
  avatarUrl?: string;
  profileUrl: string;
}

/**
 * 演员索引精简记录 —— 内容侧列表增强（匹配/水印/名称标识/按演员隐藏）所需的完整字段集合。
 * 由 SW 侧 DB:ACTORS_QUERY{sharedIndex} 共享快照投影而来，避免每个列表 tab
 * 全量拉取 ActorRecord（wikiData/syncInfo 等大字段在内容侧从不使用）。
 */
export interface ActorIndexRecord {
  id: string;
  name: string;
  aliases: string[];
  blacklisted?: boolean;
  /** 收藏状态（与 ActorRecord 同口径）：缺省 = 已收藏；SW 快照仅在源记录存在该字段时序列化，内容侧一律 favorited !== false 判定。 */
  favorited?: boolean;
}

/** 演员分页搜索结果 */
export interface ActorPagedSearchResult {
  actors: ActorRecord[];
  total: number;
  page: number;                                       // 从 1 开始
  pageSize: number;
  hasMore: boolean;
}

/** 演员同步配置 —— 控制从 JavDB 同步演员数据的行为 */
export interface ActorSyncConfig {
  enabled?: boolean;
  maxRetries?: number;
  requestInterval?: number;                           // 请求间隔（秒），用于限速
  urls?: {
    collectionActors?: string;                        // 演员收藏列表页 URL
  };
  onProgress?: (progress: ActorSyncProgress) => void;
}

/** 演员同步进度 —— 通过 ActorSyncConfig.onProgress 回调传递 */
export interface ActorSyncProgress {
  stage: 'init' | 'pages' | 'details' | 'syncing' | 'complete' | 'error';
  current: number;
  total: number;
  percentage: number;
  message: string;                                    // UI 展示用的描述文本
  stats?: {
    currentPage: number;
    totalProcessed: number;
    newActors: number;
    updatedActors: number;
    skippedActors: number;
    currentPageActors?: number;
    currentPageProgress?: number;
    currentPageTotal?: number;
  };
  errors?: string[];
}

/** 演员同步结果 —— 同步完成后的汇总 */
export interface ActorSyncResult {
  success: boolean;
  syncedCount: number;
  newActors: number;
  updatedActors: number;
  skippedCount: number;
  errorCount?: number;
  errors: string[];
  duration: number;                                   // 同步耗时（毫秒）
}

// ============================================================
// 清单相关类型
// ============================================================

/** 清单记录 */
export interface ListRecord {
  id: string;
  name: string;
  type: 'mine' | 'favorite' | 'local' | 'series' | 'label' | 'maker' | 'director';
  source: 'javdb' | 'local';                          // 'javdb'=JavDB同步, 'local'=扩展内手动创建
  externalId?: string;                                // 同步后的真实 JavDB 标识
  moviesCount?: number;
  clickedCount?: number;
  url?: string;
  createdAt: number;
  updatedAt: number;
  deletedAt?: number;                                 // 软删时间（10-25：云同步墓碑，对齐 VideoRecord/ActorRecord）
}

// ============================================================
// 视频记录相关类型
// ============================================================

export type LogLevel = 'OFF' | 'ERROR' | 'WARN' | 'INFO' | 'DEBUG';

export interface LogEntry {
  timestamp: string;
  level: Exclude<LogLevel, 'OFF'>;
  message: string;
  data?: any;
}

/** 视频状态类型 */
export type VideoStatus = 'viewed' | 'browsed' | 'want' | 'untracked';

/**
 * 媒体源类型 wire 值（与客户端 SourceType.kt 对齐；仅收录拓展实际会产出的子集）。
 * 进存储/同步 payload 的值必须是 wire 原文。
 * - emby/jellyfin：与 EmbyServerType 逐字一致
 * - m115drive：拓展内部 drive115 的 wire 落值
 */
export type VideoRecordSourceWire = 'emby' | 'jellyfin' | 'm115drive';

/** 视频记录 —— IndexedDB `videos` 表的核心数据结构 */
export interface VideoRecord {
  id: string;
  title: string;
  status: VideoStatus;
  tags?: string[];
  createdAt: number;
  updatedAt: number;
  deletedAt?: number;                                 // 软删除时间戳，null/undefined = 正常
  releaseDate?: string;
  javdbUrl?: string;
  javdbImage?: string;
  coverImage?: string;
  actors?: string[];                                  // 演员名称列表（非 ID）
  genres?: string[];
  rating?: number;                                    // JavDB 评分
  notes?: string;
  manuallyEditedFields?: string[];                    // 同步时保护的字段
  // --- 扩展字段（从详情页抓取） ---
  videoCode?: string;                                 // 番号
  duration?: number;                                  // 时长（分钟）
  director?: string;
  directorUrl?: string;
  maker?: string;
  makerUrl?: string;
  publisher?: string;
  publisherUrl?: string;
  series?: string;
  seriesUrl?: string;
  ratingCount?: number;
  wantToWatchCount?: number;
  watchedCount?: number;
  categories?: string[];
  userRating?: number;                                // 用户自定义评分
  userNotes?: string;
  userTags?: string[];                                // 扩展内用户自定义标签
  isFavorite?: boolean;
  favoriteIndexed?: number;
  listIds?: string[];                                 // 所属清单 ID 列表
  favoritedAt?: number;                               // 收藏时间戳
  /** 下载标记时间戳（详情页四状态按钮「已下载」写入；缺=未下载，与 favoritedAt 同族）。 */
  downloadedAt?: number;
  /** 媒体源类型（wire 值）；仅观看/播放事件源可知时写入，源未知省略，禁猜默认 */
  sourceType?: VideoRecordSourceWire;
  /** 提供方侧唯一 id（emby/jellyfin itemId、115 源级 id）；与 sourceType 成对出现 */
  sourceId?: string;
  /** 播放进度位置（毫秒）；客户端播放进度心跳写入，缺=无进度，零回补（追加派单 10-08） */
  positionMs?: number;
  /** 播放内容总时长（毫秒）；与上方 duration（分钟，详情页元数据）语义不同 */
  durationMs?: number;
  /** 观映完成标记；客户端「观映完成」映射协议既有 status='viewed'（无 'watched'，追加派单 10-08） */
  completed?: boolean;
  /**
   * 派生媒体态人工钉住（10-27-records-derived-state-pin）：
   * true=钉住(强制命中) / false=强制关(索引命中也不计) / 缺=未钉住(回落派生判定)。
   * inLibrary 与 realWatched 两维独立；旧记录无本字段=行为零变化（零回补）。
   */
  mediaStateOverrides?: { inLibrary?: boolean; realWatched?: boolean };
  enhancedData?: { coverImage?: string; [key: string]: any };
}

/** 内容脚本按当前页面读取的轻量记录摘要。 */
export interface ViewedStatusSummary {
  id: string;
  status: VideoStatus;
  isFavorite?: boolean;
  mediaStateOverrides?: VideoRecord['mediaStateOverrides'];
}

/** 旧版视频记录格式（兼容迁移用） */
export interface OldVideoRecord extends Partial<VideoRecord> {
  id?: string;
  code?: string;
  [key: string]: any;
}

// ============================================================
// 扩展设置相关类型
// ============================================================

/** JavDB 页面外观包设置。 */
export interface SiteAppearanceSettings {
  enabled: boolean;
  listCards: boolean;
  detailAndRelated: boolean;
  magnetList: boolean;
  previewImages: boolean;
  autoExpandReplaceTip: boolean;
}

/** 去除原站广告设置（独立增强功能，与磁力搜索解耦）。 */
export interface SiteAdRemovalSettings {
  /** 主开关：隐藏原站推广位（.moj-content 等）。默认开。 */
  enabled: boolean;
  /** 移除「官方App / JavDB公告(Telegram)」推广按钮。默认开（保持历史 always-on 行为）。 */
  removePromoButtons: boolean;
  /** 额外广告位：.sub-header 顶部广告栏 / .app-desktop-banner 桌面App推广位。默认关。 */
  removeExtraAds: boolean;
  /**
   * MissAV 广告网络域名拦截清单（仅 MissAV 站生效，换皮域名轮换时由用户更新）。
   * 未设置 = 内置默认清单；显式空数组 = 关闭域级拦截（保留结构性 widget 底线选择器）。
   */
  missavAdDomains?: string[];
}

/** 扩展设置（占位类型，实际定义在各个模块中） */
export interface ExtensionSettings {
  [key: string]: any;
}

export type {
  WebDAVClientProfile,
  WebDAVConfig,
  WebDAVKnownDevice,
  WebDAVKnownDeviceSource,
  WebDAVKnownDeviceView,
  WebDAVUploadIndex,
  WebDAVUploadIndexItem,
} from '../features/webdavSync/domain/types';

// ============================================================
// 内容过滤相关类型
// ============================================================

/** 关键字过滤规则 —— 用于页面内容的自动过滤/高亮/模糊 */
export interface KeywordFilterRule {
  id: string;
  name: string;
  keyword: string;
  isRegex: boolean;
  caseSensitive: boolean;
  action: 'hide' | 'highlight' | 'blur' | 'mark';
  enabled: boolean;
  fields: ('title' | 'actor' | 'studio' | 'genre' | 'tag' | 'video-id' | 'video-code' | 'release-date')[];
  style?: {
    backgroundColor?: string;
    color?: string;
    border?: string;
    opacity?: number;
    filter?: string;
  };
  message?: string;
  releaseDateRange?: {                                // 发行日期范围过滤
    enabled: boolean;
    comparison?: 'between' | 'before' | 'after' | 'exact';
    startDate?: string;                               // YYYY-MM-DD，between/after 用
    endDate?: string;                                 // YYYY-MM-DD，between/before 用
    exactDate?: string;                               // YYYY-MM-DD，exact 用
    /** 相对今天：仅 before/after 生效；目标日期 = 今天往前推 amount 个 unit，每天动态计算 */
    relative?: {
      amount: number;                                 // 正整数
      unit: 'day' | 'month' | 'year';
    };
  };
}

/** 内容过滤的站点 DOM 形态声明：选择器知识留在适配器声明面，引擎主干不硬编码站点分支。 */
export interface ContentFilterSiteProfile {
  /** isVideoItem hasLink 判据追加的 href 子串集合（站点详情链接形态）。 */
  detailLinkIncludes?: string[];
  /** 标题提取优先选择器（元素 title 属性或文本，命中即短路内置链）。 */
  titleSelectors?: string[];
  /** 番号提取优先选择器（元素文本）。 */
  codeSelectors?: string[];
  /** 详情页判据追加的容器选择器（任一命中即视为详情页）。 */
  detailPageSelectors?: string[];
}

/** 内容过滤配置 */
export interface ContentFilterConfig {
  enabled: boolean;
  showFilteredCount: boolean;
  keywordRules: KeywordFilterRule[];
  /** 站点适配层注入的 DOM 形态；缺省时保持 JavDB 内置提取语义。 */
  siteProfile?: ContentFilterSiteProfile;
}

// ============================================================
// 用户资料相关类型
// ============================================================

/** 用户资料 —— 从 JavDB 页面解析的登录用户信息 */
export interface UserProfile {
  email: string;
  username: string;
  userType: string;
  isLoggedIn: boolean;
  lastUpdated: number;
  serverStats?: {
    wantCount: number;
    watchedCount: number;
    lastSyncTime: number;
  };
}

// ============================================================
// 新作品相关类型（演员新作监控功能）
// ============================================================

/** 演员订阅 —— 关注某演员以监控其新作品 */
export interface ActorSubscription {
  actorId: string;
  actorName: string;
  avatarUrl?: string;
  subscribedAt: number;
  lastCheckTime?: number;
  enabled: boolean;
}

/** 云扫描子配置（10-19 线 2：由云端服务器代扫订阅演员新作；缺省 = 未启用不上行） */
export interface CloudScanConfig {
  enabled: boolean;
  /** 每批处理的订阅数量（1-50，缺省 20） */
  batchSize: number;
  /** 两轮扫描间隔，分钟（60-1440，缺省 60） */
  intervalMinutes: number;
}

/** 新作品监控全局配置 */
export interface NewWorksGlobalConfig {
  checkInterval: number;                              // 检查间隔（毫秒）
  requestInterval: number;                            // 请求间隔（毫秒），用于限速
  autoCheckEnabled?: boolean;
  concurrency?: number;                               // 并发请求数
  showActorPageScanButton?: boolean;
  filters: {
    excludeViewed: boolean;
    excludeBrowsed: boolean;
    excludeWant: boolean;
    dateRange: number;                                // 筛选最近 N 天内的作品
    categoryFilters?: string[];                       // 类别白名单（勾选=只扫这些；空=不限制）
    categoryBlackFilters?: string[];                  // 类别黑名单（入库前剔除；P3）
    excludeAR?: boolean;                              // 排除 VR/AR 类
    applyContentFilter?: boolean;                     // 是否应用内容过滤规则
  };
  maxWorksPerCheck: number;
  autoCleanup: boolean;
  cleanupDays: number;                                // 自动清理 N 天前的记录
  lastGlobalCheck?: number;
  /** 云扫描（10-19 线 2：写 new_works_config.cloudScan；缺失=未配置，读侧归一为 关/20/60） */
  cloudScan?: CloudScanConfig;
}

/** 新作品记录 */
export interface NewWorkRecord {
  id: string;
  actorId: string;
  actorName: string;
  title: string;
  releaseDate?: string;
  javdbUrl: string;
  /** 规范化链接：站点 id（如 javdb）。新写入的记录与云端扫描都会带，旧记录只有 javdbUrl */
  siteId?: string;
  /** 规范化链接：站内路径（含查询串，如 /v/AbC123）。与 siteId 配套，换线路时按当前线路重拼 */
  sitePath?: string;
  coverImage?: string;
  tags: string[];
  discoveredAt: number;                               // 发现时间戳
  isRead: boolean;
  status?: 'new' | 'viewed' | 'browsed' | 'want';
  /** 记录来源（10-19 线 2：C3 云扫描记录 ='cloud-scan'；本地扫描缺省不写） */
  sourceType?: string;
}

/** 新作品统计摘要 */
export interface NewWorksStats {
  totalSubscriptions: number;
  activeSubscriptions: number;
  totalNewWorks: number;
  unreadWorks: number;
  todayDiscovered: number;
  lastCheckTime?: number;
}

/** 新作品搜索结果（分页） */
export interface NewWorksSearchResult {
  works: NewWorkRecord[];
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
  stats: NewWorksStats;
}

/** 采集结果 */
export interface CollectionResult {
  discovered: number;
  errors: string[];
}

/** 手动检查结果 */
export interface ManualCheckResult {
  discovered: number;
  errors: string[];
}

// ============================================================
// 导出其他类型模块
// ============================================================

export * from './ai';
export * from './insights';
export * from './privacy';
