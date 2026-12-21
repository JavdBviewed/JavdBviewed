/**
 * @file magnetSearchManagerNative.test.ts
 * @description 自动搜索关闭 / 外部源全关时，JavDB 原生磁力进入融合面板且不被异步设置刷新清空。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MagnetSearchManager } from '../../apps/extension/src/features/magnets/ui/magnetSearchManager';

const SSR_MAGNET_AREA_HTML = `
  <h2 class="title is-4"><strong>ABC-123</strong></h2>
  <span id="x-total"></span>
  <div id="magnets-content" class="magnet-links">
    <div class="sda-content"><a href="https://ad.example/">ad</a></div>
    <div class="magnet-sort"></div>
    <div class="item odd" data-rank="0">
      <div class="magnet-name">
        <a href="magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567">
          <span class="name">ABC-123 原生 1080P 中文字幕</span>
          <span class="meta">3.59GB, 2 file(s)</span>
          <div class="tags"><span class="tag">1080P</span><span class="tag">中文字幕</span></div>
        </a>
      </div>
      <div class="date"><span class="time">2026-09-20</span></div>
    </div>
    <div class="item odd" data-rank="1">
      <div class="magnet-name">
        <a href="magnet:?xt=urn:btih:abcdefabcdefabcdefabcdefabcdefabcdefabcd">
          <span class="name">ABC-123 原生 720P</span>
          <span class="meta">447MB, 1 file(s)</span>
        </a>
      </div>
      <div class="date"><span class="time">2026-07-16</span></div>
    </div>
  </div>
`;

function createManager(): MagnetSearchManager {
  return new MagnetSearchManager({
    autoSearch: false,
    maxResults: 15,
    sources: {
      sukebei: false,
      btdig: false,
      btsow: false,
      torrentz2: false,
      javbus: false,
      custom: [],
    },
  });
}

async function waitForScheduledDom(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 350));
}

describe('MagnetSearchManager 原生磁力进入融合面板', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('autoSearch 关闭且外部源全关时，初始化后直接显示原生磁力总数、列表与复制动作', async () => {
    document.body.innerHTML = SSR_MAGNET_AREA_HTML;
    const manager = createManager();
    await manager.initialize();
    await waitForScheduledDom();

    const container = document.querySelector('#magnets-content')!;
    expect(container.querySelector('.jdb-mag-panel')).not.toBeNull();
    expect(container.querySelector('.jdb-mag-total')?.textContent).toBe('总数 2');
    expect(document.querySelector('#x-total')?.textContent).toBe('总数 2');
    expect(container.querySelectorAll('.jdb-mag-item')).toHaveLength(2);
    expect(container.querySelector('.jdb-mag-empty')).toBeNull();
    expect(container.textContent).toContain('ABC-123 原生 1080P 中文字幕');
    expect(container.querySelector('.jdb-mag-btn--push')).not.toBeNull();

    const copyButton = container.querySelector<HTMLButtonElement>('.jdb-mag-btn--copy');
    expect(copyButton).not.toBeNull();
    copyButton?.click();
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
      'magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567',
    );
    manager.destroy();
  });

  it('没有任何原生磁力行时才显示空态', async () => {
    document.body.innerHTML = `
      <h2 class="title is-4"><strong>ABC-123</strong></h2>
      <div id="magnets-content" class="magnet-links">
        <div class="placeholder">此影片暫無網友分享磁鏈, 請耐心等待。</div>
      </div>
    `;
    const manager = createManager();
    await manager.initialize();
    await waitForScheduledDom();

    const container = document.querySelector('#magnets-content')!;
    expect(container.querySelector('.jdb-mag-empty-title')?.textContent).toBe('当前未读到磁链，请等待原页加载。');
    expect(container.querySelector('.jdb-mag-total')?.textContent).toBe('总数 0');
    manager.destroy();
  });

  it('空结果异步重绘不会冲掉仍在页面上的原生磁力行', async () => {
    document.body.innerHTML = SSR_MAGNET_AREA_HTML;
    const manager = createManager();
    const internal = manager as unknown as {
      currentMagnetResults: unknown[];
      displayAllMagnets: (results: unknown[]) => void;
    };
    internal.currentMagnetResults = [];
    internal.displayAllMagnets([]);
    await waitForScheduledDom();

    const container = document.querySelector('#magnets-content')!;
    expect(container.querySelectorAll('.item[data-rank]')).toHaveLength(2);
    expect(container.querySelector('.jdb-mag-panel')).toBeNull();
    manager.destroy();
  });

  it('初始化后手动搜索仍能复用已读到的原生磁力', async () => {
    document.body.innerHTML = SSR_MAGNET_AREA_HTML;
    const manager = createManager();
    await manager.initialize();
    await waitForScheduledDom();
    expect(document.querySelectorAll('.jdb-mag-item')).toHaveLength(2);

    await manager.searchMagnets('ABC-123', { manual: true });
    await waitForScheduledDom();

    const container = document.querySelector('#magnets-content')!;
    expect(container.querySelector('.jdb-mag-total')?.textContent).toBe('总数 2');
    expect(container.querySelectorAll('.jdb-mag-item')).toHaveLength(2);
    manager.destroy();
  });
});
