/**
 * @file source.test.ts
 * @description U9A9 适配器解析单测
 * @module features/magnets
 */
// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  U9A9_REFERER,
  buildU9a9SearchUrl,
  getU9a9RequestHeaders,
  isU9a9ResponseUsable,
  parseU9a9MagnetRows,
} from './source';

const HASH_A = 'a'.repeat(40);
const HASH_B = 'b'.repeat(40);

function row(title: string, href: string, size = '1.2 GB', date = '2026-12-21 12:00:00', cls = 'default'): string {
  return `<tr class="${cls}">
    <td>1</td>
    <td><a href="/torrent/${title}" title="${title}">${title}</a></td>
    <td><a href="magnet:?xt=urn:btih:${href}">Magnet</a><a href="#">Copy</a></td>
    <td>${size}</td>
    <td>${date}</td>
  </tr>`;
}

function page(rows: string): string {
  return `<html><body><table class="torrent-list"><tbody>${rows}</tbody></table></body></html>`;
}

describe('u9a9 adapter', () => {
  it('builds the search URL and headers', () => {
    expect(buildU9a9SearchUrl('SSIS-001')).toBe('https://u9a9.com/?type=2&search=SSIS-001');
    expect(buildU9a9SearchUrl('AB CD')).toBe('https://u9a9.com/?type=2&search=AB%20CD');
    expect(getU9a9RequestHeaders()).toEqual({ Accept: 'text/html', Referer: U9A9_REFERER });
  });

  it('parses table rows, filters by video code, dedupes hash and maps metadata', () => {
    const html = page([
      row('SSIS-001 1080p 中字', HASH_A, '2.5 GB', '2026-12-21 12:00:00'),
      row('SSIS-001 duplicate', HASH_A, '2.5 GB', '2026-12-21 12:00:00', 'success'),
      row('SSIS-001 720p', HASH_B, '900 MB', '2026-12-20 08:30:00', 'success'),
      row('SSIS-0010 unrelated', 'c'.repeat(40)),
      row('OTHER-999 unrelated', 'd'.repeat(40)),
    ]);

    const results = parseU9a9MagnetRows(html, 'SSIS-001');
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({
      name: 'SSIS-001 1080p 中字',
      magnet: `magnet:?xt=urn:btih:${HASH_A}`,
      size: '2.5 GB',
      sizeBytes: 2.5 * 1024 ** 3,
      date: '2026-12-21 12:00:00',
      source: 'U9A9',
      hasSubtitle: true,
      quality: '1080p',
    });
    expect(results[1]).toMatchObject({
      name: 'SSIS-001 720p',
      magnet: `magnet:?xt=urn:btih:${HASH_B}`,
      source: 'U9A9',
      quality: '720p',
    });
  });

  it('skips rows without a magnet link', () => {
    const html = page('<tr class="default"><td>1</td><td><a title="SSIS-001">x</a></td><td>no link</td><td>1 GB</td><td>2026-01-01</td></tr>');
    expect(parseU9a9MagnetRows(html, 'SSIS-001')).toEqual([]);
  });

  it('distinguishes usable result/empty pages from challenge pages', () => {
    expect(isU9a9ResponseUsable(page(''))).toBe(true);
    expect(isU9a9ResponseUsable('<html><body>没有找到相关资源</body></html>')).toBe(true);
    expect(isU9a9ResponseUsable('<html><head><title>Just a moment...</title></head><body>Just a moment...</body></html>')).toBe(false);
    expect(isU9a9ResponseUsable('<html><body>人机验证</body></html>')).toBe(false);
    expect(isU9a9ResponseUsable('')).toBe(false);
  });
});
