/**
 * @file toastDedupe.test.ts
 * @description 同一句话重复报时只留一个提示框
 * @module tests/dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('showMessage 去重', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = '<div id="messageContainer"></div>';
  });

  afterEach(async () => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('同一句话连报三次，只出现一个框，且重新计时', async () => {
    const { showMessage } = await import('../../apps/extension/src/dashboard/ui/toast');
    const text = '已观看失败：取不到 JavDB 账号信息：未登录 JavDB';

    showMessage(text, 'error');
    vi.advanceTimersByTime(2000);
    showMessage(text, 'error');
    showMessage(text, 'error');

    expect(document.querySelectorAll('.toast')).toHaveLength(1);

    // 最后一次报完再等 4 秒（原计时本该 5 秒到点，去重把它续上了）
    vi.advanceTimersByTime(4000);
    expect(document.querySelector('.toast')?.classList.contains('show')).toBe(true);

    // 续上的计时到点才收
    vi.advanceTimersByTime(1100);
    expect(document.querySelector('.toast')?.classList.contains('show')).toBe(false);
  });

  it('不同的话各占一个框，不会被吞掉', async () => {
    const { showMessage } = await import('../../apps/extension/src/dashboard/ui/toast');
    showMessage('取不到 JavDB 账号信息：未登录 JavDB', 'error');
    showMessage('取不到 JavDB 账号信息：通行验证没过', 'error');
    expect(document.querySelectorAll('.toast')).toHaveLength(2);
  });

  it('同一句话换个语气（错误 vs 成功）不算重复', async () => {
    const { showMessage } = await import('../../apps/extension/src/dashboard/ui/toast');
    showMessage('同步完成', 'success');
    showMessage('同步完成', 'error');
    expect(document.querySelectorAll('.toast')).toHaveLength(2);
  });

  it('框自然消失后再报同一句，会重新出现一个', async () => {
    const { showMessage } = await import('../../apps/extension/src/dashboard/ui/toast');
    showMessage('线路不通', 'error');
    vi.advanceTimersByTime(5000);
    document.querySelector('.toast')?.dispatchEvent(new Event('transitionend'));
    expect(document.querySelectorAll('.toast')).toHaveLength(0);

    showMessage('线路不通', 'error');
    expect(document.querySelectorAll('.toast')).toHaveLength(1);
  });
});
