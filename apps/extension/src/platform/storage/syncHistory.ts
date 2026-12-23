/**
 * @file syncHistory.ts
 * @description 数据同步的历史记录：一次同步跑完记一条，回答"什么时候、什么状态、进度到哪"
 * @module platform/storage
 *
 * 为什么单独一个键：日志表混着所有模块的日志、按总量 5000 条保留，同步那几行没有独立分类，
 * 会被别的模块挤掉；`siteLastSync` 只留"最近一次"，没有先后、状态与断点。
 * 这一张表只记同步这一件事，别的模块写不进来。
 *
 * 这个键属于本机运行态：换设备后这台机器并没有替这些站点跑过同步，所以不进云端、不进备份，
 * 与 `siteLastSync` 同一口径。写失败不影响同步本身。
 */
import { STORAGE_KEYS } from '../../utils/config';
import { getValue, setValue } from '../../utils/storage';

/** 一次同步是哪来的。 */
export type SyncRunKind =
  /** 某一站自己的动作（如 StripChat 关注页采集） */
  | 'site'
  /** JavDB 的已观看 / 想看拉取 */
  | 'records'
  /** 云端同步（上行 / 下行） */
  | 'cloud';

/** 这次跑成什么样。interrupted = 页面关闭/刷新等没来得及收尾的中断，下次打开时补记。 */
export type SyncRunOutcome = 'ok' | 'failed' | 'cancelled' | 'interrupted';

/** 一条同步记录。 */
export interface SyncRunRecord {
  /** 开始时刻 + 来源，用于排序与去重（一次运行只会写一条） */
  id: string;
  kind: SyncRunKind;
  /** 站点标识；不是单站动作时为 null */
  siteId: string | null;
  /** 给人看的名字（JavDB / StripChat / 云端同步） */
  label: string;
  startedAt: number;
  finishedAt: number;
  outcome: SyncRunOutcome;
  /** 流程本身给出的那句话，不在这里另写一套话术 */
  message: string;
  syncedCount: number;
  skippedCount: number;
  errorCount: number;
  /** 跑完是 100；中断时是断点位置；拿不到为 null */
  progressPercent: number | null;
  /** 断在第几页；拿不到为 null */
  lastPage: number | null;
  /** 断点所在阶段（如 已观看 / 想看）；单类型同步没有单独的阶段时为 null */
  stageName?: string | null;
  /** 断点一共有几页；拿不到为 null */
  totalPages?: number | null;
}

/**
 * 保留多少条。
 *
 * 这是一个数字取舍而不是需求：按每天同步四次算，200 条约合一年多，占用不到一百 KB。
 * 用户若要改，只改这一处。
 */
export const SYNC_HISTORY_LIMIT = 200;

/**
 * 一次运行要写进历史的东西。
 *
 * 来源、名字、开始时刻、结果这四样必须给（缺一条就没法回答"什么时候、哪一项、成没成"）；
 * 条数与断点拿不到就给不出，落账时按 0 / null 处理，不逼调用方编数。
 */
export type SyncRunDraft = Pick<SyncRunRecord, 'kind' | 'label' | 'startedAt' | 'outcome' | 'message'> & {
  finishedAt?: number;
  siteId?: string | null;
  syncedCount?: number;
  skippedCount?: number;
  errorCount?: number;
  progressPercent?: number | null;
  lastPage?: number | null;
  stageName?: string | null;
  totalPages?: number | null;
};

