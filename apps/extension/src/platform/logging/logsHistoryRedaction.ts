/**
 * @file logsHistoryRedaction.ts
 * @description 历史日志番号脱敏回填。落库前脱敏（`781ca7fb6`）只管新写入的日志，
 *              此前留在 `javdb_v1.logs` 里的番号仍原样躺着，而且会随「导出日志」一起出去。
 *              本模块把已有行的 `message` 过一遍**同一把尺** `redactCodeTokens()` 改写回库：
 *              只改不删，隐私与排障线索同时保住。
 *
 * 为什么只动 `message`、刻意不动 `data`：`redactCodeTokens()` 含「指称词 + 裸数字」分支
 * （`"id":774412` 这类也判命中），拿去改 JSON 载荷会把数字换成「番号」而破坏结构，
 * 日志详情面板与导出就再也读不出 metric。实测测试容器 `data` 侧命中为 0
 * （见 `.trellis/tasks/11-22-test-hall/research/2026-11-25-ticket-historical-code-logs.md` §1），
 * 收益零、风险实 ⇒ 不碰。
 *
 * 幂等与续跑：`redactCodeTokens()` 自身幂等（`codeRedaction.test.ts:32` 钉住「跑两遍不变」）；
 * 断点键 `chrome.storage.local['logsHistoryRedactionState_v1']` 记 `cursor`（已处理的最大 id）、
 * `done` 与计数；`done` 后再调用零副作用直接返回。分批（默认 200 行）批间让出事件循环；
 * 单批抛错即停，游标停在批首，下一轮从同处重放（改写是幂等的，重放安全）。
 *
 * 触发：本模块不自带调度。清理动作是隐私决策，等用户点头后才接
 * `DB:LOGS_REDACT_HISTORY`（见 apps/background/dbLogMessageHandlers.ts），也不挂任何闹钟。
 * @module platform/logging
 */
import { redactCodeTokens } from './codeRedaction';
import { initDB } from '../../platform/storage/indexedDbConnection';

/** 断点键（版本化：判定规则若变更，bump 版本即重放）。 */
export const LOGS_HISTORY_REDACTION_STATE_KEY = 'logsHistoryRedactionState_v1';

/** 单批行数：200 行足够摊薄事务开销，又不至于在 5000 条保留窗里做无用长事务。 */
export const LOGS_HISTORY_REDACTION_BATCH_ROWS = 200;

export interface LogsHistoryRedactionState {
  version: 1;
  done: boolean;
  /** 已处理的最大 `logs.id`；下一轮从它之后继续。 */
  cursor: number;
  scanned: number;
  redacted: number;
  startedAt: number | null;
  finishedAt: number | null;
}

/** 一批待检行（只需这两个字段；其余列原样留在库里不动）。 */
export interface LogsHistoryRedactionRow {
  id: number;
  message?: unknown;
}

export interface LogsHistoryRedactionDeps {
  loadPage?: (cursor: number, limit: number) => Promise<LogsHistoryRedactionRow[]>;
  saveMessage?: (id: number, message: string) => Promise<void>;
  readState?: () => Promise<LogsHistoryRedactionState | null>;
  writeState?: (state: LogsHistoryRedactionState) => Promise<void>;
  yieldBetweenBatches?: () => Promise<void>;
  now?: () => number;
}

export type LogsHistoryRedactionResult =
  | { status: 'already-done'; scanned: number; redacted: number }
  | { status: 'done'; scanned: number; redacted: number }
  | { status: 'paused'; scanned: number; redacted: number; cursor: number; error: string };

const emptyState = (now: number): LogsHistoryRedactionState => ({
  version: 1,
  done: false,
  cursor: 0,
  scanned: 0,
  redacted: 0,
  startedAt: now,
  finishedAt: null,
});

/** 从 chrome.storage.local 读断点；形状不对一律当没跑过（回填不该被脏状态卡死）。 */
export async function readLogsHistoryRedactionState(): Promise<LogsHistoryRedactionState | null> {
  const bag = await chrome.storage.local.get(LOGS_HISTORY_REDACTION_STATE_KEY);
  const raw = bag?.[LOGS_HISTORY_REDACTION_STATE_KEY] as LogsHistoryRedactionState | undefined;
  if (!raw || raw.version !== 1 || typeof raw.cursor !== 'number' || typeof raw.done !== 'boolean') return null;
  return raw;
}

