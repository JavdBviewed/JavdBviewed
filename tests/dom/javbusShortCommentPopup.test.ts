/**
 * @file javbusShortCommentPopup.test.ts
 * @description JavBus 列表卡短评弹窗（F3）DOM 行为：悬停出窗并锚定卡片左下（不遮封面番号区）、
 *              取数成功渲染最多 5 条短评、未解锁时顶部解锁横幅与重试、成功响应按番号缓存 300s、
 *              移出延迟收起与移入取消、开关关闭与 dispose 全撤。
 * @module tests/dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createShortCommentPopupMount, type ReviewsFetcher } from '../../apps/extension/src/features/listEnhancement/shortCommentPopup';
import type { ReviewResponse } from '../../apps/extension/src/features/reviewUnlock';

const STYLE_ID = 'x-javbus-comment-pop-style';
const POP_CLASS = 'x-javbus-comment-pop';
const BANNER_CLASS = 'x-javbus-comment-banner';
const UNLOCK_BTN_CLASS = 'x-javbus-comment-unlock-btn';
const LIST_CLASS = 'x-javbus-comment-list';
const ITEM_CLASS = 'x-javbus-comment-item';

function buildCard(): HTMLElement {
  const item = document.createElement('div');
  item.className = 'item';
  item.dataset.testId = 'ABC-001';
  const box = document.createElement('a');
  box.className = 'movie-box';
  box.href = '/ABC-001';
  const frame = document.createElement('div');
  frame.className = 'photo-frame';
  const img = document.createElement('img');
  img.src = 'https://example.invalid/cover.jpg';
  frame.appendChild(img);
  const info = document.createElement('div');
  info.className = 'photo-info';
  const span = document.createElement('span');
  span.appendChild(document.createTextNode('ABC-001 Sample Title'));
  span.appendChild(document.createElement('br'));
  const date = document.createElement('date');
  date.textContent = 'ABC-001';
  span.appendChild(date);
  info.appendChild(span);
  box.appendChild(frame);
  box.appendChild(info);
  item.appendChild(box);
  item.getBoundingClientRect = () => ({ left: 60, top: 80, bottom: 200, right: 277, width: 217, height: 120, x: 60, y: 80, toJSON: () => ({}) }) as DOMRect;
  return item;
}

const reviews = (count: number): ReviewResponse => ({
  success: true,
  total: count,
  data: Array.from({ length: count }, (_, index) => ({
    id: `r${index}`,
    content: `Short comment content ${index}`,
    author: `User ${index}`,
    rating: 4,
    date: '2026-12-31',
    likes: 2,
  })),
});

const pop = (): HTMLElement | null => document.querySelector<HTMLElement>(`.${POP_CLASS}`);
const flush = async (): Promise<void> => { await vi.advanceTimersByTimeAsync(0); await Promise.resolve(); };

let card: HTMLElement;

beforeEach(() => {
  vi.useFakeTimers();
  document.body.replaceChildren();
  const waterfall = document.createElement('div');
  waterfall.id = 'waterfall';
  card = buildCard();
  waterfall.appendChild(card);
  document.body.appendChild(waterfall);
});

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
  document.getElementById(STYLE_ID)?.remove();
});

describe('JavBus 列表卡短评弹窗（F3）', () => {
  it('悬停出窗：锚定卡片左下（左缘对齐、顶边落在卡片底边之下，不遮封面番号区）', async () => {
    const fetchReviews = vi.fn<ReviewsFetcher>(async () => reviews(5));
    const mount = createShortCommentPopupMount({ isEnabled: () => true, getReviews: fetchReviews });
    mount.update();
    card.dispatchEvent(new MouseEvent('mouseenter'));
    await flush();
    const panel = pop();
    expect(panel).not.toBeNull();
    expect(panel?.style.left).toBe('60px');
    expect(panel?.style.top).toBe('204px');
    expect(Number.parseInt(panel?.style.top ?? '0', 10)).toBeGreaterThan(200);
    mount.dispose();
  });

  it('取数成功渲染最多 5 条短评（作者/星级/内容齐全）', async () => {
    const fetchReviews = vi.fn<ReviewsFetcher>(async () => reviews(6));
    const mount = createShortCommentPopupMount({ isEnabled: () => true, getReviews: fetchReviews });
    mount.update();
    card.dispatchEvent(new MouseEvent('mouseenter'));
    await flush();
    const items = Array.from(pop()?.querySelectorAll(`.${ITEM_CLASS}`) ?? []);
    expect(items).toHaveLength(5);
    expect(items[0]?.querySelector('.x-javbus-comment-meta')?.textContent).toContain('User 0');
    expect(items[0]?.querySelector('.x-javbus-comment-meta')?.textContent).toContain('★ 4');
    expect(items[0]?.querySelector('.x-javbus-comment-content')?.textContent).toBe('Short comment content 0');
    mount.dispose();
  });

  it('未解锁时顶部显示解锁横幅，点击解锁取数成功后横幅撤除', async () => {
    const fetchReviews = vi.fn<ReviewsFetcher>(async () => ({ success: false, error: 'Failed to fetch comments: HTTP 500' }));
    const mount = createShortCommentPopupMount({ isEnabled: () => true, getReviews: fetchReviews });
    mount.update();
    card.dispatchEvent(new MouseEvent('mouseenter'));
    await flush();
    let banner = pop()?.querySelector<HTMLElement>(`.${BANNER_CLASS}`);
    expect(banner).not.toBeNull();
    expect(banner?.textContent).toContain('Failed to fetch comments: HTTP 500');
    expect(banner?.querySelector(`.${UNLOCK_BTN_CLASS}`)?.textContent).toBe('解锁');
    fetchReviews.mockResolvedValue(reviews(2));
    banner?.querySelector<HTMLButtonElement>(`.${UNLOCK_BTN_CLASS}`)?.click();
    await flush();
    banner = pop()?.querySelector<HTMLElement>(`.${BANNER_CLASS}`);
    expect(banner).toBeNull();
    expect(pop()?.querySelectorAll(`.${ITEM_CLASS}`)).toHaveLength(2);
    mount.dispose();
  });

  it('成功响应按番号缓存 300s：TTL 内重复悬停不再取数，过期后重取', async () => {
    const fetchReviews = vi.fn<ReviewsFetcher>(async () => reviews(3));
    const mount = createShortCommentPopupMount({ isEnabled: () => true, getReviews: fetchReviews });
    mount.update();
    card.dispatchEvent(new MouseEvent('mouseenter'));
    await flush();
    expect(fetchReviews).toHaveBeenCalledTimes(1);
    card.dispatchEvent(new MouseEvent('mouseleave'));
    await vi.advanceTimersByTimeAsync(180);
    expect(pop()).toBeNull();
    card.dispatchEvent(new MouseEvent('mouseenter'));
    await flush();
    expect(fetchReviews).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(300_001);
    card.dispatchEvent(new MouseEvent('mouseleave'));
    await vi.advanceTimersByTimeAsync(180);
    card.dispatchEvent(new MouseEvent('mouseenter'));
    await flush();
    expect(fetchReviews).toHaveBeenCalledTimes(2);
    mount.dispose();
  });

  it('移出卡片 180ms 后收起，移入弹窗取消收起', async () => {
    const fetchReviews = vi.fn<ReviewsFetcher>(async () => reviews(1));
    const mount = createShortCommentPopupMount({ isEnabled: () => true, getReviews: fetchReviews });
    mount.update();
    card.dispatchEvent(new MouseEvent('mouseenter'));
    await flush();
    expect(pop()).not.toBeNull();
    card.dispatchEvent(new MouseEvent('mouseleave'));
    await vi.advanceTimersByTimeAsync(100);
    card.dispatchEvent(new MouseEvent('mouseenter'));
    await vi.advanceTimersByTimeAsync(179);
    expect(pop()).not.toBeNull();
    card.dispatchEvent(new MouseEvent('mouseleave'));
    await vi.advanceTimersByTimeAsync(180);
    expect(pop()).toBeNull();
    mount.dispose();
  });

  it('开关关闭悬停不出窗', async () => {
    const fetchReviews = vi.fn<ReviewsFetcher>(async () => reviews(1));
    const mount = createShortCommentPopupMount({ isEnabled: () => false, getReviews: fetchReviews });
    mount.update();
    card.dispatchEvent(new MouseEvent('mouseenter'));
    await flush();
    expect(pop()).toBeNull();
    expect(document.getElementById(STYLE_ID)).toBeNull();
    mount.dispose();
  });

  it('dispose 撤除弹窗与样式，之后悬停不再出窗', async () => {
    const fetchReviews = vi.fn<ReviewsFetcher>(async () => reviews(1));
    const mount = createShortCommentPopupMount({ isEnabled: () => true, getReviews: fetchReviews });
    mount.update();
    card.dispatchEvent(new MouseEvent('mouseenter'));
    await flush();
    expect(pop()).not.toBeNull();
    mount.dispose();
    expect(pop()).toBeNull();
    expect(document.getElementById(STYLE_ID)).toBeNull();
    card.dispatchEvent(new MouseEvent('mouseenter'));
    await flush();
    expect(pop()).toBeNull();
  });
});