/**
 * @file logsHistoryRedaction.db.test.ts
 * @description 走**默认依赖**（真读库路径）的回填测试：`loadPageFromDB` 用 `getAll(range)` 分页、
 *              `saveMessageToDB` 逐行 `get`+`put` 只换 `message`。
 * 假 IDB 姿势沿用先例（`tests/extension/viewedStatusSiteMerge.test.ts`、`tests/dom/viewedStatsTombstone.test.ts:7-9`：无 fake-indexeddb 依赖，
 * 手搓 `vi.mock('idb')` 内存实现）；这里只实现被测代码用到的那几个方法。
 * 放在 tests/extension（不是 src 旁边）是因为默认依赖要用 chrome.storage 存断点，
 * 只有 extension 套挂了 `tests/setup/chrome.ts`（unit 套 environment:'node' 且无 setupFiles）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type FakeLogRow = { id: number; level: string; message: string; data?: Record<string, unknown> };

const h = vi.hoisted(() => {
  const rows: Array<{ id: number; level: string; message: string; data?: Record<string, unknown> }> = [];
  const calls: string[] = [];
  return { rows, calls };
});

vi.mock('idb', () => ({
  openDB: async () => ({
    getAll: async (_store: string, range?: { lower: number; open?: boolean }) => {
      h.calls.push(`getAll:${range?.lower ?? '-'}:${range?.open ?? false}`);
      return h.rows
        .filter((r) => (range ? (range.open ? r.id > range.lower : r.id >= range.lower) : true))
        .sort((a, b) => a.id - b.id);
    },
    transaction: () => {
      const tx = {
        store: {
          get: async (id: number) => {
            h.calls.push(`get:${id}`);
            const row = h.rows.find((r) => r.id === id);
            return row ? { ...row } : undefined;
          },
          put: async (row: { id: number }) => {
            h.calls.push(`put:${row.id}`);
            const i = h.rows.findIndex((r) => r.id === row.id);
            if (i >= 0) h.rows[i] = row as FakeLogRow;
          },
        },
        done: Promise.resolve(),
      };
      return tx;
    },
  }),
}));

(globalThis as unknown as { IDBKeyRange: unknown }).IDBKeyRange = {
  lowerBound: (k: number, open?: boolean) => ({ lower: k, open: Boolean(open) }),
};

import { runLogsHistoryRedaction } from '../../apps/extension/src/platform/logging/logsHistoryRedaction';
import { resetDBConnection } from '../../apps/extension/src/platform/storage/indexedDbConnection';

describe('runLogsHistoryRedaction 默认依赖（真读库形状）', () => {
  beforeEach(async () => {
    h.rows.length = 0;
    h.calls.length = 0;
    resetDBConnection();
    await chrome.storage.local.clear();
  });

  it('逐行改写 message、保留其它列，并把断点写进 chrome.storage', async () => {
    h.rows.push(
      { id: 1, level: 'INFO', message: '[JavDB Ext] Found record for ALDN-628: status=viewed', data: { videoId: 'ALDN-628' } },
      { id: 2, level: 'INFO', message: '无需脱敏的一行' },
      { id: 3, level: 'WARN', message: '已复制番号: 774412', data: { ms: 42 } },
    );

    const res = await runLogsHistoryRedaction();

    expect(res.status).toBe('done');
    if (res.status !== 'done') return;
    expect(res.scanned).toBe(3);
    expect(res.redacted).toBe(2);
    expect(h.rows[0].message).toBe('[JavDB Ext] Found record for 番号: status=viewed');
    expect(h.rows[1].message).toBe('无需脱敏的一行');
    expect(h.rows[2].message).toBe('已复制番号: 番号');
    // data 刻意不动（含数字型 id 也不碰）
    expect(h.rows[0].data).toEqual({ videoId: 'ALDN-628' });
    expect(h.rows[2].data).toEqual({ ms: 42 });
    // 只有该改的行才 put
    expect(h.calls.filter((c) => c.startsWith('put:'))).toEqual(['put:1', 'put:3']);

    const bag = await chrome.storage.local.get('logsHistoryRedactionState_v1');
    const state = bag['logsHistoryRedactionState_v1'] as { done: boolean; cursor: number; redacted: number };
    expect(state).toMatchObject({ done: true, cursor: 3, redacted: 2 });
  });

  it('第二次调用走 already-done，不再读库', async () => {
    h.rows.push({ id: 9, level: 'INFO', message: 'abcd1234 命中' });
    await runLogsHistoryRedaction();
    h.calls.length = 0;

    const res = await runLogsHistoryRedaction();

    expect(res.status).toBe('already-done');
    expect(h.calls).toEqual([]);
    expect(h.rows[0].message).toBe('番号 命中');
  });
});
