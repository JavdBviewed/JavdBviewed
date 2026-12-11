/**
 * @file earlyThemeBootManifest.test.ts
 * @description 构建期补条目：位置、时机、站点段派生与幂等
 * @module scripts
 */
import { describe, expect, it } from 'vitest';

import { EARLY_THEME_BOOT_FILE, withEarlyThemeBootEntry } from './earlyThemeBootManifest';

const MAIN_MATCHES = ['*://*.javbus.com/*', '*://*.javdb.com/*', 'https://missav.ws/*'];

function manifestWith(matches: string[] = MAIN_MATCHES) {
  return {
    manifest_version: 3,
    content_scripts: [
      { matches, js: ['assets/index.ts-loader-abc123.js'], run_at: 'document_end', css: ['assets/index.css'] },
      { matches: ['*://115.com/*'], js: ['assets/drive115-content.ts-loader-def.js'], run_at: 'document_end' },
    ],
  };
}

describe('withEarlyThemeBootEntry', () => {
  it('在主条目之后插入预涂条目，run_at 为 document_start', () => {
    const patched = withEarlyThemeBootEntry(manifestWith());

    const early = patched.content_scripts[1];
    expect(early.js).toEqual([EARLY_THEME_BOOT_FILE]);
    expect(early.run_at).toBe('document_start');
    expect(patched.content_scripts[0].js).toContain('assets/index.ts-loader-abc123.js');
    expect(patched.content_scripts).toHaveLength(3);
  });

  it('站点 matches 逐条派生自主条目（加镜像域只改一处）', () => {
    const patched = withEarlyThemeBootEntry(manifestWith());

    expect(patched.content_scripts[1].matches).toEqual(MAIN_MATCHES);
    // 副本而非同一引用：后续若有人就地改主条目，不会连带改掉预涂条目
    expect(patched.content_scripts[1].matches).not.toBe(patched.content_scripts[0].matches);
  });

  it('重复补条目不会堆出第二条（重建产物幂等）', () => {
    const once = withEarlyThemeBootEntry(manifestWith());
    const twice = withEarlyThemeBootEntry(once);

    expect(twice.content_scripts.filter((entry) => entry.js?.includes(EARLY_THEME_BOOT_FILE))).toHaveLength(1);
    expect(twice.content_scripts).toHaveLength(3);
  });

  it('不改动入参 manifest', () => {
    const input = manifestWith();
    withEarlyThemeBootEntry(input);

    expect(input.content_scripts).toHaveLength(2);
    expect(input.content_scripts.some((entry) => entry.js?.includes(EARLY_THEME_BOOT_FILE))).toBe(false);
  });

  it('主条目缺失或没有 matches 时抛错，不静默补一条空条目', () => {
    expect(() => withEarlyThemeBootEntry({ content_scripts: [] })).toThrow(/主内容脚本条目缺失/);
    expect(() => withEarlyThemeBootEntry({ content_scripts: [{ js: ['a.js'] }] })).toThrow(/主内容脚本条目缺失/);
    expect(() => withEarlyThemeBootEntry({})).toThrow(/主内容脚本条目缺失/);
  });
});