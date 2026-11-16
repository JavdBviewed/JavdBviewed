/**
 * @file contentFilterScheduler.test.ts
 * @description 关键字过滤统一调度器契约锁（11-16 javdb-filter-stability 任务一/二）。
 *
 * 锁四类「时好时坏」竞态（取证见 .trellis/tasks/10-24-site-multisite-design/research/
 * javdb-filter-stability-progress.md 阶段一）：
 *  A. 运行中收到「全量」请求被重入守卫吞掉（pendingRerun 补偿空扫/丢失）；
 *  B. 50ms 冷却静默丢弃已出队批次（observer take-then-drop）；
 *  C. data-filter-processed 所有权被 list-hiding force 打穿 / 规则变更后已处理卡片不自愈；
 *  D. 日期型规则（空关键词）在 fields:[] 旧数据形态下静默永不命中。
 * @module tests/dom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ContentFilterManager } from '../../apps/extension/src/features/contentFilter/contentFilterManager';
import { processVisibleItems } from '../../apps/extension/src/features/listEnhancement/content/itemProcessor';
import { STATE } from '../../apps/extension/src/features/contentState';
import type { KeywordFilterRule } from '../../apps/extension/src/types';

type ManagerInternals = {
  applyFilters: (items?: readonly HTMLElement[]) => Promise<void>;
  applyFiltersToItem: (item: HTMLElement) => void;
  lastApplyTime: number;
};

function createMovieCard(code: string, meta?: string): HTMLElement {
  const card = document.createElement('div');
  card.className = 'item';
  card.innerHTML =
    `<a href="/v/${code}"><span class="video-title">${code} title</span></a>` +
    (meta ? `<div class="meta">${meta}</div>` : '');
  return card;
}

function mountList(...cards: HTMLElement[]): HTMLElement {
  const list = document.createElement('div');
  list.className = 'movie-list';
  cards.forEach(card => list.appendChild(card));
  document.body.appendChild(list);
  return list;
}

function hideRule(id: string, keyword: string, extra: Partial<KeywordFilterRule> = {}): KeywordFilterRule {
  return {
    id,
    name: id,
    keyword,
    isRegex: false,
    caseSensitive: false,
    action: 'hide',
    enabled: true,
    fields: ['title'],
    ...extra,
  } as KeywordFilterRule;
}

async function settle(ms = 650): Promise<void> {
  await new Promise<void>(resolve => window.setTimeout(resolve, ms));
}

async function waitForProcessed(card: HTMLElement, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!card.hasAttribute('data-filter-processed')) {
    if (Date.now() > deadline) {
      throw new Error(`waitForProcessed timeout: ${card.querySelector('a')?.getAttribute('href')}`);
    }
    await new Promise<void>(resolve => window.setTimeout(resolve, 25));
  }
}

function newManager(): ContentFilterManager {
  return new ContentFilterManager({ enabled: true, showFilteredCount: false });
}

afterEach(() => {
  document.body.innerHTML = '';
  STATE.settings = null;
  vi.restoreAllMocks();
});

describe('调度器竞态锁 A：运行中的全量请求不能被吞', () => {
  it('首扫进行中追加新卡片 + 并发全量请求 → 排空后新卡片必须被复检', async () => {
    const list = mountList(createMovieCard('A-001'));
    STATE.settings = { contentFilter: { keywordRules: [hideRule('rule-a', 'A-')] }, records: {} } as any;
    const manager = newManager();
    const internals = manager as unknown as ManagerInternals;

    // p1 全量扫描（在 findVideoItems 快照之后追加的卡片不在本轮集合内）
    const p1 = internals.applyFilters();
    const lateCard = createMovieCard('A-002');
    list.appendChild(lateCard);
    // 运行中再发「全量」请求：语义 = 稍后必须完整重扫（当前实现被重入守卫吞成空扫 = 红）
    await internals.applyFilters();
    await p1;
    await settle();

    await waitForProcessed(lateCard).catch(() => undefined);
    expect(lateCard.hasAttribute('data-filter-processed')).toBe(true);
    manager.destroy();
  });
});

describe('调度器竞态锁 B：短时间连发不能静默丢批', () => {
  it('initialize 刚完成 50ms 内的增量请求不能被冷却丢弃', async () => {
    mountList(createMovieCard('B-001'));
    STATE.settings = { contentFilter: { keywordRules: [] }, records: {} } as any;
    const manager = newManager();
    const internals = manager as unknown as ManagerInternals;
    await manager.initialize();

    // 放在非观察子树（body 直挂），排除 observer「兜底重扫」掩盖问题：
    const straggler = createMovieCard('B-002');
    document.body.appendChild(straggler);
    internals.lastApplyTime = Date.now(); // 强制处于冷却窗口（修复实现移除该字段后此行为无害空操作）
    await internals.applyFilters([straggler]);
    await settle();

    expect(straggler.hasAttribute('data-filter-processed')).toBe(true);
    manager.destroy();
  });

  it('同一未检卡片被并发请求两次 → 恰好检一次（不丢也不重复）', async () => {
    mountList(createMovieCard('C-001'));
    STATE.settings = { contentFilter: { keywordRules: [] }, records: {} } as any;
    const manager = newManager();
    const internals = manager as unknown as ManagerInternals;
    await manager.initialize();

    // 放在非观察子树（body 直挂），排除 observer「兜底重扫」掩盖调度问题
    const fresh = createMovieCard('C-002');
    document.body.appendChild(fresh);
    const itemSpy = vi.spyOn(internals, 'applyFiltersToItem');
    internals.lastApplyTime = Date.now(); // 旧实现的冷却闸门：强制处于窗口内（新实现无此字段，赋值为无害空操作）
    const p1 = internals.applyFilters([fresh]);
    const p2 = internals.applyFilters([fresh]);
    await Promise.all([p1, p2]);
    await settle();

    const calls = itemSpy.mock.calls.filter(([el]) => el === fresh).length;
    expect(fresh.hasAttribute('data-filter-processed')).toBe(true);
    expect(calls).toBe(1);
    manager.destroy();
  });
});

describe('调度器竞态锁 C：规则变更必须自带全量重评（不依赖外部清标）', () => {
  it('关掉再打开 hide 规则「启用」→ 无需 rescan 即恢复隐藏；此前未匹配卡片也要被新规则重判', async () => {
    const matchCard = createMovieCard('D-MATCH');
    const otherCard = createMovieCard('D-OTHER');
    mountList(matchCard, otherCard);
    STATE.settings = { contentFilter: { keywordRules: [hideRule('rule-d', 'D-MATCH')] }, records: {} } as any;
    const manager = newManager();
    await manager.initialize();
    expect(matchCard.style.display).toBe('none');

    // 关规则（等价 dashboard 保存关掉「启用」→ router updateKeywordRules）
    manager.updateKeywordRules([{ ...hideRule('rule-d', 'D-MATCH'), enabled: false }]);
    await settle();
    expect(matchCard.style.display).not.toBe('none');

    // 开回规则 + 换关键词让 D-OTHER 也命中：两个都必须重判生效（当前实现已处理卡片被跳过 = 红）
    manager.updateKeywordRules([hideRule('rule-d', 'D-')]);
    await settle();
    await waitForProcessed(matchCard);
    await waitForProcessed(otherCard);
    expect(matchCard.style.display).toBe('none');
    expect(otherCard.style.display).toBe('none');
    manager.destroy();
  });

  it('list-hiding force 重刷不再清掉关键字引擎的 data-filter-processed（所有权收敛）', async () => {
    document.body.insertAdjacentHTML(
      'afterbegin',
      '<a class="navbar-item" href="https://javdb.com"><svg></svg></a>',
    );
    const card = document.createElement('div');
    card.className = 'item';
    card.innerHTML = '<div class="video-title"><strong>E-001</strong></div>';
    card.setAttribute('data-processed', 'false');
    card.setAttribute('data-filter-processed', 'true');
    card.setAttribute('data-filter-applied', 'highlight');
    card.classList.add('content-filter-highlighted');
    const list = mountList();
    list.appendChild(card);
    STATE.settings = {
      display: { hideViewed: false, hideBrowsed: false, hideWant: false, hideVR: false },
      listEnhancement: { showStatusBadge: true },
      contentFilter: { keywordRules: [] },
      records: {},
    } as any;

    const ran = processVisibleItems({ force: true });
    expect(ran).toBe(true);
    await vi.waitFor(() => {
      expect(card.getAttribute('data-processed')).toBe('true');
    }, { timeout: 4000 });
    // 关键字引擎效果与「已检」标必须原样保留（EMBY 广播 force 路径不得打穿引擎状态）
    expect(card.hasAttribute('data-filter-processed')).toBe(true);
    expect(card.getAttribute('data-filter-applied')).toBe('highlight');
  });
});

describe('调度器竞态锁 D：日期型规则（空关键词）评估形态', () => {
  const dateOnly = (id: string, fields: string[]): KeywordFilterRule => ({
    id,
    name: id,
    keyword: '',
    isRegex: false,
    caseSensitive: false,
    action: 'hide',
    enabled: true,
    fields,
    releaseDateRange: { enabled: true, comparison: 'after', startDate: '2025-11-16' },
  } as KeywordFilterRule);

  it('fields 为空数组的旧数据形态：日期命中也必须生效（当前 fields 循环不执行 → 恒不命中 = 红）', async () => {
    const fresh = createMovieCard('F-001', '2026-08-01');
    mountList(fresh);
    STATE.settings = { contentFilter: { keywordRules: [dateOnly('rule-f', [])] }, records: {} } as any;
    const manager = newManager();
    await manager.initialize();
    expect(fresh.style.display).toBe('none');
    manager.destroy();
  });

  it('fields=[title] 的空关键词日期规则：范围内隐藏、范围外不动（现状恒真匹配，作回归锁）', async () => {
    const fresh = createMovieCard('G-001', '2026-08-01');
    const stale = createMovieCard('G-002', '2024-01-01');
    mountList(fresh, stale);
    STATE.settings = { contentFilter: { keywordRules: [dateOnly('rule-g', ['title'])] }, records: {} } as any;
    const manager = newManager();
    await manager.initialize();
    expect(fresh.style.display).toBe('none');
    expect(stale.style.display).not.toBe('none');
    manager.destroy();
  });
});
