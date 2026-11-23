/**
 * @file toastCenterLog.test.ts
 * @description 页面 Toast 必须留痕进日志中心（一闪而过的提示不能只存在于现场）
 * @module tests/dom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const enqueue = vi.fn();
vi.mock('../../apps/extension/src/platform/logging/persistentLogQueue', () => ({
  enqueuePersistentLog: (entry: unknown) => enqueue(entry),
}));

async function load() {
  const mod = await import('../../apps/extension/src/platform/browser/toast');
  return mod.showToast;
}

afterEach(() => {
  document.body.innerHTML = '';
  enqueue.mockReset();
});

describe('showToast 落日志中心', () => {
  it('新建提示按类型映射等级，消息带 [Toast] 前缀', async () => {
    const showToast = await load();

    showToast('已标记为想看', 'success');
    showToast('请先在设置里关联媒体库', 'warning');
    showToast('影片状态保存失败，请重试', 'error');

    const entries = enqueue.mock.calls.map((c) => c[0] as Record<string, any>);
    expect(entries.map((e) => e.level)).toEqual(['INFO', 'WARN', 'ERROR']);
    expect(entries[2].message).toBe('[Toast] 影片状态保存失败，请重试');
    expect(entries[0].data).toEqual({ kind: 'toast', type: 'success', count: 1 });
    expect(entries.every((e) => typeof e.timestamp === 'string')).toBe(true);
  });

  it('落库副本抹掉番号，UI 原文不动', async () => {
    const showToast = await load();

    showToast('已复制番号: ABCD-123', 'success');
    showToast('已复制番号: 111426_001', 'success');

    const entries = enqueue.mock.calls.map((c) => c[0] as Record<string, any>);
    expect(entries.map((e) => e.message)).toEqual(['[Toast] 已复制番号: 番号', '[Toast] 已复制番号: 番号']);
    const container = document.getElementById('javdb-ext-toast-container');
    expect(container?.textContent).toContain('ABCD-123');
  });

  it('同类提示合并时，信息类不重复落库，失败类补记累计次数', async () => {
    const showToast = await load();

    showToast('网络异常，已重试', 'info');
    showToast('网络异常，已重试', 'info');
    expect(enqueue.mock.calls.length).toBe(1);

    showToast('同步失败', 'error');
    showToast('同步失败', 'error');
    const last = enqueue.mock.calls[enqueue.mock.calls.length - 1][0] as Record<string, any>;
    expect(last.data).toEqual({ kind: 'toast', type: 'error', count: 2 });
    expect(enqueue.mock.calls.length).toBe(3);
  });
});
