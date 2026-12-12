import { describe, expect, it } from 'vitest';

import type { MagnetResult } from '../domain/types';
import {
  LTX_ENHANCED_BONUS,
  LTX_ENHANCED_REASON,
  calculateMagnetQualityScore,
  scoreLtx,
} from './qualityScore';

const GB = 1024 ** 3;
const MB = 1024 ** 2;

function makeResult(overrides: Partial<MagnetResult> = {}): MagnetResult {
  return {
    name: 'ABCD-123 完整名称的测试片',
    magnet: 'magnet:?xt=urn:btih:cccccccccccccccccccccccccccccccccccccccc',
    size: '2GB',
    sizeBytes: 2 * GB,
    date: '2026-01-01',
    seeders: 50,
    source: 'sukebei',
    hasSubtitle: true,
    ...overrides,
  };
}

describe('calculateMagnetQualityScore', () => {
  it('scores a strong result as excellent with the contributing reasons', () => {
    const { score, level, reasons } = calculateMagnetQualityScore(makeResult({
      quality: '1080p',
      sources: ['sukebei', 'btdig'],
    }));
    // 15 基线 + 5 做种 + 12.67 体积(2GB) + 26 1080p + 12 字幕 + 8 名称完整 + 4 多源
    expect(score).toBe(83);
    expect(level).toBe('excellent');
    expect(reasons).toEqual(['做种较多', '大小合理', '1080p', '字幕', '名称完整', '多源命中']);
  });

  it('penalizes tiny files, unknown seeders and incomplete names down to the low level', () => {
    const { score, level, reasons } = calculateMagnetQualityScore(makeResult({
      sizeBytes: 100 * MB,
      seeders: 0,
      name: 'x',
      hasSubtitle: false,
    }));
    expect(score).toBe(0);
    expect(level).toBe('low');
    expect(reasons).toEqual(['做种少', '文件过小', '信息不足']);
  });

  it('lets the explicit quality label win over name detection and keeps 4K above 1080p', () => {
    const fourK = calculateMagnetQualityScore(makeResult({ quality: '4K', name: 'ABC-1 2160p' })).score;
    const labelled1080 = calculateMagnetQualityScore(makeResult({ quality: '1080p', name: 'ABC-2 720p' })).score;
    const detected4K = calculateMagnetQualityScore(makeResult({ name: 'ABC-3 4K' })).score;
    expect(fourK).toBeGreaterThan(labelled1080);
    expect(detected4K).toBeGreaterThan(labelled1080);
  });

  it('adds cracked and detected-subtitle bonuses', () => {
    // hasSubtitle 默认 true，须显式关闭以隔离名称检测的增量
    const plain = calculateMagnetQualityScore(makeResult({ name: 'ABCD-123 测试片', hasSubtitle: false })).score;
    const cracked = calculateMagnetQualityScore(makeResult({ name: 'ABCD-123 测试片 破解', hasSubtitle: false })).score;
    expect(cracked).toBe(plain + 5);

    const zhName = calculateMagnetQualityScore(makeResult({ name: 'ABCD-123 测试片 中字', hasSubtitle: false })).score;
    expect(zhName).toBe(plain + 12);
  });

  it('clamps the score into the 0..100 band and maps levels at 40/60/80', () => {
    expect(calculateMagnetQualityScore(makeResult()).score).toBeGreaterThanOrEqual(0);
    expect(calculateMagnetQualityScore(makeResult()).score).toBeLessThanOrEqual(100);
    expect(calculateMagnetQualityScore(makeResult({ quality: '4K', sizeBytes: 25 * GB, seeders: 500, sources: ['sukebei', 'btdig', 'btsow'] }))).toMatchObject({ level: 'excellent' });
  });
});

