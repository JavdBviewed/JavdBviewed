/**
 * @file magnetDomParsers.test.ts
 * @description JavDB 原生 / Sukebei DOM 解析的磁力 + ed2k 抽取单测
 * @module features/magnets
 */
// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { collectJavdbMagnetsFromContent, parseSukebeiMagnetRows } from './magnetDomParsers';

const ED2K_URL = 'ed2k://|file|ABC-123.mp4|2147483648|0123456789ABCDEF0123456789ABCDEF|/';
const MAGNET_URL = 'magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567';

function javdbItemHtml(inner: string): string {
  return `<div id="magnets-content"><div class="item columns">${inner}</div></div>`;
}

describe('collectJavdbMagnetsFromContent', () => {
  it('collects magnet and ed2k when both anchors exist', () => {
    document.body.innerHTML = javdbItemHtml(`
      <div class="magnet-name"><span class="name">ABC-123 双链接</span></div>
      <a href="${MAGNET_URL}">magnet</a>
      <a href="${ED2K_URL}">ed2k</a>
      <span class="meta">2.0 GB</span>
      <span class="date"><span class="time">2026-01-02</span></span>
      <div class="tags"><span class="tag">1080P</span></div>
    `);
    const content = document.querySelector('#magnets-content')!;
    const results = collectJavdbMagnetsFromContent(content);
    expect(results).toHaveLength(1);
    expect(results[0].magnet).toContain('magnet:?xt=urn:btih:');
    expect(results[0].ed2k).toBe(ED2K_URL);
    expect(results[0].name).toBe('ABC-123 双链接');
    expect(results[0].quality).toBe('1080P');
  });

  it('leaves ed2k undefined for magnet-only items', () => {
    document.body.innerHTML = javdbItemHtml(`
      <div class="magnet-name"><span class="name">ABC-123 仅磁力</span></div>
      <a href="${MAGNET_URL}">magnet</a>
    `);
    const results = collectJavdbMagnetsFromContent(document.querySelector('#magnets-content')!);
    expect(results).toHaveLength(1);
    expect(results[0].ed2k).toBeUndefined();
    expect(results[0].magnet).toContain('btih');
  });

  it('keeps ed2k-only items with empty magnet instead of dropping them', () => {
    document.body.innerHTML = javdbItemHtml(`
      <div class="magnet-name"><span class="name">ABC-123 仅ed2k</span></div>
      <a href="${ED2K_URL}">ed2k</a>
    `);
    const results = collectJavdbMagnetsFromContent(document.querySelector('#magnets-content')!);
    expect(results).toHaveLength(1);
    expect(results[0].magnet).toBe('');
    expect(results[0].ed2k).toBe(ED2K_URL);
  });

  it('drops items without name or without any download link', () => {
    document.body.innerHTML = `<div id="magnets-content">
      <div class="item columns"><a href="${MAGNET_URL}">magnet</a></div>
      <div class="item columns"><div class="magnet-name"><span class="name">无链接</span></div></div>
    </div>`;
    const results = collectJavdbMagnetsFromContent(document.querySelector('#magnets-content')!);
    expect(results).toHaveLength(0);
  });

  it('collects current SSR item[data-rank] rows and ignores ad/sort/placeholder nodes', () => {
    document.body.innerHTML = `<div id="magnets-content">
      <div class="sda-content"><a href="https://ad.example/">ad</a></div>
      <div class="magnet-sort"></div>
      <div class="item odd" data-rank="0">
        <div class="magnet-name">
          <a href="${MAGNET_URL}">
            <span class="name">ABC-123 SSR 1080P</span>
            <span class="meta">3.59GB, 2 file(s)</span>
            <div class="tags"><span class="tag">1080P</span><span class="tag">中文字幕</span></div>
          </a>
        </div>
        <div class="date"><span class="time">2026-09-20</span></div>
      </div>
      <div class="item odd" data-rank="1">
        <div class="magnet-name"><span class="name">ABC-123 SSR 720P</span></div>
        <a href="${ED2K_URL}">ed2k</a>
        <span class="meta">447MB, 1 file(s)</span>
      </div>
      <div class="item">此影片暫無網友分享磁鏈, 請耐心等待。</div>
    </div>`;
    const results = collectJavdbMagnetsFromContent(document.querySelector('#magnets-content')!);
    expect(results).toHaveLength(2);
    expect(results[0].name).toBe('ABC-123 SSR 1080P');
    expect(results[0].magnet).toContain('btih');
    expect(results[0].size).toBe('3.59 GB');
    expect(results[0].fileCount).toBe(2);
    expect(results[0].quality).toBe('1080P');
    expect(results[0].hasSubtitle).toBe(true);
    expect(results[1].magnet).toBe('');
    expect(results[1].ed2k).toBe(ED2K_URL);
  });
});

describe('parseSukebeiMagnetRows', () => {
  function sukebeiDoc(rowsHtml: string): Document {
    document.body.innerHTML = `<table><tbody>${rowsHtml}</tbody></table>`;
    return document;
  }

  it('parses magnet + ed2k row and ed2k-only row, skipping non-matching names', () => {
    const doc = sukebeiDoc(`
      <tr>
        <td></td>
        <td><a title="ABC-123 双重">detail</a></td>
        <td><a href="${MAGNET_URL}&dn=x">magnet</a></td>
        <td>2.0GB</td><td>2026-01-01 12:00</td><td>10</td><td>5</td>
      </tr>
      <tr>
        <td></td>
        <td><a title="ABC-123 仅ed2k">detail</a></td>
        <td><a href="${ED2K_URL}">ed2k</a></td>
        <td>1.5GB</td><td>2026-01-02 12:00</td><td>3</td><td>1</td>
      </tr>
      <tr>
        <td></td>
        <td><a title="ZZZ-999 不匹配">detail</a></td>
        <td><a href="${MAGNET_URL}">magnet</a></td>
        <td>1.0GB</td><td>2026-01-03 12:00</td><td>1</td><td>0</td>
      </tr>
    `);
    const results = parseSukebeiMagnetRows(doc, 'ABC-123');
    expect(results).toHaveLength(2);
    expect(results[0].ed2k).toBeUndefined();
    expect(results[0].magnet).toBe(`${MAGNET_URL}`); // & 后缀被清理
    expect(results[1].magnet).toBe('');
    expect(results[1].ed2k).toBe(ED2K_URL);
    expect(results[1].seeders).toBe(3);
  });

  it('returns nothing when videoId is missing', () => {
    const doc = sukebeiDoc(`
      <tr>
        <td></td>
        <td><a title="ABC-123 X">detail</a></td>
        <td><a href="${ED2K_URL}">ed2k</a></td>
        <td>1.5GB</td><td>2026-01-02</td><td>0</td><td>0</td>
      </tr>
    `);
    expect(parseSukebeiMagnetRows(doc, '')).toHaveLength(0);
  });
});
