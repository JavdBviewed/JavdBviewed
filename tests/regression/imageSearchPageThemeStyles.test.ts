/**
 * @file imageSearchPageThemeStyles.test.ts
 * @description 识图页主题与容器间距回归测试
 * @module tests/regression
 */
import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '../..');

function read(relativePath: string): string {
  return fs.readFileSync(path.resolve(root, relativePath), 'utf8');
}

describe('image search page theme styles', () => {
  const markup = read('apps/extension/src/dashboard/partials/tabs/image-search.html');
  const styles = read('apps/extension/src/dashboard/styles/05-pages/imageSearch.css');

  it('keeps consistent page padding and vertical gaps between containers', () => {
    const pageRule = styles.match(/\.image-search-page\s*\{[\s\S]*?\}/)?.[0] ?? '';
    expect(pageRule).toContain('padding: 24px !important;');
    expect(pageRule).toContain('gap: 20px;');
    expect(styles).toMatch(/\.image-search-columns\s*\{[\s\S]*?gap:\s*24px;/);
  });

  it('uses the shared hero/eyebrow visual language', () => {
    expect(markup).toContain('class="image-search-hero-copy"');
    expect(markup).toContain('class="image-search-hero-mark"');

    const heroRule = styles.match(/\.image-search-hero\s*\{[\s\S]*?\}/)?.[0] ?? '';
    expect(heroRule).toContain('padding: 2px 2px 18px;');
    expect(heroRule).toContain('border-bottom: 1px solid var(--image-search-border);');

    const eyebrowRule = styles.match(/\.image-search-eyebrow\s*\{[\s\S]*?\}/)?.[0] ?? '';
    expect(eyebrowRule).toContain('border-radius: 999px;');
    expect(eyebrowRule).toContain('font-size: 11px;');
    expect(eyebrowRule).toContain('font-weight: 800;');
    expect(eyebrowRule).toContain('background: color-mix');

    const titleRule = styles.match(/\.image-search-hero h3\s*\{[\s\S]*?\}/)?.[0] ?? '';
    expect(titleRule).toContain('font-size: 23px;');
    expect(titleRule).toContain('font-weight: 800;');
  });

  it('uses dashboard theme variables instead of hard-coded light surfaces', () => {
    expect(styles).not.toContain('var(--surface, #fff)');
    expect(styles).not.toContain('var(--line,');
    expect(styles).not.toContain('var(--text-1,');
    expect(styles).toContain('background: var(--surface-primary);');
    expect(styles).toContain('color: var(--text-primary);');
  });
});