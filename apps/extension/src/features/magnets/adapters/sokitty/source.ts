/**
 * @file source.ts
 * @description SoKitty 磁力来源适配器：只做 URL 构造与 HTML 解析，不做网络请求
 * @module features/magnets
 */
import type { MagnetResult } from '../../domain/types';
import { detectMagnetQuality, detectMagnetSubtitle, parseSizeToBytes } from '../../application/resultMetadata';
import { classifyPreviewFetchError } from '../../../../platform/network/errorClassifier';

export const SOKITTY_BASE_URL = 'https://w1.sokitty.me';
export const SOKITTY_REFERER = `${SOKITTY_BASE_URL}/`;

export function buildSokittySearchUrl(code: string): string {
  return `${SOKITTY_BASE_URL}/search?key=${encodeURIComponent(code)}`;
}

/** 参考 javbuddy 的请求头：仅 Referer */
export function getSokittyRequestHeaders(): Record<string, string> {
  return {
    Referer: SOKITTY_REFERER,
  };
}

export function isSokittyResponseUsable(html: string): boolean {
  if (!html || !html.trim()) return false;
  const doc = parseSokittyDocument(html);
  if (doc.querySelector('.panel.search-panel')) return true;

  const text = cleanText(doc.body?.textContent || html);
  // 验证页判定统一走共享分类器，不再自行内联标记
  if (classifyPreviewFetchError({ text }) === 'challenge') {
    return false;
  }
  return /没有找到|找不到|暂无|无结果|未找到|no results?|nothing found/i.test(text);
}

export function parseSokittyMagnetRows(html: string, videoId: string): MagnetResult[] {
  const doc = parseSokittyDocument(html);
  const panels = Array.from(doc.querySelectorAll<HTMLElement>('.panel.search-panel'));
  const keywordNorm = normalizeTitle(videoId);
  const results: MagnetResult[] = [];
  const seenHashes = new Set<string>();

  panels.forEach((panel) => {
    // 页面里部分 panel 的标题链接指向播放页（c1.sokitty.me?id=...），只取 /bt/<hash> 的那一条
    const titleA = Array.from(panel.querySelectorAll<HTMLAnchorElement>('h3.panel-title > a.list-title'))
      .find(link => Boolean(extractSokittyHash(link.getAttribute('href') || '')));
    if (!titleA) return;

    const hash = extractSokittyHash(titleA.getAttribute('href') || '');
    if (!hash || seenHashes.has(hash)) return;

    const name = cleanText(titleA.textContent || titleA.getAttribute('title') || '');
    if (!name) return;
    if (keywordNorm && !normalizeTitle(name).includes(keywordNorm)) return;

    const infoItems = Array.from(panel.querySelectorAll('.panel-footer .info-item'))
      .map(item => cleanText(item.textContent || ''));
    const size = infoItems[0] || '';
    const fileCountMatch = infoItems[1]?.match(/(\d+)/);
    const date = infoItems[2] || '';

    seenHashes.add(hash);
    results.push({
      name,
      magnet: `magnet:?xt=urn:btih:${hash}`,
      size,
      sizeBytes: parseSizeToBytes(size),
      date,
      source: 'SoKitty',
      hasSubtitle: detectMagnetSubtitle(name),
      quality: detectMagnetQuality(name),
      fileCount: fileCountMatch ? Number(fileCountMatch[1]) : undefined,
    });
  });

  return results;
}

/** 从 /bt/<hash> 或绝对 URL 中提取合法 btih（仅接受 32/40 位十六进制，过滤非 hash 路径） */
export function extractSokittyHash(href: string): string {
  const rawHref = String(href || '').trim();
  if (!rawHref) return '';

  let pathname = rawHref;
  if (/^https?:\/\//i.test(rawHref)) {
    try {
      pathname = new URL(rawHref).pathname;
    } catch {
      return '';
    }
  } else {
    pathname = rawHref.split(/[?#]/)[0];
  }

  if (!pathname.startsWith('/bt/')) return '';
  const rawHash = pathname.slice('/bt/'.length).replace(/\/+$/, '').trim();
  return isValidSokittyHash(rawHash) ? rawHash.toLowerCase() : '';
}

function parseSokittyDocument(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

function isValidSokittyHash(value: string): boolean {
  return /^(?:[a-fA-F0-9]{32}|[a-fA-F0-9]{40})$/.test(value);
}

function normalizeTitle(value: string): string {
  return String(value || '').toUpperCase().replace(/[-_\s]/g, '');
}

function cleanText(value: string): string {
  return value.replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\s+/g, ' ').trim();
}
