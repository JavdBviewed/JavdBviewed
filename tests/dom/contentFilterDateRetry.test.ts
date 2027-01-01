/**
 * @file contentFilterDateRetry.test.ts
 * @description 日期晚到重评回归：日期规则启用而卡片缺发行日期时先挂待补日期标记，
 *              日期节点插入或文本被改写后观察器把所属卡片重新送入扫描并按新日期裁定。
 * @module tests/dom
 */
import { afterEach, describe, expect, it } from 'vitest';
import { ContentFilterManager } from '../../apps/extension/src/features/contentFilter/contentFilterManager';
import { STATE } from '../../apps/extension/src/features/contentState';

function dateRule(): Record<string, unknown> {
  return {
    id: 'retry-old-date', name: '一年内', keyword: '', isRegex: false, caseSensitive: false,
    action: 'hide', enabled: true, fields: ['release-date'],
    releaseDateRange: { enabled: true, comparison: 'before', exactDate: '2025-03-08' },
  };
}

function makeCard(code: string, metaHtml: string): HTMLElement {
  const card = document.createElement('div');
  card.className = 'item';
  card.innerHTML = `<a href="/v/${code}" class="box"><div class="video-title"><strong>${code}</strong> title</div>${metaHtml}</a>`;
  return card;
}

async function waitFor(fn: () => boolean, timeoutMs = 6000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!fn()) {
    if (Date.now() > deadline) throw new Error('waitFor timeout');
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}

describe('内容过滤：日期晚到后重评', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    STATE.settings = null;
  });

  it('首次读不到日期：保留已检标但挂待补日期；插入 .meta 后旧日期卡被隐藏且待补标移除', async () => {
    const list = document.createElement('div');
    list.className = 'movie-list';
    const card = makeCard('LATE-1', '');
    list.appendChild(card);
    document.body.appendChild(list);
    STATE.settings = { contentFilter: { keywordRules: [dateRule()] }, records: {} } as any;

    const manager = new ContentFilterManager({ enabled: true, showFilteredCount: false });
    await manager.initialize();
    expect(card.hasAttribute('data-filter-processed')).toBe(true);
    expect(card.getAttribute('data-filter-pending-date')).toBe('true');
    expect(card.style.display).not.toBe('none');

    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.textContent = '2024-06-01'; // 早于 2025-03-08
    card.querySelector('a')!.appendChild(meta);

    await waitFor(() => card.classList.contains('content-filter-hidden'));
    expect(card.style.display).toBe('none');
    expect(card.hasAttribute('data-filter-pending-date')).toBe(false);
    expect(card.hasAttribute('data-filter-processed')).toBe(true);
    manager.destroy();
  });

  it('已有日期文本被改写（characterData）：待补日期卡重新评估，新日期不再命中', async () => {
    const list = document.createElement('div');
    list.className = 'movie-list';
    const card = makeCard('LATE-2', '<div class="meta">加载中...</div>');
    list.appendChild(card);
    document.body.appendChild(list);
    STATE.settings = { contentFilter: { keywordRules: [dateRule()] }, records: {} } as any;

    const manager = new ContentFilterManager({ enabled: true, showFilteredCount: false });
    await manager.initialize();
    expect(card.getAttribute('data-filter-pending-date')).toBe('true');

    const meta = card.querySelector('.meta')!;
    const textNode = meta.firstChild as Text;
    expect(textNode).not.toBeNull();
    textNode.nodeValue = '2024-07-07';
    await waitFor(() => card.classList.contains('content-filter-hidden'));
    expect(card.style.display).toBe('none');
    expect(card.hasAttribute('data-filter-pending-date')).toBe(false);
    manager.destroy();
  });

  it('日期晚到但日期较新：重评后不隐藏、待补标移除', async () => {
    const list = document.createElement('div');
    list.className = 'movie-list';
    const card = makeCard('LATE-3', '');
    list.appendChild(card);
    document.body.appendChild(list);
    STATE.settings = { contentFilter: { keywordRules: [dateRule()] }, records: {} } as any;

    const manager = new ContentFilterManager({ enabled: true, showFilteredCount: false });
    await manager.initialize();
    expect(card.getAttribute('data-filter-pending-date')).toBe('true');

    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.textContent = '2026-08-08';
    card.querySelector('a')!.appendChild(meta);
    await waitFor(() => !card.hasAttribute('data-filter-pending-date'));
    expect(card.style.display).not.toBe('none');
    expect(card.getAttribute('data-filter-processed')).toBe('true');
    manager.destroy();
  });
});
