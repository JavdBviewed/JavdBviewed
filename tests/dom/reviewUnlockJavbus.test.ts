/**
 * @file reviewUnlockJavbus.test.ts
 * @description JavBus 侧评论解锁挂载测试：面板挂载/解锁渲染/失败重试/开关撤除/dispose。
 * @module tests/dom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createReviewUnlockJavbusMount } from '../../apps/extension/src/features/reviewUnlock/javbusMount';
import { reviewBreakerService } from '../../apps/extension/src/features/reviewUnlock';
import type { ReviewResponse } from '../../apps/extension/src/features/reviewUnlock';

describe('review unlock javbus mount', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    document.querySelectorAll('#jdb-review-unlock-styles').forEach(el => el.remove());
    vi.restoreAllMocks();
  });

  const javbusDetailDom = (): void => {
    document.body.innerHTML = `
      <div class="col-md-3 info">識別碼: SSIS-795</div>
      <div class="star-box star-box-common">三上悠亜</div>
      <nav class="panel-block jdb-detail-entry-panel">外部搜索:</nav>
    `;
  };

  it('mounts the unlock panel after the detail entry panel with a banner button', () => {
    javbusDetailDom();
    const mount = createReviewUnlockJavbusMount({ isEnabled: () => true, getCode: () => 'SSIS-795' });
    mount.update(undefined);

    const panel = document.querySelector<HTMLElement>('.jdb-review-unlock-panel');
    expect(panel).not.toBeNull();
    expect(panel?.previousElementSibling?.classList.contains('jdb-detail-entry-panel')).toBe(true);
    expect(panel?.querySelector('.jdb-review-unlock-btn')?.textContent).toBe('解锁全部评论');
    mount.dispose();
  });

  it('renders fetched reviews with author, stars, date and likes after unlock', async () => {
    vi.spyOn(reviewBreakerService, 'getReviews').mockResolvedValue({
      success: true,
      data: [
        { id: 'r1', content: '画质稳、节奏顺，值得回看。', author: 'tester', rating: 4, date: '2026-01-02', likes: 3 },
        { id: 'r2', content: '封面还原度高。', author: 'viewer', date: '2026-01-03' },
      ],
    } as ReviewResponse);
    javbusDetailDom();
    const mount = createReviewUnlockJavbusMount({ isEnabled: () => true, getCode: () => 'SSIS-795' });
    mount.update(undefined);

    document.querySelector<HTMLButtonElement>('.jdb-review-unlock-btn')?.click();
    await vi.waitFor(() => expect(document.querySelectorAll('.jdb-review-item').length).toBe(2));

    const first = document.querySelector('.jdb-review-item');
    expect(first?.querySelector('.jdb-review-content')?.textContent).toBe('画质稳、节奏顺，值得回看。');
    expect(first?.querySelector('.jdb-review-meta')?.textContent).toContain('tester');
    expect(first?.querySelector('.jdb-review-meta')?.textContent).toContain('★ 4');
    expect(first?.querySelector('.jdb-review-meta')?.textContent).toContain('点赞 3');
    expect(document.querySelector('.jdb-review-note')?.textContent).toContain('已解锁 2 条评论');
    mount.dispose();
  });

  it('shows an empty note when the API returns no reviews', async () => {
    vi.spyOn(reviewBreakerService, 'getReviews').mockResolvedValue({ success: true, data: [] } as ReviewResponse);
    javbusDetailDom();
    const mount = createReviewUnlockJavbusMount({ isEnabled: () => true, getCode: () => 'SSIS-795' });
    mount.update(undefined);

    document.querySelector<HTMLButtonElement>('.jdb-review-unlock-btn')?.click();
    await vi.waitFor(() => expect(document.querySelector('.jdb-review-note')?.textContent).toBe('暂无评论'));
    mount.dispose();
  });

  it('keeps a retry button when the API fails', async () => {
    vi.spyOn(reviewBreakerService, 'getReviews').mockResolvedValue({ success: false, error: '签名失效' } as ReviewResponse);
    javbusDetailDom();
    const mount = createReviewUnlockJavbusMount({ isEnabled: () => true, getCode: () => 'SSIS-795' });
    mount.update(undefined);

    document.querySelector<HTMLButtonElement>('.jdb-review-unlock-btn')?.click();
    await vi.waitFor(() => expect(document.querySelector('.jdb-review-note')?.textContent).toBe('签名失效'));
    expect(document.querySelector('.jdb-review-unlock-btn')?.textContent).toBe('重试');
    mount.dispose();
  });

  it('removes the panel when the switch is off or the route is not a detail', () => {
    javbusDetailDom();
    const on = createReviewUnlockJavbusMount({ isEnabled: () => true, getCode: () => 'SSIS-795' });
    on.update(undefined);
    expect(document.querySelector('.jdb-review-unlock-panel')).not.toBeNull();

    const off = createReviewUnlockJavbusMount({ isEnabled: () => false, getCode: () => 'SSIS-795' });
    off.update(undefined);
    expect(document.querySelector('.jdb-review-unlock-panel')).toBeNull();

    const noCode = createReviewUnlockJavbusMount({ isEnabled: () => true, getCode: () => null });
    noCode.update(undefined);
    expect(document.querySelector('.jdb-review-unlock-panel')).toBeNull();
  });

  it('dispose removes the panel and repeated updates stay idempotent', () => {
    javbusDetailDom();
    const mount = createReviewUnlockJavbusMount({ isEnabled: () => true, getCode: () => 'SSIS-795' });
    mount.update(undefined);
    mount.update(undefined);
    expect(document.querySelectorAll('.jdb-review-unlock-panel').length).toBe(1);
    mount.dispose();
    expect(document.querySelector('.jdb-review-unlock-panel')).toBeNull();
  });
});