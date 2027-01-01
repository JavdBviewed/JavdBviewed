/**
 * @file newWorksListNoFlash.test.ts
 * @description 新作品列表刷新不闪「加载中」：首次才显示加载占位，之后同查询刷新按 id 差分更新（新增淡入、离场收起、保留节点原地改状态）
 * @module tests/dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderNewWorksListRuntime } from '../../apps/extension/src/dashboard/tabs/newWorksListRuntime';
import { buildNewWorksPaginationButtons } from '../../apps/extension/src/dashboard/tabs/newWorksListViewModel';
import type { NewWorkRecord } from '../../apps/extension/src/types';

function work(id: string, overrides: Partial<NewWorkRecord> = {}): NewWorkRecord {
  return {
    id,
    actorId: `actor-${id}`,
    actorName: `演员${id}`,
    title: `${id} 作品`,
    javdbUrl: `https://javdb.com/v/${id}`,
    tags: [],
    discoveredAt: 1000,
    isRead: false,
    ...overrides,
  };
}

const FILTERS = { search: '', filter: 'unread' as const, sort: 'discoveredAt_desc' };

function setupDom(): void {
  document.body.innerHTML = `
    <span id="newWorksSearchCount"></span>
    <span id="newWorksTotalCount"></span>
    <ul id="newWorksList"></ul>
    <div id="newWorksPagination"></div>
  `;
}

function makeDeps(getNewWorks: (query: unknown) => Promise<{ works: NewWorkRecord[]; total: number }>) {
  return {
    getNewWorks,
    setPage: vi.fn(),
    render: vi.fn(),
    updateBatchOpenUnreadButton: vi.fn(),
    setAllResultsAvailable: vi.fn(),
    markWorksAsRead: vi.fn(async () => undefined),
    visitWork: vi.fn(async () => undefined),
    deleteWorks: vi.fn(async () => undefined),
    updateBatchOperations: vi.fn(),
    logInfo: vi.fn(),
    logWarn: vi.fn(),
    logError: vi.fn(),
  };
}

function renderWith(
  getNewWorks: (query: unknown) => Promise<{ works: NewWorkRecord[]; total: number }>,
  filters = FILTERS,
) {
  return renderNewWorksListRuntime({
    filters,
    page: 1,
    pageSize: 20,
    selectedWorks: new Set<string>(),
    deps: makeDeps(getNewWorks),
  });
}

describe('新作品列表刷新不闪加载占位', () => {
  beforeEach(() => setupDom());
  afterEach(() => { document.body.innerHTML = ''; });

  it('首次加载显示加载占位；之后同查询刷新期间保留旧列表，不再插「加载中...」', async () => {
    const first = [work('a'), work('b')];
    await renderWith(async () => ({ works: first, total: 2 }));
    expect(document.querySelectorAll('.new-work-item')).toHaveLength(2);

    let resolveFetch!: (value: { works: NewWorkRecord[]; total: number }) => void;
    const pending = renderWith(() => new Promise((resolve) => { resolveFetch = resolve; }));

    // 刷新中：旧条目还在，没有加载占位
    expect(document.querySelector('.new-works-loading')).toBeNull();
    expect(document.querySelectorAll('.new-work-item')).toHaveLength(2);

    resolveFetch({ works: [work('a', { isRead: true }), work('b')], total: 2 });
    await pending;
    expect(document.querySelectorAll('.new-work-item')).toHaveLength(2);
  });

  it('同查询刷新：已读状态变化在原地改类名，不重建节点', async () => {
    await renderWith(async () => ({ works: [work('a'), work('b')], total: 2 }));
    const nodeA = document.querySelector<HTMLElement>('[data-work-id="a"]')!;
    expect(nodeA.classList.contains('unread')).toBe(true);

    await renderWith(async () => ({ works: [work('a', { isRead: true }), work('b')], total: 2 }));
    const afterA = document.querySelector<HTMLElement>('[data-work-id="a"]')!;
    expect(afterA).toBe(nodeA);
    expect(afterA.classList.contains('read')).toBe(true);
    expect(afterA.classList.contains('unread')).toBe(false);
  });

  it('同查询刷新：从结果里消失的条目带上离场标记，不整块重建', async () => {
    await renderWith(async () => ({ works: [work('a'), work('b')], total: 2 }));
    const nodeB = document.querySelector<HTMLElement>('[data-work-id="b"]')!;

    await renderWith(async () => ({ works: [work('b')], total: 1 }));
    const leavingA = document.querySelector<HTMLElement>('[data-work-id="a"]');
    expect(leavingA?.getAttribute('data-nwb-leaving')).toBe('1');
    expect(leavingA?.classList.contains('new-work-item--leave')).toBe(true);
    expect(document.querySelector<HTMLElement>('[data-work-id="b"]')).toBe(nodeB);
  });

  it('同查询刷新：新增条目带淡入类，保留条目不动', async () => {
    await renderWith(async () => ({ works: [work('a')], total: 1 }));
    const nodeA = document.querySelector<HTMLElement>('[data-work-id="a"]')!;

    await renderWith(async () => ({ works: [work('c'), work('a')], total: 2 }));
    const nodeC = document.querySelector<HTMLElement>('[data-work-id="c"]')!;
    expect(nodeC.classList.contains('new-work-item--enter')).toBe(true);
    expect(document.querySelector<HTMLElement>('[data-work-id="a"]')).toBe(nodeA);
    // 顺序按新结果排序
    const ids = [...document.querySelectorAll<HTMLElement>('.new-work-item')].map(el => el.getAttribute('data-work-id'));
    expect(ids).toEqual(['c', 'a']);
  });

  it('同查询刷新：新增条目排到最后也能插入', async () => {
    await renderWith(async () => ({ works: [work('a')], total: 1 }));
    await renderWith(async () => ({ works: [work('a'), work('c')], total: 2 }));
    const ids = [...document.querySelectorAll<HTMLElement>('.new-work-item')].map(el => el.getAttribute('data-work-id'));
    expect(ids).toEqual(['a', 'c']);
  });

  it('同查询刷新：顺序未变时不移位已有节点（避免动画重播）', async () => {
    await renderWith(async () => ({ works: [work('a'), work('b'), work('c')], total: 3 }));
    const nodeA = document.querySelector<HTMLElement>('[data-work-id="a"]')!;
    const nodeB = document.querySelector<HTMLElement>('[data-work-id="b"]')!;
    const nodeC = document.querySelector<HTMLElement>('[data-work-id="c"]')!;
    const list = document.getElementById('newWorksList')!;
    let moved = 0;
    const observer = new MutationObserver((muts) => {
      for (const m of muts) {
        for (const n of m.addedNodes) if (n.nodeType === 1 && [nodeA, nodeB, nodeC].includes(n as HTMLElement)) moved += 1;
      }
    });
    observer.observe(list, { childList: true, subtree: true });
    await renderWith(async () => ({ works: [work('a', { isRead: true }), work('b'), work('c')], total: 3 }));
    observer.disconnect();
    expect(moved).toBe(0);
    expect(document.querySelector('[data-work-id="a"]')).toBe(nodeA);
  });

  it('筛选/排序变化：视为新视图，重建列表并带淡入类', async () => {
    await renderWith(async () => ({ works: [work('a')], total: 1 }));
    const nodeA = document.querySelector<HTMLElement>('[data-work-id="a"]')!;

    await renderWith(async () => ({ works: [work('a')], total: 1 }), { ...FILTERS, sort: 'discoveredAt_asc' });
    const afterA = document.querySelector<HTMLElement>('[data-work-id="a"]')!;
    expect(afterA).not.toBe(nodeA);
    expect(afterA.classList.contains('new-work-item--enter')).toBe(true);
  });

  it('同查询刷新：结果变空时先让现有条目收起，收完再显示带淡入的空态', async () => {
    await renderWith(async () => ({ works: [work('a'), work('b')], total: 2 }));
    await renderWith(async () => ({ works: [], total: 0 }));

    // 刚返回空结果：条目正在离场，空态还没挂上
    expect(document.querySelector('.new-works-empty')).toBeNull();
    expect(document.querySelectorAll('.new-work-item[data-nwb-leaving="1"]')).toHaveLength(2);

    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(document.querySelectorAll('.new-work-item')).toHaveLength(0);
    const empty = document.querySelector('.new-works-empty');
    expect(empty).not.toBeNull();
    expect(empty?.classList.contains('new-works-empty--enter')).toBe(true);
  });

  it('空态过渡中又拿到新数据：取消空态安装，换回列表', async () => {
    await renderWith(async () => ({ works: [work('a')], total: 1 }));
    await renderWith(async () => ({ works: [], total: 0 }));
    await renderWith(async () => ({ works: [work('c')], total: 1 }));
    expect(document.querySelectorAll('.new-work-item')).toHaveLength(1);

    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(document.querySelector('.new-works-empty')).toBeNull();
    expect([...document.querySelectorAll<HTMLElement>('.new-work-item')].map(el => el.getAttribute('data-work-id'))).toEqual(['c']);
  });

  it('同查询刷新：标题/封面/元信息/标签有变化时原地更新对应块，条目节点保留', async () => {
    await renderWith(async () => ({
      works: [work('a', { title: '旧标题', coverImage: 'https://img.example.com/old.jpg', tags: ['旧标签'], actorName: '旧演员' })],
      total: 1,
    }));
    const node = document.querySelector<HTMLElement>('[data-work-id="a"]')!;

    await renderWith(async () => ({
      works: [work('a', {
        title: '新标题',
        coverImage: 'https://img.example.com/new.jpg',
        tags: ['新标签', '加长'],
        actorName: '新演员',
        releaseDate: '2026-06-01',
      })],
      total: 1,
    }));

    const after = document.querySelector<HTMLElement>('[data-work-id="a"]')!;
    expect(after).toBe(node);
    expect(after.querySelector('.new-work-title')?.textContent).toBe('新标题');
    expect(after.querySelector('.new-work-actor')?.textContent).toContain('新演员');
    expect(after.querySelector('.new-work-release')?.textContent).toContain('2026-06-01');
    expect(after.querySelector('img.new-work-cover')?.getAttribute('src')).toBe('https://img.example.com/new.jpg');
    expect([...after.querySelectorAll('.new-work-tag')].map(el => el.textContent)).toEqual(['新标签', '加长']);
  });

  it('同查询刷新：只有标题变化时封面 img 节点保留不重建', async () => {
    await renderWith(async () => ({
      works: [work('a', { title: '旧标题', coverImage: 'https://img.example.com/same.jpg' })],
      total: 1,
    }));
    const img = document.querySelector<HTMLElement>('[data-work-id="a"] img.new-work-cover')!;

    await renderWith(async () => ({
      works: [work('a', { title: '新标题', coverImage: 'https://img.example.com/same.jpg' })],
      total: 1,
    }));
    const afterImg = document.querySelector<HTMLElement>('[data-work-id="a"] img.new-work-cover');
    expect(afterImg).toBe(img);
    expect(afterImg?.getAttribute('alt')).toBe('新标题');
  });

  it('分页条原地更新：按钮节点复用，只切换 active/disabled；无变化不碰 DOM', async () => {
    const works = Array.from({ length: 10 }, (_, i) => work(`w${i}`));
    const deps1 = makeDeps(async () => ({ works, total: 50 }));
    await renderNewWorksListRuntime({ filters: FILTERS, page: 1, pageSize: 10, selectedWorks: new Set(), deps: deps1 });
    const page2Btn = document.querySelector<HTMLButtonElement>('#newWorksPagination .page-button[data-page="2"]')!;
    const page3Btn = document.querySelector<HTMLButtonElement>('#newWorksPagination .page-button[data-page="3"]')!;
    const list = document.getElementById('newWorksPagination')!;
    let replaced = 0;
    const observer = new MutationObserver((muts) => {
      for (const m of muts) {
        for (const n of m.addedNodes) if (n === page2Btn || n === page3Btn) replaced += 1;
      }
    });
    observer.observe(list, { childList: true, subtree: true });

    // 同一页、总条数变化但页数不变：按钮一个都不动
    const deps2 = makeDeps(async () => ({ works, total: 45 }));
    await renderNewWorksListRuntime({ filters: FILTERS, page: 1, pageSize: 10, selectedWorks: new Set(), deps: deps2 });
    expect(document.querySelector('#newWorksPagination .page-button[data-page="2"]')).toBe(page2Btn);

    // 换到第 2 页：按钮仍是原节点，只切 active
    const deps3 = makeDeps(async () => ({ works, total: 45 }));
    await renderNewWorksListRuntime({ filters: FILTERS, page: 2, pageSize: 10, selectedWorks: new Set(), deps: deps3 });
    const page2After = document.querySelector<HTMLButtonElement>('#newWorksPagination .page-button[data-page="2"]')!;
    expect(page2After).toBe(page2Btn);
    expect(document.querySelector('#newWorksPagination .page-button[data-page="3"]')).toBe(page3Btn);
    expect(page2After.classList.contains('active')).toBe(true);
    expect(document.querySelector('#newWorksPagination .page-button[data-page="1"]')?.classList.contains('active')).toBe(false);
    observer.disconnect();
    expect(replaced).toBe(0);

    // 复用后的按钮点击仍用最新一次渲染的回调
    page3Btn.click();
    expect(deps3.setPage).toHaveBeenCalledWith(3);
    expect(deps3.render).toHaveBeenCalledTimes(1);
  });

  it('分页按钮集合缩小：同键按钮原地保留，消失的页码/省略号收起后移除', async () => {
    const works = Array.from({ length: 10 }, (_, i) => work(`w${i}`));
    const run = async (total: number) => {
      const deps = makeDeps(async () => ({ works, total }));
      await renderNewWorksListRuntime({ filters: FILTERS, page: 1, pageSize: 10, selectedWorks: new Set(), deps });
    };
    await run(100);
    const page2 = document.querySelector<HTMLButtonElement>('[data-nwb-page-key="page:2"]')!;
    const page10 = document.querySelector<HTMLButtonElement>('[data-nwb-page-key="page:10"]')!;
    const ellipsis = document.querySelector<HTMLButtonElement>('[data-nwb-page-key="ellipsis:3"]')!;
    const navLast = document.querySelector<HTMLButtonElement>('[data-nwb-page-key="nav:last"]')!;

    await run(30);
    expect(document.querySelector('[data-nwb-page-key="page:2"]')).toBe(page2);
    expect(document.querySelector('[data-nwb-page-key="page:1"]')).not.toBeNull();
    expect(document.querySelector('[data-nwb-page-key="page:3"]')).not.toBeNull();
    // 消失的按钮先带离场标记，不立刻消失
    expect(page10.getAttribute('data-nwb-page-leaving')).toBe('1');
    expect(page10.classList.contains('page-button--leave')).toBe(true);
    expect(ellipsis.getAttribute('data-nwb-page-leaving')).toBe('1');
    // 末页按钮复用，data-page 从 10 更新为 3
    expect(document.querySelector('[data-nwb-page-key="nav:last"]')).toBe(navLast);
    expect(navLast.getAttribute('data-page')).toBe('3');

    await new Promise((resolve) => setTimeout(resolve, 320));
    expect(document.querySelector('[data-nwb-page-key="page:10"]')).toBeNull();
    expect(document.querySelector('[data-nwb-page-key="ellipsis:3"]')).toBeNull();
    expect(document.querySelector('[data-nwb-page-key="page:2"]')).toBe(page2);
    expect(document.querySelectorAll('#newWorksPagination .page-button')).toHaveLength(7);
  });

  it('分页按钮集合增大：已有按钮保留，新页码/省略号带淡入类并按顺序插入', async () => {
    const works = Array.from({ length: 10 }, (_, i) => work(`w${i}`));
    const run = async (total: number) => {
      const deps = makeDeps(async () => ({ works, total }));
      await renderNewWorksListRuntime({ filters: FILTERS, page: 1, pageSize: 10, selectedWorks: new Set(), deps });
    };
    await run(30);
    const page2 = document.querySelector<HTMLButtonElement>('[data-nwb-page-key="page:2"]')!;

    await run(100);
    expect(document.querySelector('[data-nwb-page-key="page:2"]')).toBe(page2);
    const page10 = document.querySelector<HTMLButtonElement>('[data-nwb-page-key="page:10"]');
    const ellipsis = document.querySelector<HTMLButtonElement>('[data-nwb-page-key="ellipsis:3"]');
    expect(page10?.classList.contains('page-button--enter')).toBe(true);
    expect(ellipsis?.classList.contains('page-button--enter')).toBe(true);
    const keys = [...document.querySelectorAll('#newWorksPagination .page-button')].map(el => el.getAttribute('data-nwb-page-key'));
    expect(keys).toEqual([
      'nav:first', 'nav:previous', 'page:1', 'page:2', 'page:3',
      'ellipsis:3', 'page:10', 'nav:next', 'nav:last',
    ]);
  });

  it('分页条隐藏：已有按钮收起后清空；期间重新显示则取消清空并换回按钮', async () => {
    const works = Array.from({ length: 10 }, (_, i) => work(`w${i}`));
    const run = async (inputWorks: NewWorkRecord[], total: number) => {
      const deps = makeDeps(async () => ({ works: inputWorks, total }));
      await renderNewWorksListRuntime({ filters: FILTERS, page: 1, pageSize: 10, selectedWorks: new Set(), deps });
    };
    await run(works, 30);
    expect(document.querySelectorAll('#newWorksPagination .page-button').length).toBeGreaterThan(0);

    await run([], 0);
    const leaving = document.querySelectorAll('#newWorksPagination .page-button[data-nwb-page-leaving="1"]');
    expect(leaving.length).toBeGreaterThan(0);
    expect(document.getElementById('newWorksPagination')?.innerHTML).not.toBe('');

    await new Promise((resolve) => setTimeout(resolve, 320));
    expect(document.getElementById('newWorksPagination')?.innerHTML).toBe('');

    // 再显示分页条，随后在清空过渡中重新拿到数据
    await run(works, 30);
    await run([], 0);
    await run(works, 30);
    await new Promise((resolve) => setTimeout(resolve, 320));
    expect(document.querySelectorAll('#newWorksPagination .page-button').length).toBeGreaterThan(0);
    expect(document.querySelector('#newWorksPagination .page-button[data-nwb-page-leaving="1"]')).toBeNull();
  });

  it('分页按钮描述带稳定 key，供集合变化时复用', () => {
    const keys = buildNewWorksPaginationButtons({ total: 100, currentPage: 6, pageSize: 10 }).map(spec => spec.key);
    expect(keys).toEqual([
      'nav:first', 'nav:previous', 'page:1', 'ellipsis:1', 'page:4', 'page:5', 'page:6', 'page:7', 'page:8',
      'ellipsis:8', 'page:10', 'nav:next', 'nav:last',
    ]);
    expect(buildNewWorksPaginationButtons({ total: 10, currentPage: 1, pageSize: 10 })).toEqual([]);
  });

  it('省略号用左邻页码做 key：总页数 10 → 20 时省略号复用，只换右侧页码按钮', async () => {
    const works = Array.from({ length: 10 }, (_, i) => work(`w${i}`));
    const run = async (total: number) => {
      const deps = makeDeps(async () => ({ works, total }));
      await renderNewWorksListRuntime({ filters: FILTERS, page: 1, pageSize: 10, selectedWorks: new Set(), deps });
    };
    await run(100);
    const ellipsis = document.querySelector<HTMLButtonElement>('[data-nwb-page-key="ellipsis:3"]')!;
    const page10 = document.querySelector<HTMLButtonElement>('[data-nwb-page-key="page:10"]')!;

    await run(200);
    expect(document.querySelector('[data-nwb-page-key="ellipsis:3"]')).toBe(ellipsis);
    expect(ellipsis.classList.contains('page-button--enter')).toBe(false);
    expect(page10.getAttribute('data-nwb-page-leaving')).toBe('1');
    const page20 = document.querySelector<HTMLButtonElement>('[data-nwb-page-key="page:20"]');
    expect(page20?.classList.contains('page-button--enter')).toBe(true);
  });
});
