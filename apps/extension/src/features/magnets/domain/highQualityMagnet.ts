/**
 * @file highQualityMagnet.ts
 * @description 高质量磁力纯判定：体积阈值 + 标题/质量组证据。
 *
 * 判定口径提炼自油猴脚本 JAV-JHS（reference/Tampermonkey/JAV-JHS.js
 * HighlightMagnetPlugin，约 3093～3126 行）：
 * - JAV-JHS 的 HIGH_QUALITY_KEYWORDS = ["4k", "-c", "-u", "-uc"]：
 *   磁力名小写后包含任一关键词即高质量（"4k" 为清晰度，"-c"/"-u"/"-uc" 为质量组后缀）；
 * - JAV-JHS 的 JavBus 分支额外把「字幕」视为证据（第二链接文本含「字幕」），
 *   JavDB 原生行也带「字幕」tag（cnsub），故字幕统一计为证据；
 * - 尺寸阈值并非出自脚本（脚本只把 size 按 GB 展示、不做过滤）：
 *   取本项目 qualityScore.ts 体积分档中「大小合理」档的起点 1GB 作为阈值，
 *   低于 1GB（含大小未知 0）仅靠名称证据命中。
 *
 * 相对脚本的边界收紧（脚本用简单 includes，这里避免误命中）：
 * - "4k" 要求前面不紧贴数字：避开 "14K"、"64Kbps" 这类数字串；
 * - 组后缀 "-c"/"-u"/"-uc" 要求后面是边界（结尾或非字母数字）：
 *   避开 "-cp"、"-ck"、"-censored" 等把普通单词开头吞进组标记。
 *
 * @module features/magnets
 */
import type { MagnetResult } from './types';

/** 高质量体积阈值（字节）：sizeBytes ≥ 1GB 视为高质量；阈值改动请同步回归测试 */
export const HIGH_QUALITY_MIN_SIZE_BYTES: number = 1024 * 1024 * 1024;

/**
 * 标题/质量组证据模式（出处 JAV-JHS：HIGH_QUALITY_KEYWORDS + JavBus 字幕口径）。
 * 在「quality + name + 字幕标记」拼接的小写文本上逐一匹配。
 */
export const HIGH_QUALITY_NAME_EVIDENCE: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: '4K 清晰度', pattern: /(?<![0-9])(?:4\s*k|uhd|2160\s*p)(?![a-z0-9])/i },
  { label: '质量组标记', pattern: /-(?:uc|u|c)(?![a-z0-9])/i },
  { label: '字幕', pattern: /字幕|中字/i },
];

/**
 * 判断单条磁力是否「高质量」。
 *
 * 规则（出处见文件头注释，源自 JAV-JHS）：
 * 1. sizeBytes ≥ {@link HIGH_QUALITY_MIN_SIZE_BYTES}（1GB，大小未知视为不满足）；或
 * 2. quality / name / hasSubtitle 拼成的文本命中 {@link HIGH_QUALITY_NAME_EVIDENCE}
 *    任一证据模式（4K/UHD/2160p、质量组后缀 -c/-u/-uc、字幕/中字）。
 *
 * @param result - 磁力结果；sizeBytes 非有限值按 0 处理（与 qualityScore 口径一致）
 * @returns 命中任一高质量证据时为 true
 */
export function isHighQualityMagnet(result: MagnetResult): boolean {
  if (Number.isFinite(result.sizeBytes) && result.sizeBytes >= HIGH_QUALITY_MIN_SIZE_BYTES) {
    return true;
  }
  const haystack = [
    result.quality || '',
    result.name || '',
    result.hasSubtitle ? '字幕 中字' : '',
  ].join(' ').toLowerCase();
  return HIGH_QUALITY_NAME_EVIDENCE.some(({ pattern }) => pattern.test(haystack));
}