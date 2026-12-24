/**
 * 数据同步配置模块
 *
 * 同步类型的中文名只有一个出处：本文件的 `SYNC_OPTIONS[].title`。
 * 同步记录那一行（`dashboard/dataSync/index.ts` 的 makeRunRecorder → 记录行）、
 * 日志、进行中提示、`SyncManagerFactory.getSyncTypeDisplayName` 全部读这一份，
 * 执行点不许各自再写一张「类型 → 名字」表。防复发锁：
 * `tests/regression/syncTypeNameSingleSource.test.ts`。
 */

// 同步类型
export type SyncType = 'all' | 'viewed' | 'want' | 'actors' | 'actors-gender' | 'lists' | 'series' | 'labels' | 'makers' | 'directors';

// 同步模式（用于已观看、想看和演员同步）
export type SyncMode = 'full' | 'incremental' | 'basic' | 'gender' | 'force';

// 同步模式配置
export interface SyncModeOption {
    mode: SyncMode;
    title: string;
    description: string;
    icon: string;
}

// 同步选项配置
export interface SyncOption {
    type: SyncType;
    /**
     * 界面显示名。这是同步类型中文名的唯一出处：
     * 同步记录行、日志、提示都读它，不要再在别处按 type 写第二个 switch。
     */
    title: string;
}

// 同步配置
export interface SyncConfig {
    batchSize: number; // 批量同步大小
    retryCount: number; // 重试次数
    retryDelay: number; // 重试延迟（毫秒）
    timeout: number; // 超时时间（毫秒）
    mode?: SyncMode; // 同步模式（可选）
    incrementalTolerance?: number; // 增量同步容忍度（遇到已存在记录后还要同步的数量）
    resumeFromProgress?: boolean; // 是否从上次进度继续
    // 这一趟断点归哪条流程保管：普通同步就是同步类型，'all' 的已观看/想看两段共用 'all'
    flowType?: SyncType;
    // 这一趟运行开始的时刻（Unix 毫秒），断点与同步记录共用同一趟的编号
    runStartedAt?: number;
}

// 同步进度保存接口
export interface SavedSyncProgress {
    type: SyncType;
    userEmail: string;
    currentPage: number;
    currentVideoIndex: number;
    totalPages: number;
    videoCount: number;
    syncedCount: number;
    errorCount: number;
    newRecords: number;
    updatedRecords: number;
    timestamp: number;
    mode: SyncMode;
    // 清单同步专用字段
    currentListIndex?: number; // 当前处理到第几个清单
    currentListId?: string; // 当前清单ID
    totalLists?: number; // 总清单数
    // 断点归属：未写时按 type 处理（兼容旧数据）
    flowType?: SyncType;
    // 全部同步当前跑到哪一段：'viewed' | 'want'
    stage?: 'viewed' | 'want';
    // running = 这一趟还在跑（靠心跳判断页面是否已关掉）；interrupted = 已停下，断点留着等续传
    status?: 'running' | 'interrupted';
    // 这一趟开始时刻（Unix 毫秒），用于把中断记录与续传对齐
    runStartedAt?: number;
    // 最近一次心跳时刻（Unix 毫秒）；页面关掉后心跳停在这里
    heartbeatAt?: number;
    // 中断原因代码与一句可读原因
    reasonCode?: 'page_closed' | 'cloudflare' | 'network' | 'cancelled' | 'failed' | 'unknown';
    reason?: string;
    // 这一趟的中断已经记进同步记录的时刻（Unix 毫秒），避免下次打开再记一条
    interruptionRecordedAt?: number;
}

// 默认同步配置
export const DEFAULT_SYNC_CONFIG: SyncConfig = {
    batchSize: 50,
    retryCount: 3,
    retryDelay: 1000,
    timeout: 30000,
    mode: 'full',
    incrementalTolerance: 20
};

/**
 * 同步类型词表 + 各自的中文名。全仓唯一一份：
 * `SyncManagerFactory.getSyncTypeDisplayName` 与本文件的 `getSyncTypeDisplayName`
 * 都从这里取，两者取值必须永远相等（锁在 syncTypeNameSingleSource.test.ts）。
 * 顺序 = 同步记录/菜单里的既有顺序，改动等同改名，要一并改锁。
 */
export const SYNC_OPTIONS: SyncOption[] = [
    {
        type: 'all',
        // 12-08：这一项以前叫「同步全部」。同步记录里顶排还有一条云端那趟，
        // 两个「全部」挨在一起，用户分不清哪一条是拉账号、哪一条是跟云端比——
        // 这一趟做的是把账号里的已观看与想看取回来，名字就说这两份名单。
        title: '已观看+想看'
    },
    { type: 'viewed', title: '已观看' },
    { type: 'want', title: '想看' },
    { type: 'actors', title: '演员' },
    { type: 'lists', title: '清单' },
    { type: 'series', title: '系列' },
    { type: 'labels', title: '番号' },
    { type: 'makers', title: '片商' },
    { type: 'directors', title: '導演' }
];

// 同步模式选项配置
export const SYNC_MODE_OPTIONS: SyncModeOption[] = [
    {
        mode: 'full',
        title: '全量同步',
        description: '同步所有已观看视频（不管本地是否已存在）',
        icon: 'fas fa-sync-alt'
    },
    {
        mode: 'incremental',
        title: '同步缺失',
        description: '只同步缺失的视频（遇到已存在记录时停止）',
        icon: 'fas fa-plus-circle'
    }
];

/**
 * 获取同步配置
 */
export function getSyncConfig(overrides?: Partial<SyncConfig>): SyncConfig {
    return {
        ...DEFAULT_SYNC_CONFIG,
        ...overrides
    };
}

/**
 * 获取同步模式显示名称
 */
export function getSyncModeDisplayName(mode: SyncMode): string {
    const option = SYNC_MODE_OPTIONS.find(opt => opt.mode === mode);
    return option?.title || mode;
}

/**
 * 检查是否支持同步类型。
 * 判据只认词表：以前这里另抄了一份 switch，和 SYNC_OPTIONS 迟早对不上。
 * 'actors-gender' 是历史遗留类型（没有管理器，工厂取到会抛），词表里没有它，单独放行。
 */
export function isSyncTypeSupported(type: SyncType): boolean {
    return type === 'actors-gender' || SYNC_OPTIONS.some(opt => opt.type === type);
}

/**
 * 获取同步类型的显示名称。同步类型中文名的唯一取值函数
 * （SyncManagerFactory.getSyncTypeDisplayName 是它的门面，不另存一份名字）。
 * 词表里没有的类型（如 'actors-gender'）原样返回类型串，与历史行为一致。
 */
export function getSyncTypeDisplayName(type: SyncType): string {
    const option = SYNC_OPTIONS.find(opt => opt.type === type);
    return option?.title || type;
}

/**
 * 验证同步类型是否有效（= 词表里有、且不等于遗留的 'actors-gender'）。
 * 同样只认词表，不再抄第三份类型数组。
 */
export function isValidSyncType(type: string): type is SyncType {
    return SYNC_OPTIONS.some(opt => opt.type === type);
}
