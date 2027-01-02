/**
 * @file reviewLinkShortcut.test.ts
 * @description 详情页评论区链接快捷下载按钮（115 / openlist）测试
 * @module tests/dom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const { handlePushToDrive115, addOfflineDownload, getSettings } = vi.hoisted(() => ({
  handlePushToDrive115: vi.fn(async () => undefined),
  addOfflineDownload: vi.fn(async () => ({ success: true, tasks: [] })),
  getSettings: vi.fn(async () => ({
    openlist: { baseUrl: 'http://127.0.0.1:5244', token: 'tk', path: '', tool: 'aria2' },
  })),
}));

vi.mock('../../apps/extension/src/features/drive115/content', () => ({ handlePushToDrive115 }));
vi.mock('../../apps/extension/src/features/openlist/openlistClient', () => ({ addOfflineDownload }));
vi.mock('../../apps/extension/src/utils/storage', () => ({
  getSettings,
  getValue: vi.fn(async () => ({})),
  saveSettings: vi.fn(async () => undefined),
}));

import {
  enhanceReviewLinkShortcuts,
  findLinkTokens,
  type ReviewLinkShortcutsOptions,
} from '../../apps/extension/src/features/reviewUnlock/linkShortcuts';

const MAGNET = 'magnet:?xt=urn:btih:abcdef0123456789';
const ED2K = 'ed2k://|file|movie.mp4|123456789|ABCDEF|/';
const HTTP = 'https://pan.example.com/f/movie.mp4?uid=1';

const BASE_OPTIONS: ReviewLinkShortcutsOptions = {
  videoId: 'test-video-id',
  enable115: true,
  enableOpenlist: true,
};

function renderReviews(html: string): HTMLElement {
  document.body.innerHTML = `
    <section id="reviews">
      <dl class="review-items">
        ${html}
      </dl>
    </section>
  `;
  const root = document.getElementById('reviews');
  if (!root) {
    throw new Error('reviews root missing');
  }
  return root;
}

/** 等待点击处理器中的微任务链（mock 推送函数立即 resolve）完成 */
async function flushAsync(): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
}

