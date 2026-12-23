/**
 * 同步进度管理模块
 *
 * 断点按「用户 + 流程（all 的已观看/想看共用 all，带阶段）」分开存，跑完哪条只清哪条。
 * 旧版本只有一个 `sync_progress` 键：继续读它（旧数据、已种下的测试数据都能续传），
 * 但新写入只进新键，旧键在清掉对应流程时一起清。
 */

import { getValue, setValue } from '../../utils/storage';
import { logAsync } from '../logger';
import { recordSyncRun } from '../../platform/storage/syncHistory';
import { getSyncTypeDisplayName } from '../config/syncConfig';
import type { SavedSyncProgress, SyncType } from '../config/syncConfig';

/** 旧版本的单键进度：只读兜底，新写入不再用它 */
export const LEGACY_PROGRESS_KEY = 'sync_progress';
/** 新结构：一个对象，键是「邮箱::流程类型」 */
export const PROGRESS_ENTRIES_KEY = 'sync_progress_v2';

/** 运行中心跳间隔：页面关掉后心跳就停在这里 */
export const HEARTBEAT_INTERVAL_MS = 10_000;
/** 心跳超过这么久没更新，就按「那一趟已经不在了」处理 */
export const HEARTBEAT_STALE_MS = 25_000;
/** 断点最多留 24 小时 */
export const PROGRESS_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** 全部同步当前阶段的中文名 */
const STAGE_LABELS: Readonly<Record<'viewed' | 'want', string>> = {
    viewed: '已观看',
    want: '想看',
};

type ProgressMap = Record<string, SavedSyncProgress>;

function flowOf(progress: SavedSyncProgress): SyncType {
    return progress.flowType ?? progress.type;
}

function entryKey(userEmail: string, flowType: SyncType): string {
    return `${userEmail}::${flowType}`;
}

function lastTouchedAt(progress: SavedSyncProgress): number {
    const candidates = [progress.heartbeatAt, progress.timestamp].filter(
        (value): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0
    );
    return candidates.length > 0 ? Math.max(...candidates) : 0;
}

async function readProgressMap(): Promise<ProgressMap> {
    const raw = await getValue<unknown>(PROGRESS_ENTRIES_KEY, {});
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return {};
    }
    const out: ProgressMap = {};
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
        if (value && typeof value === 'object' && !Array.isArray(value)) {
            out[key] = value as SavedSyncProgress;
        }
    }
    return out;
}

let writeQueue: Promise<unknown> = Promise.resolve();

/** 串行读改写：每处理一条视频都落盘，不能后写的那次拿旧表覆盖别的流程 */
function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = writeQueue.then(task, task);
    writeQueue = next.catch(() => undefined);
    return next;
}

/** 等已经排上的断点写入都走完（续传弹窗与同步记录读取前用） */
export async function waitForProgressWrites(): Promise<void> {
    await writeQueue;
}

/**
 * 保存同步进度
 *
 * 心跳与状态在这里统一盖上：调用方只给进度数字，不用自己记时间。
 */
export async function saveSyncProgress(progress: SavedSyncProgress): Promise<void> {
    const flowType = flowOf(progress);
    const now = Date.now();
    try {
        await enqueue(async () => {
            const map = await readProgressMap();
            const key = entryKey(progress.userEmail, flowType);
            const previous = map[key];
            const next: SavedSyncProgress = {
                ...previous,
                ...progress,
                flowType,
                stage: flowType === 'all'
                    ? (progress.stage ?? previous?.stage ?? (progress.type === 'want' || progress.type === 'viewed' ? progress.type : 'viewed'))
                    : undefined,
                status: progress.status ?? previous?.status ?? 'running',
                runStartedAt: progress.runStartedAt ?? previous?.runStartedAt ?? now,
                heartbeatAt: progress.heartbeatAt ?? now,
                timestamp: progress.timestamp ?? now,
                // 原因与「已记过中断」只属于上一次停下；新进度写上来就清掉，免得这一趟再中断时被误判成已记过
                reasonCode: progress.reasonCode,
                reason: progress.reason,
                interruptionRecordedAt: progress.interruptionRecordedAt,
            };
            map[key] = next;
            await setValue(PROGRESS_ENTRIES_KEY, map);
        });
    } catch (error: unknown) {
        logAsync('ERROR', '保存同步进度失败', { error: error instanceof Error ? error.message : String(error) });
    }
}

