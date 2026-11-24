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

  // —— 定时器生命周期回归（timer-lifecycle-debt）：淡出摘除表已收编句柄，迟到淡出撞已拆环境须早退 ——
  it('fadeOut 后拆容器再推进时钟：DOM 无残留、不抛、同键可重建；淡出撞已拆环境则早退', async () => {
    vi.useFakeTimers();
    try {
      const showToast = await load();
      showToast('复制完成', 'success');
      const container = document.getElementById('javdb-ext-toast-container');
      expect(container?.textContent).toContain('复制完成');

      vi.advanceTimersByTime(3000); // 自动消失表到期 → fadeOutToast 起淡出，摘除表挂起中
      container?.remove();          // 用例在 fadeOut 之后拆掉现场（原缺陷的撞车姿势）
      expect(() => vi.advanceTimersByTime(600)).not.toThrow();
      expect(document.getElementById('javdb-ext-toast-container')).toBeNull();

      // 摘除回调必须完成「清 activeToasts 记录」：若记录残留，同键重建会合并进已拆的鬼影节点，
      // 新提示将不会出现在 document 上（此处正是 !isConnected 替代方案会泄漏的路径）
      showToast('复制完成', 'success');
      const again = document.getElementById('javdb-ext-toast-container');
      expect(again).not.toBeNull();
      expect(again?.textContent).toContain('复制完成');
      vi.advanceTimersByTime(3600); // 跑完新一巡自动消失+摘除，不留活定时器出本幕
    } finally {
      vi.useRealTimers();
      document.body.innerHTML = '';
    }

    // 第二幕：自动消失表迟到时环境已拆（document/setTimeout 全局没了）——
    // 修复前 fadeOutToast 首步无守卫，裸 setTimeout 在已拆全局上必抛；修复后入口早退。
    vi.useFakeTimers();
    const descDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
    const descST = Object.getOwnPropertyDescriptor(globalThis, 'setTimeout');
    try {
      const showToast = await load();
      showToast('延迟拆除', 'success');
      Object.defineProperty(globalThis, 'document', { value: undefined, configurable: true, writable: true });
      Object.defineProperty(globalThis, 'setTimeout', { value: undefined, configurable: true, writable: true });
      expect(() => vi.advanceTimersByTime(3600)).not.toThrow();
    } finally {
      if (descDoc) Object.defineProperty(globalThis, 'document', descDoc);
      if (descST) Object.defineProperty(globalThis, 'setTimeout', descST);
      vi.useRealTimers();
      document.body.innerHTML = '';
    }
  });
});
