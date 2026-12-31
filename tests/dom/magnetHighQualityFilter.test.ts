/**
 * @file magnetHighQualityFilter.test.ts
 * @description 高质量磁力过滤：判定函数边界（尺寸阈值/证据模式）、面板芯片开关、空态提示
 * @module tests/dom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HIGH_QUALITY_MIN_SIZE_BYTES,
  isHighQualityMagnet,
} from '../../apps/extension/src/features/magnets/domain/highQualityMagnet';
import type { MagnetFusionState } from '../../apps/extension/src/features/magnets/application/magnetFusionModel';
import { renderMagnetFusionPanel, type MagnetFusionCallbacks } from '../../apps/extension/src/features/magnets/ui/magnetFusionView';
import type { MagnetResult } from '../../apps/extension/src/features/magnets/domain/types';

function result(overrides: Partial<MagnetResult> = {}): MagnetResult {
  return {
    name: 'ABC-123',
    magnet: 'magnet:?xt=urn:btih:1234567890abcdef1234567890abcdef12345678',
    size: '500 MB',
    sizeBytes: 500 * 1024 * 1024,
    date: '2026-08-01',
    source: 'JavDB',
    hasSubtitle: false,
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

function mount(): Element {
  document.body.innerHTML = '<div id="magnets-content"></div>';
  const container = document.querySelector('#magnets-content');
  if (!container) throw new Error('missing container');
  return container;
}

describe('isHighQualityMagnet', () => {
  it('尺寸阈值边界：≥1GB 命中，差 1 字节不命中，大小未知不命中', () => {
    expect(isHighQualityMagnet(result({ sizeBytes: HIGH_QUALITY_MIN_SIZE_BYTES }))).toBe(true);
    expect(isHighQualityMagnet(result({ sizeBytes: HIGH_QUALITY_MIN_SIZE_BYTES - 1 }))).toBe(false);
    expect(isHighQualityMagnet(result({ sizeBytes: 0 }))).toBe(false);
  });

  it('无证据不命中：1080p/720p 小体积不算高质量', () => {
    expect(isHighQualityMagnet(result({
      name: 'ABC-123 1080p', size: '800 MB', sizeBytes: 800 * 1024 * 1024, quality: '1080p',
    }))).toBe(false);
    expect(isHighQualityMagnet(result({
      name: 'SSIS-695 720p', size: '600 MB', sizeBytes: 600 * 1024 * 1024, quality: '720p',
    }))).toBe(false);
  });

  it('证据边界收紧：数字粘连的 4k 与非独立组后缀不误命中', () => {
    expect(isHighQualityMagnet(result({ name: 'ABC-124K5', sizeBytes: 400 * 1024 * 1024 }))).toBe(false);
    expect(isHighQualityMagnet(result({ name: 'MIDE-004-CK', sizeBytes: 400 * 1024 * 1024 }))).toBe(false);
    expect(isHighQualityMagnet(result({ name: 'ABC-123-Censored', sizeBytes: 400 * 1024 * 1024 }))).toBe(false);
  });

  it('证据命中：4K/UHD、质量组后缀、字幕、quality 字段', () => {
    expect(isHighQualityMagnet(result({ name: 'ABC-123 4K', sizeBytes: 0 }))).toBe(true);
    expect(isHighQualityMagnet(result({ name: 'ABC-123 UHD', sizeBytes: 0 }))).toBe(true);
    expect(isHighQualityMagnet(result({ name: 'ABC-123-C', sizeBytes: 0 }))).toBe(true);
    expect(isHighQualityMagnet(result({ name: 'ABC-123', sizeBytes: 0, hasSubtitle: true }))).toBe(true);
    expect(isHighQualityMagnet(result({ name: 'ABC-123', sizeBytes: 0, quality: '4K' }))).toBe(true);
  });
});

describe('renderMagnetFusionPanel 高质量过滤', () => {
  afterEach(() => { document.body.innerHTML = ''; });

  it('芯片默认关闭；开启后只保留高质量证据的结果', () => {
    const container = mount();
    const cb = callbacks();
    const rows = [
      result({ name: 'ABC-123 4K', sizeBytes: 0 }),
      result({ name: 'ABC-124', size: '300 MB', sizeBytes: 300 * 1024 * 1024 }),
    ];
    renderMagnetFusionPanel(container, rows, { ...STATE, highQualityOnly: false }, new Set(), cb);

    const hqChip = container.querySelector<HTMLButtonElement>('.jdb-mag-hq-chip');
    expect(hqChip).not.toBeNull();
    expect(hqChip?.textContent).toBe('高质量 1');
    expect(hqChip?.classList.contains('is-active')).toBe(false);
    expect(container.querySelectorAll('.jdb-mag-item')).toHaveLength(2);

    hqChip?.click();
    expect(cb.onStateChange).toHaveBeenCalledWith({ highQualityOnly: true, page: 1 });

    renderMagnetFusionPanel(container, rows, { ...STATE, highQualityOnly: true }, new Set(), cb);
    const names = Array.from(container.querySelectorAll('.jdb-mag-item')).map((item) => item.textContent || '');
    expect(names.some((text) => text.includes('ABC-123'))).toBe(true);
    expect(names.some((text) => text.includes('ABC-124'))).toBe(false);
    expect(container.querySelector('.jdb-mag-hq-chip')?.classList.contains('is-active')).toBe(true);
  });

  it('全被滤掉时走空态并附「高质量过滤已开启」提示，看全部会重置过滤', () => {
    const container = mount();
    const cb = callbacks();
    renderMagnetFusionPanel(
      container,
      [result({ name: 'ABC-124', size: '300 MB', sizeBytes: 300 * 1024 * 1024 })],
      { ...STATE, highQualityOnly: true },
      new Set(),
      cb,
    );

    const empty = container.querySelector('.jdb-mag-empty');
    expect(empty).not.toBeNull();
    expect(empty?.textContent).toContain('高质量过滤已开启');
    expect(container.querySelector('.jdb-mag-list')).toBeNull();
    expect(container.querySelector('.jdb-mag-hq-chip')).not.toBeNull();

    const showAll = Array.from(container.querySelectorAll<HTMLButtonElement>('.jdb-mag-ghost-btn'))
      .find((button) => button.textContent?.startsWith('看全部'));
    showAll?.click();
    expect(cb.onStateChange).toHaveBeenCalledWith({ query: '', subtitleOnly: false, sourceFilter: 'all', highQualityOnly: false, page: 1 });
  });
});