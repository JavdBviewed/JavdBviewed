/**
 * @file arSeries.test.ts
 * @description matchARSeries 纯函数单测——云侧 JavdBviewed-Cloud f0a340b
 * internal/newworkscan/filters.go matchARSeries 语义逐支移植的 parity 夹具：
 * 排除侧 = 站方现实形态（含旧口径 \bAR\b 漏杀的 数字直连/小写/全角/前置数字段），
 * 保留侧 = 生产真实标题/合法番号（防误杀钉死）。
 * 与云仓 filters_ar_test.go 同源，改动需两仓对照。
 * @module features/newWorks
 */
import { describe, expect, it } from 'vitest';
import { matchARSeries } from './arSeries';

// —— 云侧 TestApplyLocalFiltersARForms 排除侧夹具（flag 开时应全部排除）——
const EXCLUDE_FORMS: Array<[string, string]> = [
  // 对照组：旧口径已覆盖
  ['标准 AR-数字', 'AR-1234 国产无码系列 第一期'],
  ['独立大写 AR 词', 'AAA-123 AR uncensored'],
  ['全角连字符 AR–数字', 'AR–1234 国产无码'],
  // 漏网形态：旧 /\bAR\b/ 大小写敏感+要求词边界，拓展端此前全部穿透入库
  ['数字直连（无分隔符）', 'AR1234 国产剧情片'],
  ['数字直连带集数后缀', '国产 磁力狗 AR260612 第一场'],
  ['小写带连字符', 'ar-0923 国产无码 完整未删减'],
  ['小写数字直连', 'ar1234 国产原创'],
  ['前置数字段 2-AR', '2-AR-123 国产系列'],
  ['前置数字段无分隔 99AR', '99AR 021 国产实拍'],
  ['下划线分隔', 'AR_012 国产'],
  ['全角字母全角数字', 'ＡＲ１２３４ 国产无码'],
  ['全角字母加半角数字', 'ＡＲ-567 国产'],
];

// —— 云侧 TestMatchARSeriesGuard 附加命中形态 ——
const EXCLUDE_GUARD_FORMS: string[] = [
  'AR-1234',
  'AR1234 国产',
  'ar-1234',
  'ar1234',
  'ＡＲ－１２３４',
  '2-AR-123',
  '99AR 021',
  '片尾 AR 系列',
  'AR_012',
];

// —— 保留组：生产真实标题/合法番号，含 AR 内部字母，一律不得误杀 ——
const KEEP_FORMS: Array<[string, string]> = [
  ['生产夹具 ZMAR（AR 前为字母 M）', 'ZMAR-171 まるっと！尾崎えりか （BOD）'],
  ['生产夹具 START（AR 在词内部）', 'START-636 神木麗 専属デビュースタート'],
  ['生产夹具 JERA（云侧今日真实入库）', 'JERA-061 山手りん レイプ'],
  ['生产夹具 HNMG（云侧今日真实入库）', 'HNMG-002 巨臀美女 中国无码'],
  ['生产夹具 MARX（AR 前为字母 M）', 'MARX-032 新人'],
  ['英文小写 ar 非番号词', 'some ar film 2026'],
  ['ARX 前缀合法番号', 'ARX-001 4K'],
  ['小写 ar 后接字母', 'Chiar-123 系列'],
  ['数字超长段非 AR 前缀形态（≥4 位粘连不杀）', '1234AR-56 合集'],
];

// —— 云侧 TestMatchARSeriesGuard 保留侧 ——
const KEEP_GUARD_FORMS: string[] = [
  '作品标题',
  '完全主観 女教師',
  'PART-02',
  'SMART-2024 特集',
  'DEAR-123 letter',
  'underwear 1234',
];

describe('matchARSeries（云侧 f0a340b 口径移植）', () => {
  it.each(EXCLUDE_FORMS)('应排除：%s', (_desc, title) => {
    expect(matchARSeries(title)).toBe(true);
  });

  it('云侧 Guard 命中形态全排除', () => {
    for (const s of EXCLUDE_GUARD_FORMS) {
      expect(matchARSeries(s), `missed AR form: ${s}`).toBe(true);
    }
  });

  it.each(KEEP_FORMS)('应保留：%s', (_desc, title) => {
    expect(matchARSeries(title)).toBe(false);
  });

  it('云侧 Guard 保留形态全保留（防误杀）', () => {
    for (const s of KEEP_GUARD_FORMS) {
      expect(matchARSeries(s), `false positive: ${s}`).toBe(false);
    }
  });

  it('边界输入不抛错且判 false', () => {
    expect(matchARSeries('')).toBe(false);
    expect(matchARSeries('   ')).toBe(false);
    expect(matchARSeries(undefined as unknown as string)).toBe(false);
    expect(matchARSeries(null as unknown as string)).toBe(false);
  });

  it('纯正则无 /g 状态污染：连续调用结果一致（防 lastIndex 陷阱）', () => {
    const t = 'AR1234 国产剧情片';
    expect(matchARSeries(t)).toBe(true);
    expect(matchARSeries(t)).toBe(true);
    expect(matchARSeries(t)).toBe(true);
  });
});