function toCount(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function toPercent(value: unknown): number | null {
  if (value == null) return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function toPage(value: unknown): number | null {
  if (value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
}

/** 存储内容不可信：坏记录整条丢掉，不修补、不猜。 */
export function normalizeSyncHistory(raw: unknown): SyncRunRecord[] {
  if (!Array.isArray(raw)) return [];
  const out: SyncRunRecord[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, unknown>;
    const startedAt = Number(entry.startedAt);
    const finishedAt = Number(entry.finishedAt);
    const kind = entry.kind;
    const outcome = entry.outcome;
    if (!Number.isFinite(startedAt) || startedAt <= 0) continue;
    if (!Number.isFinite(finishedAt) || finishedAt < startedAt) continue;
    if (kind !== 'site' && kind !== 'records' && kind !== 'cloud') continue;
    if (outcome !== 'ok' && outcome !== 'failed' && outcome !== 'cancelled' && outcome !== 'interrupted') continue;
    out.push({
      id: typeof entry.id === 'string' && entry.id ? entry.id : `${startedAt}-${kind}`,
      kind,
      siteId: typeof entry.siteId === 'string' && entry.siteId ? entry.siteId : null,
      label: typeof entry.label === 'string' && entry.label ? entry.label : (entry.siteId as string) || '同步',
      startedAt,
      finishedAt,
      outcome,
      message: typeof entry.message === 'string' ? entry.message : '',
      syncedCount: toCount(entry.syncedCount),
      skippedCount: toCount(entry.skippedCount),
      errorCount: toCount(entry.errorCount),
      progressPercent: toPercent(entry.progressPercent),
      lastPage: toPage(entry.lastPage),
      stageName: typeof entry.stageName === 'string' && entry.stageName ? entry.stageName : null,
      totalPages: toPage(entry.totalPages),
    });
  }
  return out.sort((a, b) => b.startedAt - a.startedAt);
}

/** 按保留条数裁掉最旧的。 */
export function capSyncHistory(records: readonly SyncRunRecord[], limit: number = SYNC_HISTORY_LIMIT): SyncRunRecord[] {
  const sorted = [...records].sort((a, b) => b.startedAt - a.startedAt);
  return sorted.slice(0, Math.max(1, Math.floor(limit)));
}

/** 读出全部记录（新的在前）；读失败按"没有记录"处理，不报错也不顶替。 */
export async function readSyncHistory(): Promise<SyncRunRecord[]> {
  try {
    return normalizeSyncHistory(await getValue<unknown>(STORAGE_KEYS.SYNC_HISTORY, []));
  } catch {
    return [];
  }
}

/**
 * 读改写串行队列：两次同步几乎不会同时结束，但结束时都要读一遍再写回，
 * 串起来就不会出现后写的那次把前一次覆盖掉。
 */
let writeQueue: Promise<unknown> = Promise.resolve();

function enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
  const next = writeQueue.then(task, task);
  writeQueue = next.catch(() => undefined);
  return next;
}

/**
 * 等一次"已经排上的写入写完"。
 *
 * 为什么要给界面用：记一条同步是排着队写的（见上面的 `enqueueWrite`），而记的那一头并没有
 * 等自己排上的那一笔写完，就把"这次同步跑完了 / 没跑成"的消息发了出去。页面一听到消息就重画，
 * 读到的是写入**之前**的那张表——刚跑失败的那条当场看不见，非要刷新一次页面才出现。
 * 所以规矩定在这一句：**记录先落地，页面再重画**。谁要画这张表，画之前先等一次（见
 * `dashboard/tabs/sync.ts` 的 `refreshView()`）。
 *
 * 三条边界：
 * - 只等"调用这一刻已经排上的"，不等后来新排的，也不排定时器反复试；
 * - 写完才算等到，写失败同样算等到（`recordSyncRun` 自己吞掉写失败，这里不许把错抛给界面）；
 * - 表里只放真写进去的记录，不许由界面临时插一行充数。
 */
export async function waitForSyncHistoryWrites(): Promise<void> {
  // `writeQueue` 的每一环都已经吞掉过错误，await 它只可能是"排上的都走完了"
  await writeQueue;
}

/** 记一次同步。只在流程真正结束的那一刻调用，界面渲染不写这里。 */
export async function recordSyncRun(draft: SyncRunDraft): Promise<SyncRunRecord> {
  const finishedAt = draft.finishedAt ?? Date.now();
  const record: SyncRunRecord = {
    id: `${draft.startedAt}-${draft.kind}-${draft.siteId ?? 'all'}`,
    kind: draft.kind,
    siteId: draft.siteId ?? null,
    label: draft.label,
    startedAt: draft.startedAt,
    finishedAt,
    outcome: draft.outcome,
    message: draft.message,
    syncedCount: toCount(draft.syncedCount),
    skippedCount: toCount(draft.skippedCount),
    errorCount: toCount(draft.errorCount),
    progressPercent: toPercent(draft.progressPercent),
    lastPage: toPage(draft.lastPage),
    stageName: typeof draft.stageName === 'string' && draft.stageName ? draft.stageName : null,
    totalPages: toPage(draft.totalPages),
  };
  try {
    await enqueueWrite(async () => {
      const current = await readSyncHistory();
      // 同一次运行重复落账（事件重放、两个结束点都调到）时按 id 覆盖，不叠两条
      const rest = current.filter(item => item.id !== record.id);
      await setValue(STORAGE_KEYS.SYNC_HISTORY, capSyncHistory([record, ...rest]));
    });
  } catch {
    // 记历史失败不影响同步本身：下一次跑完会再记一次
  }
  return record;
}
