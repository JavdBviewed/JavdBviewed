/**
 * @file videoCodeExtractor.test.ts
 * @description 页面文本番号提取测试 —— 验证多格式、噪声文本和误识别控制
 * @module shared/utils
 */
import { describe, expect, it } from 'vitest';
import {
  extractVideoCodesFromText,
  getFirstVideoCodeFromText,
  normalizeVideoCodeCandidate,
  type ExtractedVideoCode,
} from './videoCodeExtractor';

function values(items: ExtractedVideoCode[], key: keyof ExtractedVideoCode): string[] {
  return items.map(item => String(item[key]));
}

describe('videoCodeExtractor', () => {
  it('提取并标准化标准有码番号', () => {
    const result = extractVideoCodesFromText('推荐 SSIS-123，ssis123 其实是同一部，另有 SSIS-123C');

    expect(values(result, 'normalized')).toEqual(['SSIS-123', 'SSIS-123C']);
    expect(values(result, 'display')).toEqual(['SSIS-123', 'SSIS-123C']);
    expect(result[0]).toMatchObject({ raw: 'SSIS-123', kind: 'jav' });
  });

  it('提取 FC2 多种写法并归一到 FC2-PPV', () => {
    const result = extractVideoCodesFromText('fc2-4903984 / FC2PPV4903984 / FC2-PPV-4903985');

    expect(values(result, 'normalized')).toEqual(['FC2-PPV-4903984', 'FC2-PPV-4903985']);
    expect(values(result, 'kind')).toEqual(['fc2', 'fc2']);
  });

  it('提取数字-数字与无码下划线格式', () => {
    const result = extractVideoCodesFromText('经典 011015-780，还有 072625_01 和 1pondo-123456_01');

    expect(values(result, 'normalized')).toEqual(['011015-780', '072625_01', '1PONDO-123456_01']);
    expect(values(result, 'kind')).toEqual(['numeric-dash', 'uncensored', 'uncensored']);
  });

  it('从噪声评论中按首次出现顺序去重', () => {
    const result = extractVideoCodesFromText('看完 abc-001 后再看 ABC001，评论提到 IPX-456；ABC-001 不是第二次命中');

    expect(values(result, 'normalized')).toEqual(['ABC-001', 'IPX-456']);
    expect(result[0].index).toBeLessThan(result[1].index);
  });

  it('默认避免把普通数字、日期和体积误识别为番号', () => {
    const result = extractVideoCodesFromText('2026-07-05 评论 123 条，大小 4096MB，评分 4.9，编号 4903984 没写 FC2');

    expect(result).toEqual([]);
  });

  it('兼容入口可提取纯数字 FC2', () => {
    const result = extractVideoCodesFromText('4903984 FC2 title', { allowStandaloneFc2Number: true });

    expect(values(result, 'normalized')).toEqual(['FC2-PPV-4903984']);
    expect(getFirstVideoCodeFromText('4903984 FC2 title', { allowStandaloneFc2Number: true })?.display).toBe('4903984');
  });

  it('提供单个候选标准化工具', () => {
    expect(normalizeVideoCodeCandidate('abc_001')).toBe('ABC-001');
    expect(normalizeVideoCodeCandidate('390JNT-076')).toBe('390JNT-076');
    expect(normalizeVideoCodeCandidate('FC2PPV4903984')).toBe('FC2-PPV-4903984');
    expect(normalizeVideoCodeCandidate('no code title')).toBeNull();
  });
});
describe('videoCodeExtractor western-dot（欧美点分号）', () => {
  const westernCases: Array<[string, string]> = [
    ['RKPrime.26.10.01', 'RKPRIME.26.10.01'],
    ['RKPRIME.26.10.01', 'RKPRIME.26.10.01'],
    ['RKPrime.26.10.01InkedAndOiled', 'RKPRIME.26.10.01'],
    ['RKPrime.26.10.01 Inked And Oiled', 'RKPRIME.26.10.01'],
    ['RKPrime.26.10.01 (2026).mkv', 'RKPRIME.26.10.01'],
    ['abc.12.34', 'ABC.12.34'],
    ['XYZ.99.88.77', 'XYZ.99.88.77'],
    ['x.RKPrime.26.10.01', 'RKPRIME.26.10.01'],
  ];

  it('提取欧美点分号并归一为整串大写（kind=western-dot）', () => {
    for (const [input, expected] of westernCases) {
      const first = getFirstVideoCodeFromText(input, { allowStandaloneFc2Number: true });
      expect(first, `input=${input}`).toMatchObject({ normalized: expected, kind: 'western-dot' });
    }
  });

  it('normalizeVideoCodeCandidate 对欧美点分号整串归一（含贴词/尾缀形态）', () => {
    for (const [input, expected] of westernCases) {
      expect(normalizeVideoCodeCandidate(input), `input=${input}`).toBe(expected);
    }
  });

  it('版本号/随机 URL id/单字符前缀等形态不产生 western-dot 候选', () => {
    const nullCases = ['7yd3M1', 'v2.1.0', '1.2.3', 'RK.1.2', 'hello.world', 'RKPrime.26.10.01.1080p', 'X.99.88'];
    for (const input of nullCases) {
      expect(normalizeVideoCodeCandidate(input), `input=${input}`).toBeNull();
    }
    for (const input of ['SSIS-0123', 'FC2-PPV-1234567', '123456_789']) {
      const first = getFirstVideoCodeFromText(input, { allowStandaloneFc2Number: true });
      expect(first, `input=${input}`).not.toBeNull();
      expect(first!.kind, `input=${input}`).not.toBe('western-dot');
    }
  });

  it('点分号与既有番号混排时按首次出现顺序保留各组', () => {
    const result = extractVideoCodesFromText('先看 SSIS-0123，再看 RKPrime.26.10.01 和 abc.12.34');
    expect(values(result, 'normalized')).toEqual(['SSIS-0123', 'RKPRIME.26.10.01', 'ABC.12.34']);
    expect(values(result, 'kind')).toEqual(['jav', 'western-dot', 'western-dot']);
  });
});

