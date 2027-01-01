/**
 * @file contentFilterPagedListObserver.test.ts
 * @description 内容过滤观察根与自动翻页追加目标对齐回归：
 *              页面先有推荐区 .movie-list、再是分页主列表时，追加到主列表的新卡片（直接 append 或
 *              scrollPaging.appendFetchedMovieItems）也必须进入增量扫描并按日期规则隐藏。
 * @module tests/dom
 */
import { afterEach, describe, expect, it } from 'vitest';
import { ContentFilterManager } from '../../apps/extension/src/features/contentFilter/contentFilterManager';
import { STATE } from '../../apps/extension/src/features/contentState';
import { appendFetchedMovieItems } from '../../apps/extension/src/features/listEnhancement/application/scrollPaging';

function dateCard(code: string, date: string): HTMLElement {
  const card = document.createElement('div');
  card.className = 'item';
  card.innerHTML = `<a href="/v/${code}"><div class="video-title"><strong>${code}</strong> title</div><div class="meta">${date}</div></a>`;
  return card;
}

function dateHideRule(): Record<string, unknown> {
  return {
    id: 'old-date',
    name: '一年内',
    keyword: '',
    isRegex: false,
    caseSensitive: false,
    action: 'hide',
    enabled: true,
    fields: ['release-date'],
    releaseDateRange: { enabled: true, comparison: 'before', exactDate: '2025-03-08' },
  };
}

/** 推荐区在前 + 分页主列表 + 分页导航（listEnhancement 遇到过多列表时的真实形态） */
function mountPage(): void {
  document.body.innerHTML = `
    <section id="weekly">
      <div class="movie-list" id="weekly-list">
        <div class="item" data-code="TOP-1"><a href="/v/TOP-1"><div class="video-title"><strong>TOP-1</strong> top</div><div class="meta">2026-01-01</div></a></div>
      </div>
    </section>
    <div class="movie-list" id="main-list">
      <div class="item" data-code="BASE-1"><a href="/v/BASE-1"><div class="video-title"><strong>BASE-1</strong> base</div><div class="meta">2024-01-01</div></a></div>
    </div>
    <nav class="pagination"><a class="pagination-link" href="?page=2">2</a></nav>
  `;
}

async function waitFor(fn: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!fn()) {
    if (Date.now() > deadline) throw new Error('waitFor timeout');
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}

describe('内容过滤观察根对齐分页主列表', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    STATE.settings = null;
  });

  it('推荐区存在时，直接追加到分页主列表的旧日期卡片也会被增量隐藏', async () => {
    mountPage();
    STATE.settings = { contentFilter: { keywordRules: [dateHideRule()] }, records: {} } as any;
    const manager = new ContentFilterManager({ enabled: true, showFilteredCount: false });
    await manager.initialize();

    const base = document.querySelector('#main-list .item')!;
    expect(base.style.display).toBe('none');

    const appended = dateCard('PAGED-OLD', '2024-06-01');
    document.querySelector('#main-list')!.appendChild(appended);
    await waitFor(() => appended.hasAttribute('data-filter-processed'));
    expect(appended.style.display).toBe('none');
    expect(appended.classList.contains('content-filter-hidden')).toBe(true);
    manager.destroy();
  });

  it('推荐区存在时，自动翻页 appendFetchedMovieItems 追加到主列表的旧日期卡片也会被过滤', async () => {
    mountPage();
    STATE.settings = { contentFilter: { keywordRules: [dateHideRule()] }, records: {} } as any;
    const manager = new ContentFilterManager({ enabled: true, showFilteredCount: false });
    await manager.initialize();

    const fetchedHtml = `
      <div class="movie-list">
        <div class="item" data-code="PAGE2-OLD"><a href="/v/PAGE2-OLD"><div class="video-title"><strong>PAGE2-OLD</strong> old</div><div class="meta">2024-02-02</div></a></div>
        <div class="item" data-code="PAGE2-NEW"><a href="/v/PAGE2-NEW"><div class="video-title"><strong>PAGE2-NEW</strong> new</div><div class="meta">2026-01-01</div></a></div>
      </div>
      <nav class="pagination"><a class="pagination-link" href="?page=3">3</a></nav>
    `;
    expect(appendFetchedMovieItems(document, fetchedHtml)).toBe(2);
    const oldCard = document.querySelector<HTMLElement>('[data-code="PAGE2-OLD"]')!;
    const newCard = document.querySelector<HTMLElement>('[data-code="PAGE2-NEW"]')!;
    // 卡片必须追加到分页主列表，而不是推荐区
    expect(oldCard.closest('#main-list')).not.toBeNull();

    await waitFor(() => oldCard.hasAttribute('data-filter-processed') && newCard.hasAttribute('data-filter-processed'));
    expect(oldCard.style.display).toBe('none');
    expect(newCard.style.display).not.toBe('none');
    manager.destroy();
  });

  it('JavDB 新版 .video-date 日期节点也能被日期规则读取并隐藏', async () => {
    document.body.innerHTML = `
      <div class="movie-list" id="main-list">
        <div class="item" data-code="VD-OLD"><a href="/v/VD-OLD"><div class="video-title"><strong>VD-OLD</strong> old</div><span class="video-date">2024-01-01</span></a></div>
        <div class="item" data-code="VD-NEW"><a href="/v/VD-NEW"><div class="video-title"><strong>VD-NEW</strong> new</div><span class="video-date">2026-01-01</span></a></div>
      </div>
      <nav class="pagination"><a class="pagination-link" href="?page=2">2</a></nav>
    `;
    STATE.settings = { contentFilter: { keywordRules: [dateHideRule()] }, records: {} } as any;
    const manager = new ContentFilterManager({ enabled: true, showFilteredCount: false });
    await manager.initialize();
    expect(document.querySelector('[data-code="VD-OLD"]')?.style.display).toBe('none');
    expect(document.querySelector('[data-code="VD-NEW"]')?.style.display).not.toBe('none');
    manager.destroy();
  });

  it('追加方显式通知 notifyItemsAppended：即使卡片落在未观察容器里也会被扫描隐藏', async () => {
    mountPage();
    STATE.settings = { contentFilter: { keywordRules: [dateHideRule()] }, records: {} } as any;
    const manager = new ContentFilterManager({ enabled: true, showFilteredCount: false });
    await manager.initialize();

    // 放在观察根之外的容器：常规观察器收不到，模拟某些追加路径与观察根不一致
    const outside = document.createElement('div');
    outside.className = 'other-container';
    const card = dateCard('HOOK-OLD', '2024-03-03');
    outside.appendChild(card);
    document.body.appendChild(outside);

    manager.notifyItemsAppended([card]);
    await waitFor(() => card.classList.contains('content-filter-hidden'));
    expect(card.style.display).toBe('none');
    expect(card.hasAttribute('data-filter-processed')).toBe(true);
    manager.destroy();
  });
});
