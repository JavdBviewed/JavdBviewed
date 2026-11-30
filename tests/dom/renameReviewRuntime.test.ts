/**
 * @file renameReviewRuntime.test.ts
 * @description 待确认改名列表挂载：点一次就落实，「先不改」清掉这条，不弹确认框
 * @module tests/dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setupRenameReviewRuntime } from '../../apps/extension/src/dashboard/tabs/actors/renameReviewRuntime';
import { buildRenameReviewHtml, buildRenameReviewRows } from '../../apps/extension/src/dashboard/tabs/actors/renameReviewView';
import type { PendingRenameReview } from '../../apps/extension/src/features/actors';

const reviews: PendingRenameReview[] = [{
  actorId: 'live-1',
  siteId: 'stripchat',
  staleName: 'oldbie',
  reason: 'multipleCandidates',
  candidates: [{ name: 'newbie', url: 'https://zh.stripchat.com/newbie' }, { name: 'otherbie' }],
  foundAt: 1_760_000_000_000,
}];

let host: HTMLElement;

function render(): void {
  host.innerHTML = buildRenameReviewHtml(buildRenameReviewRows(reviews), reviews.length);
}

beforeEach(() => {
  document.body.innerHTML = '<div id="renameReviewHost"></div>';
  host = document.getElementById('renameReviewHost') as HTMLElement;
  render();
});

afterEach(() => {
  document.body.innerHTML = '';
});

describe('待确认改名列表', () => {
  it('一行两个候选就两个确认按钮，另加一个「先不改」', () => {
    expect(host.querySelectorAll('.rename-review-accept')).toHaveLength(2);
    expect(host.querySelectorAll('.rename-review-dismiss')).toHaveLength(1);
    expect(host.querySelector('.rename-review-item')?.getAttribute('data-actor-id')).toBe('live-1');
  });

  it('标题里带上条数', () => {
    expect(host.querySelector('h4')?.textContent).toContain('1 条');
  });

  it('点一次把选中的候选交出去，按钮立刻停用', async () => {
    const confirm = vi.fn();
    setupRenameReviewRuntime(host, reviews, { confirm, logError: vi.fn() });

    const button = host.querySelector('.rename-review-accept') as HTMLButtonElement;
    button.click();
    await Promise.resolve();

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0]?.[1]).toEqual({ name: 'newbie', url: 'https://zh.stripchat.com/newbie' });
    expect(button.disabled).toBe(true);
  });

  it('确认失败时把按钮放回去，错误只记日志（不弹窗）', async () => {
    const confirm = vi.fn(async () => {
      throw new Error('存不下');
    });
    const logError = vi.fn();
    setupRenameReviewRuntime(host, reviews, { confirm, logError });

    const button = host.querySelector('.rename-review-accept') as HTMLButtonElement;
    button.click();
    await Promise.resolve();
    await Promise.resolve();

    expect(logError).toHaveBeenCalledTimes(1);
    expect(button.disabled).toBe(false);
  });

  it('重复挂载不会把同一次点击算两遍', async () => {
    const confirm = vi.fn();
    const handlers = { confirm, logError: vi.fn() };
    setupRenameReviewRuntime(host, reviews, handlers);
    setupRenameReviewRuntime(host, reviews, handlers);

    (host.querySelector('.rename-review-accept') as HTMLButtonElement).click();
    await Promise.resolve();

    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it('重新渲染出来的新按钮照样能点（不被旧标记挡住）', async () => {
    const first = vi.fn();
    setupRenameReviewRuntime(host, reviews, { confirm: first, logError: vi.fn() });
    render();
    const second = vi.fn();
    setupRenameReviewRuntime(host, reviews, { confirm: second, logError: vi.fn() });

    (host.querySelector('.rename-review-accept') as HTMLButtonElement).click();
    await Promise.resolve();

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('「先不改」把这条交回调用方，数据一个字不动', async () => {
    const dismiss = vi.fn();
    const confirm = vi.fn();
    setupRenameReviewRuntime(host, reviews, { confirm, dismiss, logError: vi.fn() });

    (host.querySelector('.rename-review-dismiss') as HTMLButtonElement).click();
    await Promise.resolve();

    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(dismiss.mock.calls[0]?.[0]).toMatchObject({ actorId: 'live-1', staleName: 'oldbie' });
    expect(confirm).not.toHaveBeenCalled();
  });

  it('界面说法里没有内部词', () => {
    const html = buildRenameReviewHtml(buildRenameReviewRows(reviews), 1);
    for (const banned of ['墓碑', '软删除', '硬删除', '幂等', 'LWW', '闭环', '收口', '落库', '出件', 'dry-run']) {
      expect(html).not.toContain(banned);
    }
  });
});
