/** @description 磁力搜索领域类型定义 */

/** 单条磁力搜索结果 */
export interface MagnetResult {
  name: string;                                       // 资源名称
  magnet: string;                                     // 磁力链接（仅 ed2k 条目可为空串）
  ed2k?: string;                                      // ed2k 下载链接（JavDB/Sukebei 源站提供时填充）
  size: string;                                       // 文件大小（人类可读，如 "1.2GB"）
  sizeBytes: number;                                  // 文件大小（字节）
  date: string;                                       // 发布日期
  seeders?: number;                                   // 做种数（越高下载越快）
  leechers?: number;                                  // 下载数
  source: string;                                     // 来源站点标识
  sources?: string[];                                 // 多源合并时的来源列表
  quality?: string;                                   // 画质标签
  hasSubtitle: boolean;                               // 是否有字幕
  fileCount?: number;                                 // 文件数（源站 meta 给出时）
}

/** 磁力结果排序策略 */
export type MagnetSortMode = 'default' | 'quality' | 'seeders' | 'size' | 'date' | 'subtitle';

/** 磁力源标识 */
export type MagnetSourceKey =
  | 'sukebei'
  | 'btdig'
  | 'btsow'
  | 'torrentz2'
  | 'javbus'
  | 'u9a9'
  | 'sokitty'
  | 'btsearch';
/** 单个磁力源的搜索状态 */
export type MagnetSourceSearchState = 'idle' | 'searching' | 'success' | 'failed';

/** 磁力搜索配置 */
export interface MagnetSearchConfig {
  enabled: boolean;
  showInlineResults: boolean;                         // 在页面内嵌显示结果
  showFloatingButton: boolean;                        // 显示悬浮搜索按钮
  autoSearch: boolean;                                // 进入详情页自动搜索
  sources: {                                          // 各源的启用状态
    sukebei: boolean;
    btdig: boolean;
    btsow: boolean;
    torrentz2: boolean;
    javbus: boolean;
    u9a9: boolean;                                    // U9A9（默认开启）
    sokitty: boolean;                                 // SoKitty（默认开启）
    btsearch: boolean;                                // BTSearch（域名恢复前默认关闭）
    custom: string[];                                 // 自定义源 URL 列表
  };
  maxResults: number;                                 // 最大结果数
  timeout: number;                                    // 单源超时时间（毫秒）
  sortMode?: MagnetSortMode;                          // 结果排序策略
}

/** 单个磁力源的运行时状态 */
export interface MagnetSourceRunState {
  status: MagnetSourceSearchState;
  resultCount?: number;
  error?: string;
}

/** 外部磁力搜索汇总结果 */
export interface MagnetExternalSearchResult {
  discoveredCount: number;                            // 发现总数
  duplicateCount: number;                             // 重复数
  uniqueResults: MagnetResult[];                      // 去重后的结果
  sourceStates: Partial<Record<MagnetSourceKey, MagnetSourceRunState>>;  // 各源状态
}

/** 磁力源开关配置（partial 版本用于兼容旧配置缺失的新键） */
export type MagnetSourceSettings = MagnetSearchConfig['sources'];

/** updateConfig / 构造器入参：sources 允许只传部分键，缺失键在管理器内按默认值合并 */
export type MagnetSearchConfigUpdate = Partial<Omit<MagnetSearchConfig, 'sources'>> & {
  sources?: Partial<MagnetSourceSettings>;
};