/**
 * 取某一条流程的断点。
 *
 * `type` 是这一趟要跑的阶段（all 里是 'viewed' / 'want'），`flowType` 是断点归属的流程；
 * 不传 flowType 时两者相同（兼容旧调用）。旧单键里的进度只在单类型流程下兜底读取。
 */
export async function getSavedSyncProgress(
    type: SyncType,
    userEmail: string,
    flowType?: SyncType
): Promise<SavedSyncProgress | null> {
    const flow = flowType ?? type;
    try {
        const map = await readProgressMap();
        let entry = map[entryKey(userEmail, flow)] ?? null;

        if (!entry && flow !== 'all') {
            const legacy = await getValue<SavedSyncProgress | null>(LEGACY_PROGRESS_KEY, null);
            if (legacy && legacy.type === type && legacy.userEmail === userEmail) {
                entry = { ...legacy, flowType: flow };
            }
        }
        if (!entry) {
            return null;
        }
        if (flow === 'all') {
            const stage = entry.stage ?? (entry.type === 'viewed' || entry.type === 'want' ? entry.type : null);
            if (stage !== type) {
                return null;
            }
            entry = { ...entry, stage };
        }
        if (!Number.isFinite(entry.currentPage) || entry.currentPage < 1) {
            entry = { ...entry, currentPage: 1 };
        }
        const age = Date.now() - lastTouchedAt(entry);
        if (age > PROGRESS_MAX_AGE_MS) {
            logAsync('INFO', '同步进度已过期，将被清除', {
                flowType: flow,
                ageMinutes: Math.round(age / 1000 / 60),
            });
            await clearSyncProgress(flow, userEmail);
            return null;
        }
        logAsync('INFO', '找到保存的同步进度', {
            flowType: flow,
            stage: entry.stage,
            page: entry.currentPage,
            videoIndex: entry.currentVideoIndex,
            synced: entry.syncedCount,
            ageMinutes: Math.round(age / 1000 / 60),
        });
        return entry;
    } catch (error: unknown) {
        logAsync('ERROR', '获取同步进度失败', { error: error instanceof Error ? error.message : String(error) });
        return null;
    }
}

/** 取「已观看+想看」这条流程的断点（不区分当前停在哪一段） */
export async function getAllFlowProgress(userEmail: string): Promise<SavedSyncProgress | null> {
    try {
        const map = await readProgressMap();
        const entry = map[entryKey(userEmail, 'all')] ?? null;
        if (!entry) return null;
        const age = Date.now() - lastTouchedAt(entry);
        if (age > PROGRESS_MAX_AGE_MS) {
            await clearSyncProgress('all', userEmail);
            return null;
        }
        return entry;
    } catch {
        return null;
    }
}

/**
 * 清除某一条流程的断点；两条都传时只清它自己，另一条流程（或另一个用户）的断点不动。
 * 两个都不传时按旧行为清空全部（旧调用点已逐一改为传流程）。
 */
export async function clearSyncProgress(flowType?: SyncType, userEmail?: string): Promise<void> {
    try {
        await enqueue(async () => {
            if (flowType && userEmail) {
                const map = await readProgressMap();
                delete map[entryKey(userEmail, flowType)];
                await setValue(PROGRESS_ENTRIES_KEY, map);
                const legacy = await getValue<SavedSyncProgress | null>(LEGACY_PROGRESS_KEY, null);
                if (legacy && flowOf(legacy) === flowType && legacy.userEmail === userEmail) {
                    await setValue(LEGACY_PROGRESS_KEY, null);
                }
            } else {
                await setValue(PROGRESS_ENTRIES_KEY, {});
                await setValue(LEGACY_PROGRESS_KEY, null);
            }
        });
        logAsync('INFO', '同步进度已清除', { flowType: flowType ?? 'all-flows' });
    } catch (error: unknown) {
        logAsync('ERROR', '清除同步进度失败', { error: error instanceof Error ? error.message : String(error) });
    }
}

