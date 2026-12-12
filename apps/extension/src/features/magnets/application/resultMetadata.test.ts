import { describe, expect, it } from 'vitest';

import { isLtxEnhanced } from './resultMetadata';

describe('isLtxEnhanced', () => {
  it('recognizes a standalone LTX token in common filename shapes', () => {
    const positives = [
      '[LTX] ABCD-123 1080p',
      'ABCD-123 LTX-增强',
      'ABCD-123.xxx.LTX.mkv',
      'abcd-123.ltx.1080p',
      'ABCD-123 LTX 增强版 中字',
      'ABCD-123_(LTX)_4K',
      'ABCD-123 Ltx 修复版',
    ];
    for (const name of positives) {
      expect(isLtxEnhanced(name), name).toBe(true);
    }
    expect(positives.length).toBeGreaterThanOrEqual(6);
  });

  it('rejects glued variants that merely contain the three letters', () => {
    const negatives = [
      'ABCD-123 LTX2 1080p',
      'ABCD-123 ALTSX 1080p',
      'ABCD-123 LTXX',
      'ABCD-123 LTXV',
      'ABCD-123 MULTX-456',
      'ABCD-123 无处理标识 1080p',
      '',
    ];
    for (const name of negatives) {
      expect(isLtxEnhanced(name), name).toBe(false);
    }
    expect(negatives.length).toBeGreaterThanOrEqual(6);
  });

  it('keeps the token check case-insensitive but boundary-strict', () => {
    expect(isLtxEnhanced('LTX')).toBe(true);
    expect(isLtxEnhanced('ltx')).toBe(true);
    // 数字紧贴算「二代」写法，当前不被当成 LTX 处理
    expect(isLtxEnhanced('LTX2')).toBe(false);
    // 分隔符紧贴仍算独立词元
    expect(isLtxEnhanced('LTX-2')).toBe(true);
  });
});