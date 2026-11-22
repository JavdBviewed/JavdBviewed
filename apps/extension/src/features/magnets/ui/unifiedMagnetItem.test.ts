/**
 * @file unifiedMagnetItem.test.ts
 * @description 统一磁力条目渲染的 ed2k 行为单测
 * @module features/magnets
 */
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { MagnetResult } from '../domain/types';
import { createUnifiedMagnetItem, extractEd2kFileName } from './unifiedMagnetItem';

const ED2K_URL = 'ed2k://|file|ABC-123.mp4|2147483648|0123456789ABCDEF0123456789ABCDEF|/';
const MAGNET_URL = 'magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567';

function makeResult(overrides: Partial<MagnetResult> = {}): MagnetResult {
  return {
    name: 'ABC-123 样本',
    magnet: MAGNET_URL,
    size: '2.0GB',
    sizeBytes: 2147483648,
    date: '2026-01-01',
    source: 'JavDB',
    hasSubtitle: false,
    ...overrides,
  };
}

function makeCallbacks() {
  return {
    copyMagnet: vi.fn(),
    push115: vi.fn(),
  };
}

describe('extractEd2kFileName', () => {
  it('reads the file name from the |file| segment', () => {
    expect(extractEd2kFileName(ED2K_URL)).toBe('ABC-123.mp4');
  });

  it('prefers the dn query parameter when present', () => {
    expect(extractEd2kFileName('ed2k://|file|A.bin|1|ABCDEF0123456789ABCDEF0123456789|/?dn=ABC-123%20%E4%B8%AD%E5%AD%97.mkv'))
      .toBe('ABC-123 中字.mkv');
  });

  it('returns empty string for non-ed2k input', () => {
    expect(extractEd2kFileName(MAGNET_URL)).toBe('');
    expect(extractEd2kFileName('')).toBe('');
  });
});

describe('createUnifiedMagnetItem ed2k wiring', () => {
  afterEach(() => { document.body.innerHTML = ''; vi.restoreAllMocks(); });

  it('renders a compact ed2k sub-row with working copy/push callbacks for dual-link entries', () => {
    const callbacks = makeCallbacks();
    const item = createUnifiedMagnetItem(makeResult({ ed2k: ED2K_URL }), 0, callbacks);
    document.body.appendChild(item);

    const line = item.querySelector('.jdb-ed2k-line');
    expect(line).not.toBeNull();
    const anchor = line!.querySelector<HTMLAnchorElement>('a.jdb-ed2k-link');
    expect(anchor?.getAttribute('href')).toBe(ED2K_URL);
    expect(anchor?.textContent).toBe('ABC-123.mp4');

    line!.querySelector<HTMLButtonElement>('.jdb-ed2k-copy')!.click();
    expect(callbacks.copyMagnet).toHaveBeenCalledWith(ED2K_URL);

    const pushBtn = line!.querySelector<HTMLButtonElement>('.jdb-ed2k-push')!;
    pushBtn.click();
    expect(callbacks.push115).toHaveBeenCalledWith(pushBtn, ED2K_URL, 'ABC-123 样本');

    // 主行仍走磁力
    item.querySelector('.buttons button.is-info')!.click();
    expect(callbacks.copyMagnet).toHaveBeenCalledWith(MAGNET_URL);
  });

  it('uses ed2k as the main link and hides the keepshare download button for ed2k-only entries', () => {
    const callbacks = makeCallbacks();
    const item = createUnifiedMagnetItem(makeResult({ magnet: '', ed2k: ED2K_URL }), 0, callbacks);
    document.body.appendChild(item);

    const main = item.querySelector<HTMLAnchorElement>('a.jdb-magnet-link');
    expect(main?.getAttribute('href')).toBe(ED2K_URL);
    expect(item.querySelector('.jdb-ed2k-line')).toBeNull();
    expect(Array.from(item.querySelectorAll('a[href^="https://keepshare.org"]'))).toHaveLength(0);

    item.querySelector<HTMLButtonElement>('.buttons button.is-info')!.click();
    expect(callbacks.copyMagnet).toHaveBeenCalledWith(ED2K_URL);

    const pushBtn = item.querySelector<HTMLButtonElement>('.drive115-push-btn')!;
    pushBtn.click();
    expect(callbacks.push115).toHaveBeenCalledWith(pushBtn, ED2K_URL, 'ABC-123 样本');
  });

  it('keeps the original layout for magnet-only entries', () => {
    const callbacks = makeCallbacks();
    const item = createUnifiedMagnetItem(makeResult(), 0, callbacks);
    document.body.appendChild(item);

    expect(item.querySelector('.jdb-ed2k-line')).toBeNull();
    expect(item.querySelector('a[href^="https://keepshare.org"]')).not.toBeNull();
    const pushBtn = item.querySelector<HTMLButtonElement>('.drive115-push-btn')!;
    pushBtn.click();
    expect(callbacks.push115).toHaveBeenCalledWith(pushBtn, MAGNET_URL, 'ABC-123 样本');
  });
});
