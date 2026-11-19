/**
 * 本机设置变更环形日志单测（Batch A / P2，TDD 先红后绿）。
 * 覆盖：diff 提取、同值不记、cardId 归属、环形 ≤50 截断、新在前、清空、actor 口径。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const storageMap = new Map<string, unknown>();
vi.mock('../../../../../utils/storage', () => ({
  getValue: vi.fn(async (key: string, defaultValue: unknown) =>
    storageMap.has(key) ? storageMap.get(key) : defaultValue),
  setValue: vi.fn(async (key: string, value: unknown) => {
    storageMap.set(key, value);
  }),
}));

import {
  appendSettingsChangeLog,
  clearSettingsChangeLog,
  diffSettingsChanges,
  readSettingsChangeLog,
  SETTINGS_CHANGE_LOG_KEY,
  SETTINGS_CHANGE_LOG_MAX,
} from './settingsChangeLog';

describe('diffSettingsChanges', () => {
  it('布尔主开关变化产出一条（含 from/to/field/cardId）', () => {
    const diffs = diffSettingsChanges(
      { enableContentFilter: true } as never,
      { enableContentFilter: false } as never,
    );
    expect(diffs).toHaveLength(1);
    expect(diffs[0]).toMatchObject({
      field: 'enableContentFilter',
      from: true,
      to: false,
      cardId: '内容过滤',
    });
  });

  it('同值不记（原始值与深层结构 JSON 等价均不记）', () => {
    expect(diffSettingsChanges({ a: 1 } as never, { a: 1 } as never)).toEqual([]);
    expect(
      diffSettingsChanges(
        { filterRules: [{ id: 1, on: true }] } as never,
        { filterRules: [{ id: 1, on: true }] } as never,
      ),
    ).toEqual([]);
  });

  it('未知字段兜底 cardId 为空串（渲染层显示「其他」）', () => {
    const diffs = diffSettingsChanges({ someUnknownKey: 1 } as never, { someUnknownKey: 2 } as never);
    expect(diffs).toHaveLength(1);
    expect(diffs[0].cardId).toBe('');
  });

  it('新增键与删除键均记（from/to 允许 undefined）', () => {
    const added = diffSettingsChanges({} as never, { enableScrollPaging: true } as never);
    expect(added[0]).toMatchObject({ field: 'enableScrollPaging', from: undefined, to: true, cardId: '启用滚动翻页' });
    const removed = diffSettingsChanges({ enableScrollPaging: true } as never, {} as never);
    expect(removed[0]).toMatchObject({ from: true, to: undefined });
  });
});

describe('环形日志读写', () => {
  beforeEach(() => {
    storageMap.clear();
  });

  it('初始读取为空数组', async () => {
    await expect(readSettingsChangeLog()).resolves.toEqual([]);
  });

  it('append 写入 ts/actor=local，新条目在前', async () => {
    await appendSettingsChangeLog(
      { enableContentFilter: true } as never,
      { enableContentFilter: false } as never,
      { now: 1000 },
    );
    await appendSettingsChangeLog(
      { enableContentFilter: false } as never,
      { enableContentFilter: true } as never,
      { now: 2000 },
    );
    const log = await readSettingsChangeLog();
    expect(log).toHaveLength(2);
    expect(log[0]).toMatchObject({ ts: 2000, actor: 'local', from: false, to: true });
    expect(log[1]).toMatchObject({ ts: 1000, from: true, to: false });
  });

  it('同值保存不追加', async () => {
    await appendSettingsChangeLog({ a: 1 } as never, { a: 1 } as never);
    await expect(readSettingsChangeLog()).resolves.toEqual([]);
  });

  it('超上限截断为最新 50 条（旧最尾被挤出）', async () => {
    const seed = Array.from({ length: SETTINGS_CHANGE_LOG_MAX }, (_, i) => ({
      ts: SETTINGS_CHANGE_LOG_MAX - i, // 约定：新在前
      cardId: 'x',
      field: 'f',
      from: 0,
      to: i,
      actor: 'local' as const,
    }));
    storageMap.set(SETTINGS_CHANGE_LOG_KEY, seed);
    await appendSettingsChangeLog({ k: 0 } as never, { k: 1 } as never, { now: 999 });
    const log = await readSettingsChangeLog();
    expect(log).toHaveLength(SETTINGS_CHANGE_LOG_MAX);
    expect(log[0].ts).toBe(999);
    expect(log.map((e) => e.ts)).not.toContain(1); // 最旧一条被挤出
    expect(log.map((e) => e.ts)).toContain(SETTINGS_CHANGE_LOG_MAX);
  });

  it('存储脏数据（非数组）按空处理', async () => {
    storageMap.set(SETTINGS_CHANGE_LOG_KEY, { bad: true });
    await expect(readSettingsChangeLog()).resolves.toEqual([]);
  });

  it('clear 清空并落盘', async () => {
    await appendSettingsChangeLog({ a: 1 } as never, { a: 2 } as never);
    await clearSettingsChangeLog();
    await expect(readSettingsChangeLog()).resolves.toEqual([]);
    expect(storageMap.get(SETTINGS_CHANGE_LOG_KEY)).toEqual([]);
  });
});
