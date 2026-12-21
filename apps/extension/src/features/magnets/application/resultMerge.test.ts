import { describe, expect, it } from 'vitest';

import type { MagnetResult } from '../domain/types';
import { appendMagnetResults, extractMagnetHash, getResultSources } from './resultMerge';

const HASH_A = 'a'.repeat(40);
const HASH_B = 'b'.repeat(40);

function makeResult(overrides: Partial<MagnetResult> = {}): MagnetResult {
  return {
    name: 'ABC-123 测试',
    magnet: `magnet:?xt=urn:btih:${HASH_A}`,
    size: '1GB',
    sizeBytes: 1024 ** 3,
    date: '2026-01-01',
    source: 'sukebei',
    hasSubtitle: false,
    ...overrides,
  };
}

describe('resultMerge', () => {
  it('extracts the lowercase info hash and falls back to the raw magnet', () => {
    const upper = 'A'.repeat(40);
    expect(extractMagnetHash(`magnet:?xt=urn:btih:${upper}`)).toBe(HASH_A);
    expect(extractMagnetHash('not-a-magnet')).toBe('not-a-magnet');
  });

  it('accepts 32-char btih hashes and canonicalizes new source labels', () => {
    const shortHash = '0123456789abcdef0123456789abcdef';
    expect(extractMagnetHash(`magnet:?xt=urn:btih:${shortHash.toUpperCase()}`)).toBe(shortHash);
    const tooLong = `magnet:?xt=urn:btih:${HASH_A}f`;
    expect(extractMagnetHash(tooLong)).toBe(tooLong);
    expect(getResultSources(makeResult({ source: 'U9A9', sources: ['SoKitty', 'BTSearch'] }))).toEqual([
      'SoKitty',
      'BTSearch',
      'U9A9',
    ]);
  });

  it('canonicalizes and dedupes source labels, splitting on slashes', () => {
    const result = makeResult({ source: 'Sukebei / btdig', sources: ['btdig', 'JAVBUS'] });
    expect(getResultSources(result)).toEqual(['BTdig', 'JavBus', 'Sukebei']);
    expect(getResultSources(makeResult({ source: '' }))).toEqual([]);
  });

  it('appends new results and merges same-hash results with union sources', () => {
    const target: MagnetResult[] = [makeResult({ seeders: 1, source: 'sukebei' })];
    const next = appendMagnetResults(target, [
      makeResult({ magnet: `magnet:?xt=urn:btih:${HASH_B}`, source: 'btdig' }),
      makeResult({ seeders: 9, source: 'btsow' }),
    ]);

    // 同 hash 结果就地合并，target 长度保持 2
    expect(next).toBe(2);
    expect(target).toHaveLength(2);

    const merged = target[0];
    expect(merged.seeders).toBe(9);
    expect(merged.sources).toEqual(['Sukebei', 'BTSOW']);
    expect(merged.source).toBe('Sukebei / BTSOW');
  });

  it('dedupes ed2k-only results by ed2k link instead of empty magnet hash', () => {
    const ED2K_1 = `ed2k://|file|AAA.mp4|100|${'a'.repeat(32)}|/`;
    const ED2K_2 = `ed2k://|file|BBB.mp4|200|${'b'.repeat(32)}|/`;
    const target: MagnetResult[] = [];

    appendMagnetResults(target, [
      makeResult({ magnet: '', ed2k: ED2K_1, source: 'JavDB' }),
      makeResult({ magnet: '', ed2k: ED2K_2, source: 'JavDB' }),
      makeResult({ magnet: '', ed2k: ED2K_1, source: 'Sukebei' }),
    ]);

    expect(target).toHaveLength(2);
    const mergedFirst = target.find(item => item.ed2k === ED2K_1)!;
    expect(mergedFirst.sources).toEqual(['JavDB', 'Sukebei']);

    // 磁力条目不会与仅 ed2k 条目互相吞并
    appendMagnetResults(target, [makeResult({ magnet: `magnet:?xt=urn:btih:${HASH_B}`, source: 'btdig' })]);
    expect(target).toHaveLength(3);
  });

  it('keeps entries without any link independent', () => {
    const target: MagnetResult[] = [];
    appendMagnetResults(target, [
      makeResult({ magnet: '', name: '无链接一' }),
      makeResult({ magnet: '', name: '无链接二' }),
    ]);
    expect(target).toHaveLength(2);
  });

  it('merges dual magnet+ed2k entry into existing magnet entry by hash', () => {
    const ED2K_1 = `ed2k://|file|AAA.mp4|100|${'a'.repeat(32)}|/`;
    const target: MagnetResult[] = [makeResult({ magnet: `magnet:?xt=urn:btih:${HASH_A}`, source: 'btdig' })];
    appendMagnetResults(target, [makeResult({ magnet: `magnet:?xt=urn:btih:${HASH_A}`, ed2k: ED2K_1, source: 'JavDB' })]);
    expect(target).toHaveLength(1);
    expect(target[0].ed2k).toBe(ED2K_1);
    expect(target[0].sources).toEqual(['BTdig', 'JavDB']);
  });
});