export async function writeLogsHistoryRedactionState(state: LogsHistoryRedactionState): Promise<void> {
  await chrome.storage.local.set({ [LOGS_HISTORY_REDACTION_STATE_KEY]: state });
}

/** 主键游标分页：`logs` 是 autoIncrement 数字主键，用 lowerBound exclusive 天然免重复扫描。 */
async function loadPageFromDB(cursor: number, limit: number): Promise<LogsHistoryRedactionRow[]> {
  const db = await initDB();
  const rows = await db.getAll('logs', IDBKeyRange.lowerBound(cursor, true));
  const page: LogsHistoryRedactionRow[] = [];
  for (const row of rows) {
    if (page.length >= limit) break;
    const id = Number((row as { id?: unknown }).id);
    if (!Number.isFinite(id)) continue;
    page.push({ id, message: (row as { message?: unknown }).message });
  }
  return page;
}

/**
 * 单行改写：只取 `message` 换掉，其它列原值写回。
 * 每行一个事务——回填是一步一次性动作，逐行落盘比长事务更抗中断（浏览器被杀也不会半写一行）。
 */
async function saveMessageToDB(id: number, message: string): Promise<void> {
  const db = await initDB();
  const tx = db.transaction('logs', 'readwrite');
  const row = await tx.store.get(id);
  if (!row) {
    await tx.done;
    return;
  }
  await tx.store.put({ ...row, message });
  await tx.done;
}

const microtaskYield = (): Promise<void> => Promise.resolve();

/**
 * 跑一趟历史脱敏（不是循环到完的调度器；一轮最多扫到当前最大 id 为止）。
 * 返回 `done` 表示这一轮没看到新行且已置断点；`paused` 表示中途出错、游标保留可重放。
 */
export async function runLogsHistoryRedaction(
  deps: LogsHistoryRedactionDeps = {},
): Promise<LogsHistoryRedactionResult> {
  const loadPage = deps.loadPage ?? loadPageFromDB;
  const saveMessage = deps.saveMessage ?? saveMessageToDB;
  const readState = deps.readState ?? readLogsHistoryRedactionState;
  const writeState = deps.writeState ?? writeLogsHistoryRedactionState;
  const yieldBetweenBatches = deps.yieldBetweenBatches ?? microtaskYield;
  const now = deps.now ?? (() => Date.now());

  const existing = await readState();
  if (existing?.done) {
    return { status: 'already-done', scanned: existing.scanned, redacted: existing.redacted };
  }

  let state = existing ?? emptyState(now());
  if (state.startedAt == null) state = { ...state, startedAt: now() };

  for (;;) {
    let page: LogsHistoryRedactionRow[];
    try {
      page = await loadPage(state.cursor, LOGS_HISTORY_REDACTION_BATCH_ROWS);
    } catch (error) {
      await writeState(state);
      return { status: 'paused', scanned: state.scanned, redacted: state.redacted, cursor: state.cursor, error: error instanceof Error ? error.message : String(error) };
    }
    if (page.length === 0) break;

    let lastSafeId = state.cursor;
    for (const row of page) {
      state = { ...state, scanned: state.scanned + 1 };
      if (typeof row.message === 'string' && row.message) {
        const next = redactCodeTokens(row.message);
        if (next !== row.message) {
          try {
            await saveMessage(row.id, next);
            state = { ...state, redacted: state.redacted + 1 };
          } catch (error) {
            // 游标只推进到「安全处理过的最后一行」：失败那行留给重放，
            // 否则一次写入失败就会把这行番号永久跳过（隐私回填不该有这种漏）。
            state = { ...state, cursor: lastSafeId };
            await writeState(state);
            return { status: 'paused', scanned: state.scanned, redacted: state.redacted, cursor: lastSafeId, error: error instanceof Error ? error.message : String(error) };
          }
        }
      }
      lastSafeId = Math.max(lastSafeId, row.id);
      state = { ...state, cursor: lastSafeId };
    }

    await writeState(state);
    if (page.length < LOGS_HISTORY_REDACTION_BATCH_ROWS) break;
    await yieldBetweenBatches();
  }

  state = { ...state, done: true, finishedAt: now() };
  await writeState(state);
  return { status: 'done', scanned: state.scanned, redacted: state.redacted };
}

/** 观测用：把断点读成一行可打印的计数（不返回任何日志原文）。 */
export async function summarizeLogsHistoryRedaction(): Promise<LogsHistoryRedactionState | null> {
  return await readLogsHistoryRedactionState();
}