describe('calculateMagnetQualityScore · LTX 加权', () => {
  // 只改名称里的 LTX 词元，其余维度完全一致，便于量出净增量
  const withLtx = (base: Partial<MagnetResult>): Partial<MagnetResult> => ({
    ...base,
    name: `${base.name ?? ''} [LTX]`,
  });

  it('adds the LTX bonus on top of three different baselines', () => {
    const baselines: Partial<MagnetResult>[] = [
      // 15 + 5 做种 + 10 体积(1GB) + 6 480p + 8 名称完整 = 44
      { name: 'ABCD-123 测试片', sizeBytes: 1 * GB, seeders: 20, quality: '480p', hasSubtitle: false },
      // 15 + 5 做种 + 12.67 体积(2GB) + 14 720p + 8 = 54.67 → 55
      { name: 'ABCD-123 测试片', sizeBytes: 2 * GB, seeders: 50, quality: '720p', hasSubtitle: false },
      // 15 + 5 做种 + 12.67 体积(2GB) + 26 1080p + 8 = 66.67 → 67
      { name: 'ABCD-123 测试片', sizeBytes: 2 * GB, seeders: 50, quality: '1080p', hasSubtitle: false },
    ];

    for (const base of baselines) {
      const plain = calculateMagnetQualityScore(makeResult(base)).score;
      const ltx = calculateMagnetQualityScore(makeResult(withLtx(base))).score;
      expect(ltx, String(base.quality)).toBe(plain + LTX_ENHANCED_BONUS);
    }
  });

  it('reports the LTX reason after the quality reason and keeps the level band', () => {
    const scored = calculateMagnetQualityScore(makeResult(withLtx({
      name: 'ABCD-123 测试片',
      sizeBytes: 2 * GB,
      seeders: 50,
      quality: '1080p',
      hasSubtitle: false,
    })));
    expect(scored.reasons).toEqual(['做种较多', '大小合理', '1080p', LTX_ENHANCED_REASON, '名称完整']);
    expect(scored.level).toBe('good');
  });

  it('never lets the LTX bonus alone push a result into the excellent band', () => {
    // 15 + 8 做种 + 23.33 体积(8GB) + 14 720p + 8 名称完整 = 68.33 → 68，加 12 分会到 80
    const base: Partial<MagnetResult> = {
      name: 'ABCD-123 测试片',
      sizeBytes: 8 * GB,
      seeders: 200,
      quality: '720p',
      hasSubtitle: false,
    };
    const plain = calculateMagnetQualityScore(makeResult(base)).score;
    const boosted = calculateMagnetQualityScore(makeResult(withLtx(base)));
    expect(plain).toBe(68);
    // 跨档时压到门槛下一分：仍比不加 LTX 高，但停在 good 档
    expect(boosted.score).toBe(79);
    expect(boosted.level).toBe('good');
    expect(boosted.reasons).toContain(LTX_ENHANCED_REASON);
  });

  it('still applies the full bonus when the result is already excellent', () => {
    const base: Partial<MagnetResult> = {
      name: 'ABCD-123 测试片',
      sizeBytes: 2 * GB,
      seeders: 50,
      quality: '1080p',
      hasSubtitle: true,
      sources: ['sukebei', 'btdig'],
    };
    const plain = calculateMagnetQualityScore(makeResult(base));
    const boosted = calculateMagnetQualityScore(makeResult(withLtx(base)));
    expect(plain.level).toBe('excellent');
    expect(boosted.score).toBe(plain.score + LTX_ENHANCED_BONUS);
    expect(boosted.level).toBe('excellent');
  });

  it('keeps the score inside 0..100 for an already maxed-out result', () => {
    const maxed = calculateMagnetQualityScore(makeResult(withLtx({
      name: 'ABCD-123 测试片 中字',
      sizeBytes: 20 * GB,
      seeders: 500,
      quality: '4K',
      hasSubtitle: true,
      sources: ['sukebei', 'btdig', 'btsow'],
    })));
    expect(maxed.score).toBe(100);
    expect(maxed.level).toBe('excellent');
  });

  it('returns a zero-point component when no LTX token is present', () => {
    expect(scoreLtx(makeResult())).toEqual({ points: 0, reason: '' });
    expect(scoreLtx(makeResult({ name: 'ABCD-123 LTX2' }))).toEqual({ points: 0, reason: '' });
    expect(scoreLtx(makeResult(withLtx({ name: 'ABCD-123' }))))
      .toEqual({ points: LTX_ENHANCED_BONUS, reason: LTX_ENHANCED_REASON });
  });
});