describe('review link shortcuts', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    document.head.innerHTML = '';
  });

  it('finds magnet, ed2k and media http links but not plain pages', () => {
    expect(findLinkTokens(`磁链 ${MAGNET} 分享`)).toEqual([MAGNET]);
    expect(findLinkTokens(`ed2k ${ED2K}。`)).toEqual([ED2K]);
    expect(findLinkTokens(`直链 ${HTTP}`)).toEqual([HTTP]);
    // 路径含 /download/ 段的 http 链接同样识别
    expect(findLinkTokens(`https://pan.example.com/download/?fid=9`)).toEqual(['https://pan.example.com/download/?fid=9']);
    // 普通站点页（无媒体扩展名、无下载段）不识别
    expect(findLinkTokens('详见 https://javdb.com/v/4VBXZ')).toEqual([]);
  });

  it('injects 115 and openlist buttons after each recognized link', () => {
    const root = renderReviews(`
      <dt class="review-item"><div class="content">
        <p>磁链 ${MAGNET}</p>
        <p>${ED2K}</p>
        <p>${HTTP}</p>
      </div></dt>
    `);

    enhanceReviewLinkShortcuts(root, BASE_OPTIONS);

    const push115Buttons = document.querySelectorAll<HTMLButtonElement>('.jdb-review-link-115');
    const openlistButtons = document.querySelectorAll<HTMLButtonElement>('.jdb-review-link-openlist');
    expect(push115Buttons).toHaveLength(3);
    expect(openlistButtons).toHaveLength(3);
    expect(push115Buttons[0]?.textContent).toBe('115');
    expect(openlistButtons[0]?.textContent).toBe('openlist');

    // 链接原文保留在锚点 href 中，供推送取参
    const anchors = document.querySelectorAll<HTMLAnchorElement>('.review-item .content a[href]');
    expect(anchors[0]?.getAttribute('href')).toBe(MAGNET);
    expect(anchors[1]?.getAttribute('href')).toBe(ED2K);
    expect(anchors[2]?.getAttribute('href')).toBe(HTTP);
  });

  it('injects buttons inside JavBus unlock panel entries (p.jdb-review-content)', () => {
    document.body.innerHTML = `
      <section id="jdb-review-unlock-panel">
        <div class="jdb-review-list">
          <div class="jdb-review-item">
            <span class="jdb-review-meta">★ 5 · test</span>
            <p class="jdb-review-content">磁链 ${MAGNET} 分享</p>
          </div>
        </div>
      </section>`;
    const root = document.getElementById('jdb-review-unlock-panel');
    if (!root) throw new Error('panel root missing');

    enhanceReviewLinkShortcuts(root, BASE_OPTIONS);

    expect(document.querySelector('.jdb-review-link-shortcut .jdb-review-link-115')).not.toBeNull();
    expect(document.querySelector('.jdb-review-link-shortcut .jdb-review-link-openlist')).not.toBeNull();
  });

  it('appends buttons after pre-existing resource anchors (JavDB review-resource-link)', () => {
    const root = renderReviews(`
      <dt class="review-item"><div class="content">
        <p>分享 <a class="review-resource-link" href="${MAGNET}">${MAGNET}</a></p>
      </div></dt>
    `);

    enhanceReviewLinkShortcuts(root, BASE_OPTIONS);

    expect(document.querySelector('.jdb-review-link-shortcut .jdb-review-link-115')).not.toBeNull();
    expect(document.querySelector('.jdb-review-link-shortcut .jdb-review-link-openlist')).not.toBeNull();

    // 幂等：重复调用不重复追加
    enhanceReviewLinkShortcuts(root, BASE_OPTIONS);
    expect(document.querySelectorAll('.jdb-review-link-115')).toHaveLength(1);
    expect(document.querySelectorAll('.jdb-review-link-openlist')).toHaveLength(1);
  });

  it('pushes the original link text when 115 button is clicked', async () => {
    const root = renderReviews(`<dt class="review-item"><div class="content"><p>${MAGNET}</p></div></dt>`);
    enhanceReviewLinkShortcuts(root, BASE_OPTIONS);

    const button = document.querySelector<HTMLButtonElement>('.jdb-review-link-115');
    expect(button).not.toBeNull();
    button?.click();
    await flushAsync();

    expect(handlePushToDrive115).toHaveBeenCalledTimes(1);
    const args = handlePushToDrive115.mock.calls[0] as unknown as [HTMLButtonElement, string, string, string];
    expect(args[0]).toBe(button);
    expect(args[1]).toBe('test-video-id');
    expect(args[2]).toBe(MAGNET);
    expect(args[3]).toBe('磁链');
  });

  it('pushes the original link text when openlist button is clicked', async () => {
    const root = renderReviews(`<dt class="review-item"><div class="content"><p>${ED2K}</p></div></dt>`);
    enhanceReviewLinkShortcuts(root, BASE_OPTIONS);

    const button = document.querySelector<HTMLButtonElement>('.jdb-review-link-openlist');
    expect(button).not.toBeNull();
    button?.click();
    expect(button?.textContent).toBe('推送中…');
    await flushAsync();

    expect(addOfflineDownload).toHaveBeenCalledTimes(1);
    const params = addOfflineDownload.mock.calls[0] as unknown as [{ urls: string[]; baseUrl: string; token: string }];
    expect(params[0].urls).toEqual([ED2K]);
    expect(params[0].baseUrl).toBe('http://127.0.0.1:5244');
    expect(params[0].token).toBe('tk');
    expect(button?.textContent).toBe('已推送');
    expect(button?.disabled).toBe(false);
  });

  it('renders nothing when both gates are off', () => {
    const root = renderReviews(`<dt class="review-item"><div class="content"><p>${MAGNET}</p></div></dt>`);

    enhanceReviewLinkShortcuts(root, { ...BASE_OPTIONS, enable115: false, enableOpenlist: false });

    expect(document.querySelector('.jdb-review-link-shortcut')).toBeNull();
    expect(document.querySelector('.jdb-review-link-115')).toBeNull();
    expect(document.querySelector('.jdb-review-link-openlist')).toBeNull();
  });

  it('renders only the enabled button when a single gate is on', () => {
    const root = renderReviews(`<dt class="review-item"><div class="content"><p>${HTTP}</p></div></dt>`);

    enhanceReviewLinkShortcuts(root, { ...BASE_OPTIONS, enable115: false });

    expect(document.querySelector('.jdb-review-link-115')).toBeNull();
    expect(document.querySelector('.jdb-review-link-openlist')).not.toBeNull();
  });

  it('does not duplicate buttons when the same review is re-rendered', () => {
    const root = renderReviews(`<dt class="review-item"><div class="content"><p>${MAGNET}</p></div></dt>`);

    enhanceReviewLinkShortcuts(root, BASE_OPTIONS);
    enhanceReviewLinkShortcuts(root, BASE_OPTIONS);
    enhanceReviewLinkShortcuts(root, BASE_OPTIONS);

    expect(document.querySelectorAll('.jdb-review-link-shortcut')).toHaveLength(1);
    expect(document.querySelectorAll('.jdb-review-link-115')).toHaveLength(1);
    expect(document.querySelectorAll('.jdb-review-link-openlist')).toHaveLength(1);
  });

  it('injects nothing when the review has no link', () => {
    const root = renderReviews(`<dt class="review-item"><div class="content"><p>感谢网友分享资源，已收藏。</p></div></dt>`);

    enhanceReviewLinkShortcuts(root, BASE_OPTIONS);

    expect(document.querySelector('.jdb-review-link-shortcut')).toBeNull();
    expect(document.querySelector('.review-item .content a')).toBeNull();
  });
});