/** 检查是否有未完成的同步 */
export async function hasUnfinishedSync(type: SyncType, userEmail: string): Promise<boolean> {
    const progress = await getSavedSyncProgress(type, userEmail);
    return progress !== null;
}

/**
 * 一趟同步开始时立下「正在跑」的标记，并记下这一趟的编号。
 * 续传时保留原有断点数字，只把心跳、状态与开始时刻换成这一趟的。
 */
export async function beginSyncProgressSession(input: {
    flowType: SyncType;
    userEmail: string;
    stage?: 'viewed' | 'want';
    mode: SavedSyncProgress['mode'];
}): Promise<SavedSyncProgress> {
    const now = Date.now();
    const flowType = input.flowType;
    const stage = flowType === 'all' ? (input.stage ?? 'viewed') : undefined;
    const result = await enqueue(async () => {
        const map = await readProgressMap();
        const key = entryKey(input.userEmail, flowType);
        let previous = map[key];
        // 旧单键里的断点（单类型流程）也要能续上：新键里还没有时按旧键接着走，不能在开始时把页码冲掉
        if (!previous && flowType !== 'all') {
            const legacy = await getValue<SavedSyncProgress | null>(LEGACY_PROGRESS_KEY, null);
            if (legacy && legacy.type === flowType && legacy.userEmail === input.userEmail) {
                previous = { ...legacy, flowType };
            }
        }
        // 已观看+想看：续传停在想看阶段时保留它的页内进度，其余情况从当前阶段开头算
        const keepPrevious = previous !== undefined
            && (flowType !== 'all' || previous.stage === stage);
        const base: SavedSyncProgress = keepPrevious && previous
            ? { ...previous }
            : {
                type: stage === 'want' ? 'want' : (flowType === 'all' ? 'viewed' : flowType),
                userEmail: input.userEmail,
                currentPage: 1,
                currentVideoIndex: 0,
                totalPages: 0,
                videoCount: 0,
                syncedCount: 0,
                errorCount: 0,
                newRecords: 0,
                updatedRecords: 0,
                timestamp: now,
                mode: input.mode,
                flowType,
                stage,
            };
        const next: SavedSyncProgress = {
            ...base,
            type: flowType === 'all' ? (stage === 'want' ? 'want' : 'viewed') : flowType,
            flowType,
            stage,
            status: 'running',
            runStartedAt: now,
            heartbeatAt: now,
            timestamp: now,
            mode: input.mode,
            reasonCode: undefined,
            reason: undefined,
            interruptionRecordedAt: undefined,
        };
        map[key] = next;
        await setValue(PROGRESS_ENTRIES_KEY, map);
        return next;
    });
    return result;
}

/** 心跳：只把正在跑的断点时间往前推 */
export async function touchSyncHeartbeat(flowType: SyncType, userEmail: string): Promise<void> {
    try {
        await enqueue(async () => {
            const map = await readProgressMap();
            const key = entryKey(userEmail, flowType);
            const entry = map[key];
            if (!entry || entry.status !== 'running') return;
            map[key] = { ...entry, heartbeatAt: Date.now() };
            await setValue(PROGRESS_ENTRIES_KEY, map);
        });
    } catch {
        // 心跳失败不影响同步
    }
}

/**
 * 这一趟已经收尾（成功/失败/取消/人机验证），把断点标成已停下并写明已记过中断记录，
 * 之后下次打开页面不会把同一趟再记一条。
 */
export async function markSyncSessionStopped(flowType: SyncType, userEmail: string): Promise<void> {
    try {
        await enqueue(async () => {
            const map = await readProgressMap();
            const key = entryKey(userEmail, flowType);
            const entry = map[key];
            if (!entry || entry.status !== 'running') return;
            const now = Date.now();
            map[key] = { ...entry, status: 'interrupted', heartbeatAt: now, interruptionRecordedAt: now };
            await setValue(PROGRESS_ENTRIES_KEY, map);
        });
    } catch {
        // 标记失败时，下次打开最多补记一条中断记录，不影响同步本身
    }
}

