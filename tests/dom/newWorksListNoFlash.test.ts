/**
 * @file newWorksListNoFlash.test.ts
 * @description 新作品列表刷新不闪「加载中」：首次才显示加载占位，之后同查询刷新按 id 差分更新（新增淡入、离场收起、保留节点原地改状态）
 * @module tests/dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderNewWorksListRuntime } from '../../apps/extension/src/dashboard/tabs/newWorksListRuntime';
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
});
