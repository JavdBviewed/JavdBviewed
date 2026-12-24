import { afterEach, describe, expect, it, vi } from 'vitest';

const persistentMock = vi.hoisted(() => ({ entries: [] as Array<{ level: string; message: string }> }));
vi.mock('./persistentLogQueue', () => ({
  enqueuePersistentLog: (entry: { level: string; message: string }) => {
    persistentMock.entries.push(entry);
  },
}));

import { buildLogCategorySample, installConsoleProxy, uninstallConsoleProxy } from './consoleProxy';

describe('consoleProxy category sampling', () => {
  it('does not serialize payload objects just to classify a log', () => {
    let toJsonCalls = 0;
    const payload = {
      toJSON: () => {
        toJsonCalls += 1;
        return { huge: true };
      },
    };

    expect(buildLogCategorySample(['[MEDIA] 索引进度', payload])).toContain('[MEDIA] 索引进度');
    expect(toJsonCalls).toBe(0);
  });
});

describe('consoleProxy 分类过滤与入库', () => {
  // 真机教训（2026-11-25）：shouldPrint 在持久化分支之前 return，所以「分类关掉」不是只影响显示，
  // 而是连 IDB 日志都不入库。站点数据审计行的文案含「同步」，会被默认关闭的 sync 分类整条吞掉。
  const installLikeBackground = () => {
    persistentMock.entries.length = 0;
    (globalThis as any).chrome = { runtime: { id: 'test-ext' } };
    uninstallConsoleProxy();
    installConsoleProxy({
      level: 'INFO',
      categories: { general: { enabled: true, match: () => true, label: 'BG', color: '#2c3e50' } },
    });
  };

  afterEach(() => {
    uninstallConsoleProxy();
    delete (globalThis as any).chrome;
  });

  it('站点数据审计行虽然含「同步」，仍按 siteData 分类入库', () => {
    installLikeBackground();
    console.warn('[siteData] 自上次同步周期以来丢弃 2 条待上云变更: no-context=2');
    const hit = persistentMock.entries.filter((e) => String(e.message).includes('待上云变更'));
    expect(hit.length).toBe(1);
    expect(hit[0].level).toBe('WARN');
  });

  it('默认关闭分类的 console.warn/error 仍入库（失败不被分类开关吞掉）', () => {
    installLikeBackground();
    console.warn('[Sync] 手动同步失败');
    console.error('[Settings] 保存设置失败');
    expect(persistentMock.entries.filter((e) => String(e.message).includes('手动同步失败'))).toHaveLength(1);
    expect(persistentMock.entries.filter((e) => String(e.message).includes('保存设置失败'))).toHaveLength(1);
  });

  it('默认关闭分类的 console.info 流水仍不入库（避免刷屏）', () => {
    installLikeBackground();
    console.info('[Sync] 手动同步业务流水');
    expect(persistentMock.entries.filter((e) => String(e.message).includes('手动同步业务流水'))).toHaveLength(0);
  });
});
