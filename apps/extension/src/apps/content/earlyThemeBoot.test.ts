/**
 * @file earlyThemeBoot.test.ts
 * @description 早期主题预涂 TS 侧的纯逻辑：镜像读写、预涂样式文本、无窗口时的降级
 * @module apps/content
 *
 * 预涂本身由静态脚本 assets/early-theme-boot.js 在 document_start 同步执行：
 * 那个文件的行为在 tests/extension-e2e/earlyThemeBoot.spec.ts（真浏览器）里验；
 * 文档级断言（跟随站点主题回写镜像）在 tests/dom/earlyThemeBoot.test.ts。
 */
import { describe, expect, it } from 'vitest';

import {
  EARLY_THEME_MIRROR_KEY,
  EARLY_THEME_STYLE_ID,
  buildEarlyThemeCss,
  readThemeMirror,
  resolvePageStorage,
  writeThemeMirror,
  type KeyValueStorage,
} from './earlyThemeBoot';

function memoryStorage(seed: Record<string, string> = {}): KeyValueStorage & { map: Map<string, string> } {
  const map = new Map(Object.entries(seed));
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

describe('早期主题镜像', () => {
  it('镜像键与样式节点 id 固定，改动要连带改掉页面里已经写下的值', () => {
    expect(EARLY_THEME_MIRROR_KEY).toBe('javdb-ext-site-theme-mirror');
    expect(EARLY_THEME_STYLE_ID).toBe('javdb-ext-early-theme-style');
  });

  it('readThemeMirror 只认 light / dark，其余（含垃圾值）当没镜像', () => {
    expect(readThemeMirror(memoryStorage({ [EARLY_THEME_MIRROR_KEY]: 'dark' }))).toBe('dark');
    expect(readThemeMirror(memoryStorage({ [EARLY_THEME_MIRROR_KEY]: 'light' }))).toBe('light');
    expect(readThemeMirror(memoryStorage({ [EARLY_THEME_MIRROR_KEY]: 'Dark' }))).toBeNull();
    expect(readThemeMirror(memoryStorage())).toBeNull();
    expect(readThemeMirror(null)).toBeNull();
  });

  it('readThemeMirror 遇到存储抛错返回 null，不把异常抛给后续脚本', () => {
    const throwing: KeyValueStorage = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {},
    };
    expect(readThemeMirror(throwing)).toBeNull();
  });

  it('writeThemeMirror 不变不写、变了才写，空主题保留旧镜像', () => {
    const storage = memoryStorage({ [EARLY_THEME_MIRROR_KEY]: 'dark' });
    let writes = 0;
    const counted: KeyValueStorage = {
      getItem: storage.getItem,
      setItem: (key, value) => {
        writes += 1;
        storage.setItem(key, value);
      },
    };

    expect(writeThemeMirror(counted, 'dark')).toBe(false);
    expect(writes).toBe(0);

    expect(writeThemeMirror(counted, 'light')).toBe(true);
    expect(writes).toBe(1);
    expect(storage.map.get(EARLY_THEME_MIRROR_KEY)).toBe('light');

    // 站点当前没有合法主题属性时不要清镜像：清掉等于把下一次的预涂一起丢了
    expect(writeThemeMirror(counted, null)).toBe(false);
    expect(storage.map.get(EARLY_THEME_MIRROR_KEY)).toBe('light');
  });

  it('writeThemeMirror 存储抛错时返回 false，不抛异常', () => {
    const throwing: KeyValueStorage = {
      getItem: () => null,
      setItem: () => {
        throw new Error('quota');
      },
    };
    expect(writeThemeMirror(throwing, 'dark')).toBe(false);
  });
});

describe('预涂样式文本', () => {
  const css = buildEarlyThemeCss();

  it('明暗两条都按根属性出 color-scheme', () => {
    expect(css).toBe('html[data-theme="light"]{color-scheme:light;}html[data-theme="dark"]{color-scheme:dark;}');
  });

  it('只碰颜色语义，不接管原站布局与配色', () => {
    // 这个样式要在首帧生效，一旦声明布局或背景色就会与原站 CSS 抢同一批属性，多一次跳变
    for (const banned of ['background', 'margin', 'padding', 'display', 'position', 'transform', '!important']) {
      expect(css).not.toContain(banned);
    }
  });
});

describe('早期引导降级', () => {
  it('node 环境（无 window）拿不到页面存储，返回 null 而不是抛错', () => {
    expect(resolvePageStorage()).toBeNull();
  });
});