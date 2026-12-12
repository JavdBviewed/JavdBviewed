/**
 * @file resultMetadata.ts
 * @description resultMetadata
 * @module features/magnets
 */
import { appendMagnetResults, extractMagnetHash } from './resultMerge';
import type { MagnetResult } from '../domain/types';

const ZH_REGEX = /中文|字幕|中字|(-|_)c(?!d)/i;

export function parseSizeToBytes(sizeStr: string): number {
  const match = sizeStr.match(/([0-9.]+)\s*(TB|GB|MB|KB|B)/i);
  if (!match) return 0;
  const size = parseFloat(match[1]);
  const unit = (match[2] || 'B').toUpperCase() as 'TB' | 'GB' | 'MB' | 'KB' | 'B';
  const multipliers: Record<string, number> = {
    TB: 1024 * 1024 * 1024 * 1024,
    GB: 1024 * 1024 * 1024,
    MB: 1024 * 1024,
    KB: 1024,
    B: 1,
  };
  return size * (multipliers[unit] || 0);
}

export function detectMagnetSubtitle(name: string): boolean {
  return ZH_REGEX.test(name);
}

export function detectMagnetQuality(name: string): string | undefined {
  const qualityPatterns = [
    { pattern: /4K|2160p/i, quality: '4K' },
    { pattern: /1080p/i, quality: '1080p' },
    { pattern: /720p/i, quality: '720p' },
    { pattern: /480p/i, quality: '480p' },
  ];

  for (const { pattern, quality } of qualityPatterns) {
    if (pattern.test(name)) {
      return quality;
    }
  }

  return undefined;
}

export function isCrackedVersion(name: string): boolean {
  const crackKeywords = ['破解', 'crack', 'uncensored', '无码', '無碼', 'leaked'];
  const normalizedName = name.toLowerCase();
  return crackKeywords.some(keyword => normalizedName.includes(keyword.toLowerCase()));
}

/**
 * LTX 标识正则：独立词元 `LTX`，大小写不敏感。
 *
 * 边界判据是前后都不能紧贴 ASCII 字母或数字：
 * - 命中：`[LTX]`、`LTX-增强`、`xxx.LTX.mkv`、`ltx`（小写）、`LTX 增强`
 * - 不命中：`LTX2`（二代写法）、`ALTSX`（与前面的字母粘连）、`LTXX`（延伸成别的词）
 *
 * 不用 `includes('ltx')` 的原因：三个字母太常见，粘连写法（`ALTSX`）会被误判成
 * 「经过 LTX 模型处理」，从而给无关资源加分。
 */
const LTX_TOKEN_REGEX = /(?<![A-Za-z0-9])LTX(?![A-Za-z0-9])/i;

/**
 * 判断文件名/标题里是否带 LTX 处理标识
 *
 * LTX 是模型处理过的版本，用户更偏好，质量评分会据此加权（见 qualityScore.ts）。
 *
 * @param name - 磁力文件名或标题；空串返回 false
 * @returns 出现独立 `LTX` 词元时为 true
 */
export function isLtxEnhanced(name: string): boolean {
  if (!name) return false;
  return LTX_TOKEN_REGEX.test(name);
}

export function parseRelativeMagnetDate(relativeStr: string, baseDate = new Date()): string {
  const date = new Date(baseDate.getTime());
  const lowerStr = relativeStr.toLowerCase();
  const match = lowerStr.match(/(\d+)\s*(minute|hour|day|week|month|year)s?\s*ago/);
  if (!match) return '2024-01-01';

  const amount = parseInt(match[1]);
  const unit = match[2];
  switch (unit) {
    case 'minute':
      date.setMinutes(date.getMinutes() - amount);
      break;
    case 'hour':
      date.setHours(date.getHours() - amount);
      break;
    case 'day':
      date.setDate(date.getDate() - amount);
      break;
    case 'week':
      date.setDate(date.getDate() - amount * 7);
      break;
    case 'month':
      date.setMonth(date.getMonth() - amount);
      break;
    case 'year':
      date.setFullYear(date.getFullYear() - amount);
      break;
  }

  return date.toISOString().split('T')[0];
}

export function normalizeMagnetDate(dateStr: string, source: string, baseDate = new Date()): string {
  if (!dateStr) return '';

  switch (source) {
    case 'JavDB':
    case 'Sukebei':
      return dateStr;
    case 'BTdig':
      return parseRelativeMagnetDate(dateStr, baseDate);
    case 'BTSOW':
      if (dateStr.includes('ago') || dateStr.includes('found')) {
        return parseRelativeMagnetDate(dateStr, baseDate);
      }
      return dateStr;
    default:
      return dateStr;
  }
}

export function getVideoIdMatchCandidates(videoId: string): string[] {
  const normalizedVideoId = String(videoId || '').toUpperCase();
  const candidates = new Set<string>([normalizedVideoId]);
  const compact = normalizedVideoId.replace(/[^A-Z0-9]/g, '');

  const fc2Match = compact.match(/^FC2(?:PPV)?(\d+)$/);
  if (fc2Match) {
    const numericId = fc2Match[1];
    candidates.add(`FC2-${numericId}`);
    candidates.add(`FC2PPV${numericId}`);
    candidates.add(`FC2-PPV-${numericId}`);
    candidates.add(`FC2 PPV ${numericId}`);
  }

  return Array.from(candidates).filter(Boolean);
}

export function isValidMagnetResultName(name: string, videoId: string): boolean {
  if (!name || !videoId) return false;
  const normalizedName = name.toUpperCase();
  const candidates = getVideoIdMatchCandidates(videoId);
  return candidates.some((candidate) => normalizedName.includes(candidate));
}

export function deduplicateMagnetResults(results: MagnetResult[]): MagnetResult[] {
  const uniqueResults: MagnetResult[] = [];
  appendMagnetResults(uniqueResults, results);
  return uniqueResults;
}

export function sortMagnetResults(results: MagnetResult[]): MagnetResult[] {
  return results.sort((a, b) => {
    if (a.hasSubtitle && !b.hasSubtitle) return -1;
    if (!a.hasSubtitle && b.hasSubtitle) return 1;

    const aIsCracked = isCrackedVersion(a.name);
    const bIsCracked = isCrackedVersion(b.name);
    if (aIsCracked && !bIsCracked) return -1;
    if (!aIsCracked && bIsCracked) return 1;

    if (a.sizeBytes !== b.sizeBytes) {
      return b.sizeBytes - a.sizeBytes;
    }

    if (a.date && b.date) {
      return new Date(b.date).getTime() - new Date(a.date).getTime();
    }

    return (b.seeders || 0) - (a.seeders || 0);
  });
}

export function extractHashFromMagnet(magnet: string): string {
  return extractMagnetHash(magnet);
}