/** 中断原因 → 给人看的一句话 */
function interruptionMessage(reasonCode: NonNullable<SavedSyncProgress['reasonCode']>): string {
    switch (reasonCode) {
        case 'cloudflare':
            return 'Cloudflare 人机验证没有完成，同步已暂停';
        case 'network':
            return '网络中断，同步没有跑完';
        case 'cancelled':
            return '同步被手动取消';
        case 'failed':
            return '同步出错，中途停止';
        case 'page_closed':
            return '控制台页面关闭或刷新，同步中途停止';
        default:
            return '同步中途停止';
    }
}

/**
 * 把「上次没来得及收尾」的一趟补记进同步记录，并把断点标成已停下。
 *
 * 跑着的时候每 10 秒写一次心跳，页面被关掉/刷新后心跳不再前进；
 * 下次打开控制台页面时发现心跳已经停了足够久，就补记一条「中途中断」，
 * 同时在断点上写 interruptionRecordedAt，重复调用不会叠第二条。
 */
export async function reconcileInterruptedSync(now: number = Date.now()): Promise<number> {
    let claimed: SavedSyncProgress[] = [];
    try {
        claimed = await enqueue(async () => {
            const map = await readProgressMap();
            const found: SavedSyncProgress[] = [];
            let changed = false;
            for (const [key, entry] of Object.entries(map)) {
                if (entry.status !== 'running') continue;
                const touchedAt = entry.heartbeatAt ?? entry.timestamp ?? 0;
                if (now - touchedAt < HEARTBEAT_STALE_MS) continue;
                if (entry.interruptionRecordedAt) continue;
                const updated: SavedSyncProgress = {
                    ...entry,
                    status: 'interrupted',
                    reasonCode: 'page_closed',
                    reason: interruptionMessage('page_closed'),
                    interruptionRecordedAt: now,
                };
                map[key] = updated;
                found.push(updated);
                changed = true;
            }
            if (changed) {
                await setValue(PROGRESS_ENTRIES_KEY, map);
            }
            return found;
        });
    } catch {
        return 0;
    }

    for (const entry of claimed) {
        const flowType = flowOf(entry);
        const stageLabel = flowType === 'all' && entry.stage
            ? STAGE_LABELS[entry.stage]
            : null;
        const label = `JavDB · ${getSyncTypeDisplayName(flowType)}`;
        const totalPages = entry.totalPages > 0 ? entry.totalPages : null;
        const startedAt = entry.runStartedAt ?? entry.timestamp;
        const finishedAt = Math.max(startedAt, entry.heartbeatAt ?? startedAt);
        await recordSyncRun({
            kind: 'records',
            siteId: 'javdb',
            label,
            startedAt,
            finishedAt,
            outcome: 'interrupted',
            message: entry.reason || interruptionMessage('page_closed'),
            syncedCount: entry.syncedCount,
            errorCount: entry.errorCount,
            progressPercent: totalPages ? Math.min(100, Math.round((entry.currentPage / totalPages) * 100)) : null,
            lastPage: entry.currentPage,
            totalPages,
            stageName: stageLabel ?? label,
        });
        logAsync('WARN', '同步中断已补记', {
            flowType,
            stage: stageLabel,
            page: entry.currentPage,
            totalPages,
            reasonCode: entry.reasonCode ?? 'page_closed',
        });
    }
    return claimed.length;
}

/** 全部同步阶段的中文名 */
export function getSyncStageLabel(stage: 'viewed' | 'want' | undefined): string | null {
    return stage ? STAGE_LABELS[stage] : null;
}

/** 断点上那句「流程 · 阶段」的说明 */
export function describeSyncFlow(progress: SavedSyncProgress): { flowLabel: string; stageLabel: string | null } {
    const flowType = flowOf(progress);
    const flowLabel = getSyncTypeDisplayName(flowType);
    const stageLabel = flowType === 'all' && progress.stage ? STAGE_LABELS[progress.stage] : null;
    return { flowLabel, stageLabel };
}
