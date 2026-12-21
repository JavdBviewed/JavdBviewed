/**
 * @file magnetDomParsers.ts
 * @description JavDB 原生 / Sukebei 结果页 DOM 解析（磁力 + ed2k 抽取），纯函数便于单测
 * @module features/magnets
 */
import {
  detectMagnetQuality,
  detectMagnetSubtitle,
  isValidMagnetResultName,
  normalizeMagnetDate,
  parseSizeToBytes,
} from '../application/resultMetadata';
import { parseFileCount } from '../application/magnetFusionModel';
import type { MagnetResult } from '../domain/types';
import { selectNativeMagnetRows } from './nativeMagnetRows';

/** 读取非特殊协议链接（ed2k 等），避免浏览器/ jsdom 对 href 的规范化差异 */
function getRawHref(element: Element | null | undefined): string {
  return element?.getAttribute('href')?.trim() || '';
}

/**
 * 收集 JavDB 原生磁力区块条目（与原生行选择器共用同一套命中规则，
 * 同时覆盖历史 .item.columns.is-desktop 与现行 SSR .item[data-rank] 形态）。
 * 条目有效性：有名称且有磁力链接或 ed2k 链接之一。
 */
export function collectJavdbMagnetsFromContent(magnetContent: Element): MagnetResult[] {
  const results: MagnetResult[] = [];

  selectNativeMagnetRows(magnetContent).forEach((item) => {
    try {
      const nameElement = item.querySelector('.magnet-name .name');
      const magnetLink = item.querySelector('a[href^="magnet:"]');
      const ed2kLink = item.querySelector('a[href^="ed2k://"]');
      const metaElement = item.querySelector('.meta');
      const dateElement = item.querySelector('.date .time');
      const tagsElements = item.querySelectorAll('.tags .tag');

      if (nameElement && (magnetLink || ed2kLink)) {
        const name = nameElement.textContent?.trim() || '';
        const magnet = magnetLink ? (magnetLink as HTMLAnchorElement).href : '';
        const ed2k = getRawHref(ed2kLink);
        const meta = metaElement?.textContent?.trim() || '';
        const fileCount = parseFileCount(meta);
        const date = dateElement?.textContent?.trim() || '';

        // 解析文件大小
        const sizeMatch = meta.match(/([0-9.]+)\s*(GB|MB|KB|TB)/i);
        const size = sizeMatch ? `${sizeMatch[1]} ${sizeMatch[2]}` : '';

        // 检查标签
        let hasSubtitle = false;
        let quality = '';

        tagsElements.forEach(tag => {
          const tagText = tag.textContent?.trim() || '';
          if (tagText.includes('字幕') || tagText.includes('subtitle')) {
            hasSubtitle = true;
          }
          if (tagText.includes('高清') || tagText.includes('HD')) {
            quality = 'HD';
          }
          if (tagText.includes('1080P') || tagText.includes('1080p')) {
            quality = '1080P';
          }
          if (tagText.includes('720P') || tagText.includes('720p')) {
            quality = '720P';
          }
          if (tagText.includes('4K')) {
            quality = '4K';
          }
        });

        results.push({
          name,
          magnet,
          ed2k: ed2k || undefined,
          size,
          sizeBytes: parseSizeToBytes(size),
          date: normalizeMagnetDate(date, 'JavDB'),
          seeders: 0, // JavDB不提供种子数
          leechers: 0,
          source: 'JavDB',
          hasSubtitle,
          quality,
          fileCount,
        });
      }
    } catch {
      // 单条解析失败跳过，由调用方汇总日志
    }
  });

  return results;
}

/**
 * 解析 Sukebei 搜索结果表格行（磁力 + ed2k）。
 * 条目有效性：有名称且有磁力链接或 ed2k 链接之一，且名称匹配番号。
 */
export function parseSukebeiMagnetRows(doc: Document, videoId: string): MagnetResult[] {
  const results: MagnetResult[] = [];

  doc.querySelectorAll('tbody tr').forEach((row) => {
    const nameElement = row.querySelector('td:nth-child(2) a[title]');
    const magnetElement = row.querySelector('a[href^="magnet:"]');
    const ed2kElement = row.querySelector('a[href^="ed2k://"]');
    const sizeElement = row.querySelector('td:nth-child(4)');
    const dateElement = row.querySelector('td:nth-child(5)');
    const seedersElement = row.querySelector('td:nth-child(6)');
    const leechersElement = row.querySelector('td:nth-child(7)');

    if (nameElement && (magnetElement || ed2kElement)) {
      const name = (nameElement.getAttribute('title') || nameElement.textContent?.trim() || '').replace(/[\u200B-\u200D\uFEFF]/g, '');
      const magnet = magnetElement ? (magnetElement as HTMLAnchorElement).href.split('&')[0] : ''; // 清理磁力链接
      const ed2k = getRawHref(ed2kElement);
      const size = sizeElement?.textContent?.trim() || '';
      const date = dateElement?.textContent?.trim().split(' ')[0] || '';
      const seeders = parseInt(seedersElement?.textContent?.trim() || '0', 10);
      const leechers = parseInt(leechersElement?.textContent?.trim() || '0', 10);

      let isValid = true;
      try {
        isValid = isValidMagnetResultName(name, videoId);
      } catch {
        isValid = true;
      }

      if (isValid) {
        results.push({
          name,
          magnet,
          ed2k: ed2k || undefined,
          size,
          sizeBytes: parseSizeToBytes(size),
          date: normalizeMagnetDate(date, 'Sukebei'),
          seeders,
          leechers,
          source: 'Sukebei',
          hasSubtitle: detectMagnetSubtitle(name),
          quality: detectMagnetQuality(name),
          fileCount: parseFileCount(row.textContent || ''),
        });
      }
    }
  });

  return results;
}
