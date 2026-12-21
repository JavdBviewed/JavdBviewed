/**
 * @file source.test.ts
 * @description SoKitty 适配器解析单测
 * @module features/magnets
 */
// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  SOKITTY_REFERER,
  buildSokittySearchUrl,
  extractSokittyHash,
  getSokittyRequestHeaders,
  isSokittyResponseUsable,
  parseSokittyMagnetRows,
} from './source';

const HASH_A = 'a'.repeat(40);
const HASH_B = '0123456789abcdef0123456789abcdef'; // 32 位

function panel(options: {
  href: string;
  title: string;
  size?: string;
  files?: string;
  date?: string;
  extraLink?: string;
}): string {
  const extra = options.extraLink ? `<a class="list-title" href="${options.extraLink}">play</a>` : '';
  return `<div class="panel search-panel">
    <h3 class="panel-title"><a class="list-title" href="${options.extraLink ?? options.href}">${options.title}</a>${options.extraLink ? `<a class="list-title" href="${options.href}">${options.title}</a>` : ''}${extra}</h3>
    <div class="panel-footer">
      <span class="info-item">${options.size ?? '1.5 GB'}</span>
      <span class="info-item">${options.files ?? '2 ファイル'}</span>
      <span class="info-item">${options.date ?? '2026-12-20'}</span>
    </div>
  </div>`;
}

describe('sokitty adapter', () => {
  it('builds the search URL and headers', () => {
    expect(buildSokittySearchUrl('SSIS-001')).toBe('https://w1.sokitty.me/search?key=SSIS-001');
    expect(getSokittyRequestHeaders()).toEqual({ Referer: SOKITTY_REFERER });
  });

  it('extracts only valid hex hashes from /bt/ paths', () => {
    expect(extractSokittyHash(`/bt/${HASH_A}`)).toBe(HASH_A);
    expect(extractSokittyHash(`https://w1.sokitty.me/bt/${HASH_A}?x=1`)).toBe(HASH_A);
    expect(extractSokittyHash(`/bt/${HASH_B}`)).toBe(HASH_B);
    expect(extractSokittyHash('/bt/一ヶ月間の禁欲の果てに')).toBe('');
    expect(extractSokittyHash('/bt/not-hex-hash')).toBe('');
    expect(extractSokittyHash('https://c1.sokitty.me?id=123')).toBe('');
    expect(extractSokittyHash('/bt/')).toBe('');
  });

  it('parses panels, skips non-hash paths and filters by title', () => {
    const html = [
      panel({ href: `/bt/${HASH_A}`, title: 'SSIS-001 1080p 中字', size: '3.1 GB', files: '4 ファイル', date: '2026-12-21' }),
      panel({ href: '/bt/一ヶ月間の禁欲の果てに', title: 'SSIS-001 invalid path' }),
      panel({ href: '/bt/cccccccccccccccccccccccccccccccccccccccc', title: 'OTHER-999 unrelated' }),
      // 第一个标题链接指向播放页，第二个才是 /bt/<hash>
      panel({ href: `/bt/${HASH_B}`, title: 'SSIS-001 720p', extraLink: 'https://c1.sokitty.me?id=99', size: '1.0 GB', files: '1 ファイル' }),
    ].join('');

    const results = parseSokittyMagnetRows(html, 'SSIS-001');
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({
      name: 'SSIS-001 1080p 中字',
      magnet: `magnet:?xt=urn:btih:${HASH_A}`,
      size: '3.1 GB',
      sizeBytes: 3.1 * 1024 ** 3,
      date: '2026-12-21',
      source: 'SoKitty',
      hasSubtitle: true,
      quality: '1080p',
      fileCount: 4,
    });
    expect(results[1]).toMatchObject({
      name: 'SSIS-001 720p',
      magnet: `magnet:?xt=urn:btih:${HASH_B}`,
      source: 'SoKitty',
      fileCount: 1,
    });
  });

  it('distinguishes usable pages from challenge pages', () => {
    expect(isSokittyResponseUsable(panel({ href: `/bt/${HASH_A}`, title: 'SSIS-001' }))).toBe(true);
    expect(isSokittyResponseUsable('<html><body>暂无结果</body></html>')).toBe(true);
    expect(isSokittyResponseUsable('<html><head><title>Just a moment...</title></head><body>Just a moment...</body></html>')).toBe(false);
    expect(isSokittyResponseUsable('')).toBe(false);
  });
});