describe('videoCodeExtractor 连字符尾缀（START-637-V 特典版写法）', () => {
  it('标准前缀番号接受连字符尾缀并保留原样', () => {
    const result = extractVideoCodesFromText('START-637-V', { allowStandaloneFc2Number: false });

    expect(result).toEqual([{ raw: 'START-637-V', normalized: 'START-637-V', display: 'START-637-V', kind: 'jav', index: 0 }]);
    expect(normalizeVideoCodeCandidate('START-637-V', { allowStandaloneFc2Number: false })).toBe('START-637-V');
    expect(normalizeVideoCodeCandidate('start-637-v', { allowStandaloneFc2Number: false })).toBe('START-637-V');
  });

  it('混合前缀番号同样接受连字符尾缀', () => {
    const result = extractVideoCodesFromText('390JNT-076-V');

    expect(values(result, 'normalized')).toEqual(['390JNT-076-V']);
    expect(result[0]).toMatchObject({ kind: 'jav' });
  });

  it('尾缀无字母、尾缀后继续接分段等不完整形态不误判', () => {
    for (const input of ['START-637-', 'START-637-V-C', 'START-637-V2', 'START-637--V']) {
      expect(extractVideoCodesFromText(input, { allowStandaloneFc2Number: false }), `input=${input}`).toEqual([]);
    }
  });

  it('无尾缀、紧贴尾缀与既有数字/无码格式保持原样', () => {
    expect(normalizeVideoCodeCandidate('START-637', { allowStandaloneFc2Number: false })).toBe('START-637');
    expect(normalizeVideoCodeCandidate('SSIS-123C', { allowStandaloneFc2Number: false })).toBe('SSIS-123C');
    expect(normalizeVideoCodeCandidate('011015-780', { allowStandaloneFc2Number: false })).toBe('011015-780');
    expect(normalizeVideoCodeCandidate('072625_01', { allowStandaloneFc2Number: false })).toBe('072625_01');
  });
});

describe('videoCodeExtractor standalone-fc2 小写边界（10-31-ext-javdb-internal-id R1）', () => {
  it('JavDB 内置 ID 不再产出 FC2 碎片候选', () => {
    const result = extractVideoCodesFromText('yrnknkjdvaj-00743a', { allowStandaloneFc2Number: true });

    expect(result).toEqual([]);
    expect(getFirstVideoCodeFromText('yrnknkjdvaj-00743a', { allowStandaloneFc2Number: true })).toBeNull();
  });

  it('无分隔字母数字连写保持标准候选（零变化回归锁）', () => {
    const result = extractVideoCodesFromText('abc123456', { allowStandaloneFc2Number: true });

    expect(values(result, 'normalized')).toEqual(['ABC-123456']);
    expect(values(result, 'kind')).toEqual(['jav']);
  });

  it('空格/句读分隔的真独立 FC2 号仍命中（回归锁）', () => {
    const result = extractVideoCodesFromText('编号 1234567 ，确认', { allowStandaloneFc2Number: true });

    expect(values(result, 'normalized')).toEqual(['FC2-PPV-1234567']);
    expect(values(result, 'kind')).toEqual(['fc2']);
  });

  it('FC2 前缀番号命中零漂移（回归锁）', () => {
    const result = extractVideoCodesFromText('FC2-PPV-123456', { allowStandaloneFc2Number: true });

    expect(values(result, 'normalized')).toEqual(['FC2-PPV-123456']);
    expect(values(result, 'kind')).toEqual(['fc2']);
  });

  it('分隔符形态行为不回归', () => {
    expect(extractVideoCodesFromText('123456-abc', { allowStandaloneFc2Number: true })).toEqual([]);

    const result = extractVideoCodesFromText('abc-123456', { allowStandaloneFc2Number: true });
    expect(values(result, 'normalized')).toEqual(['ABC-123456']);
    expect(values(result, 'kind')).toEqual(['jav']);
  });
});
