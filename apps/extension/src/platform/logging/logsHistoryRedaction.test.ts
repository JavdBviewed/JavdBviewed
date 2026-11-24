/**
 * @file logsHistoryRedaction.test.ts
 * @description 历史日志番号脱敏回填：只改 message 不删行、幂等、断点续跑、done 后零副作用、
 *              以及「刻意不动 data」这条硬约束。全部用注入依赖，不碰 IndexedDB 与 chrome.storage。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LOGS_HISTORY_REDACTION_BATCH_ROWS,
  LOGS_HISTORY_REDACTION_STATE_KEY,
  runLogsHistoryRedaction,
} from './logsHistoryRedaction';
import type { LogsHistoryRedactionRow, LogsHistoryRedactionState } from './logsHistoryRedaction';

interface Harness {
  rows: Map<number, { id: number; message: string; data?: unknown }>;
  saved: Array<{ id: number; message: string }>;
  states: LogsHistoryRedactionState[];
  state: LogsHistoryRedactionState | null;
  loadPage: (cursor: number, limit: number) => Promise<LogsHistoryRedactionRow[]>;
  saveMessage: (id: number, message: string) => Promise<void>;
  readState: () => Promise<LogsHistoryRedactionState | null>;
  writeState: (s: LogsHistoryRedactionState) => Promise<void>;
}

const makeHarness = (rows: Array<{ id: number; message: string; data?: unknown }>): Harness => {
  const h: Harness = {
    rows: new Map(rows.map((r) => [r.id, r])),
    saved: [],
    states: [],
    state: null,
    loadPage: async (cursor, limit) => [...h.rows.values()]
      .filter((r) => r.id > cursor)
      .sort((a, b) => a.id - b.id)
      .slice(0, limit),
    saveMessage: async (id, message) => {
      const row = h.rows.get(id);
      if (!row) return;
      row.message = message;
      h.saved.push({ id, message });
    },
    readState: async () => h.state,
    writeState: async (s) => {
      h.state = { ...s };
      h.states.push({ ...s });
    },
  };
  return h;
};

describe('runLogsHistoryRedaction', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('把 message 里的番号换成占位词，行不减少、其它列不动', async () => {
    const h = makeHarness([
      { id: 1, message: 'Found record for ALDN-628: status=viewed', data: { ms: 12 } },
      { id: 2, message: '普通日志没有番号', data: { keep: true } },
      { id: 3, message: '已复制番号: 774412' },
    ]);
    const res = await runLogsHistoryRedaction({
      loadPage: h.loadPage, saveMessage: h.saveMessage, readState: h.readState, writeState: h.writeState,
    });

    expect(res.status).toBe('done');
    if (res.status !== 'done') return;
    expect(res.scanned).toBe(3);
    expect(res.redacted).toBe(2);
    expect(h.rows.size).toBe(3); // 只改不删
    expect(h.rows.get(1)!.message).toBe('Found record for 番号: status=viewed');
    expect(h.rows.get(2)!.message).toBe('普通日志没有番号');
    expect(h.rows.get(3)!.message).toBe('已复制番号: 番号');
    expect(h.rows.get(1)!.data).toEqual({ ms: 12 }); // data 侧一字未动
    expect(h.saved.map((s) => s.id)).toEqual([1, 3]);
  });

  it('跑第二遍零副作用：已脱敏文本不再重写，且 done 之后连页面都不读', async () => {
    const h = makeHarness([{ id: 7, message: '封面 abcd1234 已缓存' }]);
    const first = await runLogsHistoryRedaction({
      loadPage: h.loadPage, saveMessage: h.saveMessage, readState: h.readState, writeState: h.writeState,
    });
    expect(first.status).toBe('done');
    const savedAfterFirst = h.saved.length;

    const loadSpy = vi.fn(h.loadPage);
    const second = await runLogsHistoryRedaction({
      loadPage: loadSpy, saveMessage: h.saveMessage, readState: h.readState, writeState: h.writeState,
    });
    expect(second.status).toBe('already-done');
    expect(loadSpy).not.toHaveBeenCalled();
    expect(h.saved.length).toBe(savedAfterFirst);
    expect(h.rows.get(7)!.message).toBe('封面 番号 已缓存');
  });

  it('断点续跑：上一轮 paused 留下游标，下一轮从批首之后继续且不重复计数', async () => {
    const rows = Array.from({ length: LOGS_HISTORY_REDACTION_BATCH_ROWS + 2 }, (_, i) => ({
      id: i + 1,
      message: `处理 ABCD-${1000 + i} 完成`,
    }));
    const h = makeHarness(rows);
    let boom = true;
    const saveMessage = async (id: number, message: string) => {
      if (boom && id === 5) {
        boom = false;
        throw new Error('write rejected');
      }
      await h.saveMessage(id, message);
    };

    const paused = await runLogsHistoryRedaction({
      loadPage: h.loadPage, saveMessage, readState: h.readState, writeState: h.writeState,
    });
    expect(paused.status).toBe('paused');
    if (paused.status !== 'paused') return;
    expect(paused.cursor).toBe(4); // 失败那行**不进游标** ⇒ 重放会补做，不会永久漏一行
    expect(h.state?.done).toBe(false);
    expect(h.state?.redacted).toBe(4);

    const done = await runLogsHistoryRedaction({
      loadPage: h.loadPage, saveMessage: h.saveMessage, readState: h.readState, writeState: h.writeState,
    });
    expect(done.status).toBe('done');
    if (done.status !== 'done') return;
    // 第二轮从 id>4 继续：第 5 行被补做 ⇒ 一行不漏
    expect(h.rows.get(5)!.message).toBe('处理 番号 完成');
    expect(h.rows.get(4)!.message).toBe('处理 番号 完成');
    // scanned 是跨轮累计的「检查次数」：第 5 行被重放过，所以多算一次。
    expect(done.scanned).toBe(5 + (LOGS_HISTORY_REDACTION_BATCH_ROWS + 2 - 4)); // 5 次 + 重放的 id≥5 共 198 行
    if (done.status !== 'done') return;
    expect(done.redacted).toBe(LOGS_HISTORY_REDACTION_BATCH_ROWS + 2); // 202 行全部改写，一行不漏
    expect(h.state?.cursor).toBe(LOGS_HISTORY_REDACTION_BATCH_ROWS + 2);
  });

  it('非字符串与空 message 直接跳过，不抛异常也不写库', async () => {
    const h = makeHarness([
      { id: 1, message: '' },
      // @ts-expect-error 运行期防御：历史库里可能有畸形行
      { id: 2, message: undefined },
      { id: 3, message: 'ALDN-628 命中' },
    ]);
    const res = await runLogsHistoryRedaction({
      loadPage: h.loadPage, saveMessage: h.saveMessage, readState: h.readState, writeState: h.writeState,
    });
    expect(res.status).toBe('done');
    if (res.status !== 'done') return;
    expect(res.redacted).toBe(1);
    expect(h.saved.map((s) => s.id)).toEqual([3]);
  });

  it('读库失败 ⇒ paused 且断点已落盘（不会白跑一轮）', async () => {
    const h = makeHarness([{ id: 1, message: 'ALDN-628 命中' }]);
    const writeState = vi.fn(h.writeState);
    const res = await runLogsHistoryRedaction({
      loadPage: async () => {
        throw new Error('db closed');
      },
      saveMessage: h.saveMessage,
      readState: h.readState,
      writeState,
    });
    expect(res.status).toBe('paused');
    expect(writeState).toHaveBeenCalled();
  });

  it('状态键与版本形状是对外契约的一部分', () => {
    expect(LOGS_HISTORY_REDACTION_STATE_KEY).toBe('logsHistoryRedactionState_v1');
    expect(LOGS_HISTORY_REDACTION_BATCH_ROWS).toBe(200);
  });
});
