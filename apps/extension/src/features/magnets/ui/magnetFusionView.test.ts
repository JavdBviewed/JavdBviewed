/**
 * @file magnetFusionView.test.ts
 * @description 磁链区融合面板 DOM 渲染：工具条、分组、勾选批量条、空态与无结果
 * @module features/magnets
 */
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MagnetResult } from '../domain/types';
import type { MagnetFusionState } from '../application/magnetFusionModel';
import { renderMagnetFusionPanel, type MagnetFusionCallbacks } from './magnetFusionView';

function result(overrides: Partial<MagnetResult> = {}): MagnetResult {
  return {
    name: 'ABC-123 中文字幕 1080p',
    magnet: 'magnet:?xt=urn:btih:1234567890abcdef1234567890abcdef12345678',
    size: '14 GB',
    sizeBytes: 14 * 1024 ** 3,
    date: '2026-08-01',
    source: 'JavDB',
    hasSubtitle: true,
    quality: '1080p',
    ...overrides,
  };
}

const STATE: MagnetFusionState = {
  groupMode: 'none',
  sortMode: 'default',
  subtitleOnly: false,
  highQualityOnly: false,
  query: '',
  sourceFilter: 'all',
  page: 1,
};

function callbacks(): MagnetFusionCallbacks {
  return {
    onStateChange: vi.fn(),
    onToggleSelect: vi.fn(),
    onClearSelection: vi.fn(),
    onCopy: vi.fn(),
    onPush115: vi.fn(),
    onCopyBatch: vi.fn(),
    onPush115Batch: vi.fn(),
    onPushOpenListBatch: vi.fn(),
    onLoadMagnets: vi.fn(),
  };
}

function mount(results: MagnetResult[]): Element {
  document.body.innerHTML = '<div id="magnets-content"></div>';
  const container = document.querySelector('#magnets-content');
  if (!container) throw new Error('missing container');
  return container;
}

describe('renderMagnetFusionPanel', () => {
  afterEach(() => { document.body.innerHTML = ''; });

  it('渲染设计稿工具条、卡片、分页与批量条，并支持勾选回调', () => {
    const container = mount([]);
    const rows = [
      result({ name: 'XVSR-219-LTX.无码破解.torrent', fileCount: 1 }),
      result({ name: 'XVSR-219 xvsr-219', source: 'Sukebei', hasSubtitle: false, fileCount: 64, quality: '1080p' }),
    ];
    const cb = callbacks();
    renderMagnetFusionPanel(container, rows, STATE, new Set(), cb, { openListConfigured: true });

    expect(container.querySelector('.jdb-mag-title')?.textContent).toBe('磁力链接');
    expect(container.querySelector('.jdb-mag-total')?.textContent).toBe('总数 2');
    expect(container.querySelectorAll('.jdb-mag-seg-item')).toHaveLength(3);
    expect(container.querySelectorAll('.jdb-mag-sort option')).toHaveLength(5);
    expect(container.querySelector('.jdb-mag-hit')?.textContent).toBe('命中 2 条');
    expect(container.querySelectorAll('.jdb-mag-item')).toHaveLength(2);
    expect(container.querySelectorAll('.jdb-mag-pill--source')).toHaveLength(2);
    expect(container.querySelector('.jdb-mag-pill--ltx')?.textContent).toBe('LTX 增强');
    expect(container.querySelector('.jdb-mag-files')?.textContent).toBe('1 个文件');
    expect(container.querySelectorAll('.jdb-mag-actions .jdb-mag-btn')).toHaveLength(8);
    expect(container.querySelector('.jdb-mag-page-info')?.textContent).toBe('1/1 · 共 2 条');
    expect(container.querySelector('.jdb-mag-batch-count')?.textContent).toBe('已选 0 条');
    expect(container.querySelector('.jdb-mag-batch-btn--openlist')).not.toBeNull();

    const firstCheck = container.querySelector<HTMLInputElement>('.jdb-mag-check-input');
    firstCheck.checked = true;
    firstCheck.dispatchEvent(new Event('change'));
    expect(cb.onToggleSelect).toHaveBeenCalledWith(
      'XVSR-219::XVSR-219-LTX.无码破解.torrent',
      true,
    );
  });

  it('按分组渲染组标题，勾选行显示批量数量和批量回调', () => {
    const container = mount([]);
    const rows = [
      result({ name: 'ABC-123 JavDB', source: 'JavDB' }),
      result({ name: 'ABC-123 Sukebei', source: 'Sukebei' }),
    ];
    const cb = callbacks();
    const selected = new Set(['ABC-123::ABC-123 JavDB']);
    renderMagnetFusionPanel(container, rows, { ...STATE, groupMode: 'source' }, selected, cb, { openListConfigured: false });

    expect(container.querySelectorAll('.jdb-mag-group-label')).toHaveLength(2);
    expect(container.querySelector('.jdb-mag-batch-count')?.textContent).toBe('已选 1 条');
    expect(container.querySelector('.jdb-mag-batch-btn--openlist')).toBeNull();
    const copyBatch = container.querySelector<HTMLButtonElement>('.jdb-mag-batch-btn--copy');
    copyBatch?.click();
    expect(cb.onCopyBatch).toHaveBeenCalledWith([rows[0].magnet]);
  });

  it('无结果时保留工具条并给出清空关键字与看全部出口', () => {
    const container = mount([]);
    const cb = callbacks();
    renderMagnetFusionPanel(container, [result()], { ...STATE, query: '不存在' }, new Set(), cb);
    expect(container.querySelector('.jdb-mag-empty-title')?.textContent).toBe('没有匹配「不存在」的结果。');
    const clear = Array.from(container.querySelectorAll<HTMLButtonElement>('.jdb-mag-ghost-btn'))
      .find((button) => button.textContent === '清空关键字');
    clear?.click();
    expect(cb.onStateChange).toHaveBeenCalledWith({ query: '', subtitleOnly: false, sourceFilter: 'all', highQualityOnly: false, page: 1 });
    expect(container.querySelector('.jdb-mag-batch')).toBeNull();
  });

  it('总数为 0 时显示空态与加载磁力资源按钮', () => {
    const container = mount([]);
    const cb = callbacks();
    renderMagnetFusionPanel(container, [], STATE, new Set(), cb);
    expect(container.querySelector('.jdb-mag-empty-title')?.textContent).toBe('当前未读到磁链，请等待原页加载。');
    container.querySelector<HTMLButtonElement>('.jdb-mag-primary-btn')?.click();
    expect(cb.onLoadMagnets).toHaveBeenCalledTimes(1);
    expect(container.querySelector('.jdb-mag-seg')).not.toBeNull();
  });
});
