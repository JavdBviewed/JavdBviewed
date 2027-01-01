/**
 * @file source.ts
 * @description U9A9 磁力来源适配器：只做 URL 构造与 HTML 解析，不做网络请求
 * @module features/magnets
 */
import type { MagnetResult } from '../../domain/types';
import { detectMagnetQuality, detectMagnetSubtitle, parseSizeToBytes } from '../../application/resultMetadata';
import { matchesMagnetTitleCode } from '../titleMatch';
import { classifyPreviewFetchError } from '../../../../platform/network/errorClassifier';

export const U9A9_BASE_URL = 'https://u9a9.com';
export const U9A9_REFERER = `${U9A9_BASE_URL}/`;

export function buildU9a9SearchUrl(code: string): string {
  return `${U9A9_BASE_URL}/?type=2&search=${encodeURIComponent(code)}`;
}

/** 参考 javbuddy 的请求头：Accept + Referer */
export function getU9a9RequestHeaders(): Record<string, string> {
  return {
    Accept: 'text/html',
    Referer: U9A9_REFERER,
  };
}

/**
 * 响应是否可用：存在结果表格视为正常；否则仅当页面明确是「无结果」时视为正常。
 * 反爬/验证页或无结构异常页返回 false，交给管理器抛错进入退避；
 * 验证页判定统一走共享分类器，不再自行内联标记。
 */
export function isU9a9ResponseUsable(html: string): boolean {
  if (!html || !html.trim()) return false;
  const doc = parseU9a9Document(html);
  if (doc.querySelector('table.torrent-list')) return true;

  const text = cleanText(doc.body?.textContent || html);
  if (classifyPreviewFetchError({ text }) === 'challenge') {
    return false;
  }
  return /没有找到|找不到|暂无|无结果|未找到|no results?|nothing found/i.test(text);
}

export function parseU9a9MagnetRows(html: string, videoId: string): MagnetResult[] {
  const doc = parseU9a9Document(html);
  const rows = Array.from(
    doc.querySelectorAll<HTMLTableRowElement>(
      'table.torrent-list tbody tr.default, table.torrent-list tbody tr.success',
    ),
  );
  const results: MagnetResult[] = [];
  const seenHashes = new Set<string>();

  rows.forEach((row) => {
    const titleA = row.querySelector<HTMLAnchorElement>('td:nth-child(2) > a:nth-child(1)');
    const magnetA = row.querySelector<HTMLAnchorElement>('td:nth-child(3) a[href^="magnet:"]');
    if (!titleA || !magnetA) return;

    const name = cleanText(titleA.getAttribute('title') || titleA.textContent || '');
    const magnet = normalizeMagnet(magnetA.getAttribute('href') || '');
    if (!name || !magnet.startsWith('magnet:')) return;
    if (!matchesMagnetTitleCode(name, videoId)) return;

    const hash = extractInfoHash(magnet);
    if (hash && seenHashes.has(hash)) return;
    if (hash) seenHashes.add(hash);

    const size = cleanText(row.querySelector('td:nth-child(4)')?.textContent || '');
    const date = cleanText(row.querySelector('td:nth-child(5)')?.textContent || '');

    results.push({
      name,
      magnet,
      size,
      sizeBytes: parseSizeToBytes(size),
      date,
      source: 'U9A9',
      hasSubtitle: detectMagnetSubtitle(name),
      quality: detectMagnetQuality(name),
    });
  });

  return results;
}

function parseU9a9Document(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

function cleanText(value: string): string {
  return value.replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\s+/g, ' ').trim();
}

function normalizeMagnet(value: string): string {
  return value.replace(/&amp;/g, '&').trim();
}

function extractInfoHash(magnet: string): string {
  return magnet.match(/xt=urn:btih:([a-fA-F0-9]{32,40})/i)?.[1]?.toLowerCase() || '';
}
