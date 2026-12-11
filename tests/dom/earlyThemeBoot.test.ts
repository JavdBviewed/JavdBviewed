/**
 * @file earlyThemeBoot.test.ts
 * @description 早期主题预涂的回写面：跟随站点主题把镜像写进本域存储
 * @module tests/dom
 *
 * 首帧上装（同步打属性、挂预涂样式）由静态脚本 assets/early-theme-boot.js 负责，
 * 在 tests/extension-e2e/earlyThemeBoot.spec.ts 的真浏览器用例里验。
 */
import { afterEach, describe, expect, it } from 'vitest';

import {
  EARLY_THEME_MIRROR_KEY,
  readThemeMirror,
  trackSiteTheme,
  type KeyValueStorage,
} from '../../apps/extension/src/apps/content/earlyThemeBoot';

function memoryStorage(seed: Record<string, string> = {}): KeyValueStorage {
  const map = new Map(Object.entries(seed));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

/** 等 MutationObserver 的回调送达（jsdom 里是微任务队列之后的批）。 */
function flushMutations(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

const stops: Array<() => void> = [];

function track(doc: Document, storage: KeyValueStorage): void {
  stops.push(trackSiteTheme(doc, storage));
}

afterEach(() => {
  while (stops.length > 0) {
    const stop = stops.pop();
    stop?.();
  }
  document.documentElement.removeAttribute('data-theme');
});

describe('跟随站点主题回写镜像', () => {
  it('站点脚本晚到、把主题设成暗色后，镜像跟着变（下一次刷新才有正确首帧）', async () => {
    const storage = memoryStorage();
    track(document, storage);

    document.documentElement.setAttribute('data-theme', 'dark');
    await flushMutations();

    expect(readThemeMirror(storage)).toBe('dark');
  });

  it('站点把主题切回亮色时镜像同步改回', async () => {
    const storage = memoryStorage({ [EARLY_THEME_MIRROR_KEY]: 'dark' });
    track(document, storage);

    document.documentElement.setAttribute('data-theme', 'light');
    await flushMutations();

    expect(readThemeMirror(storage)).toBe('light');
  });

  it('挂上时页面已经有主题，先按当前值对齐一次镜像', () => {
    const storage = memoryStorage();
    document.documentElement.setAttribute('data-theme', 'dark');

    track(document, storage);

    expect(readThemeMirror(storage)).toBe('dark');
  });

  it('非法属性值不写镜像，也不清掉已有的镜像', async () => {
    const storage = memoryStorage({ [EARLY_THEME_MIRROR_KEY]: 'dark' });
    track(document, storage);

    document.documentElement.setAttribute('data-theme', 'sepia');
    await flushMutations();

    expect(readThemeMirror(storage)).toBe('dark');
  });

  it('值没变时不重复写存储（站点脚本反复重设属性不制造写操作）', async () => {
    const writes: string[] = [];
    const inner = memoryStorage({ [EARLY_THEME_MIRROR_KEY]: 'dark' });
    const counted: KeyValueStorage = {
      getItem: inner.getItem,
      setItem: (key, value) => {
        writes.push(value);
        inner.setItem(key, value);
      },
    };
    track(document, counted);

    document.documentElement.setAttribute('data-theme', 'dark');
    await flushMutations();
    document.documentElement.setAttribute('data-theme', 'dark');
    await flushMutations();

    expect(writes).toEqual([]);
  });

  it('停止函数摘掉观察器后不再写镜像', async () => {
    const storage = memoryStorage();
    const stop = trackSiteTheme(document, storage);
    stop();

    document.documentElement.setAttribute('data-theme', 'dark');
    await flushMutations();

    expect(readThemeMirror(storage)).toBeNull();
  });

  it('没有文档时不注册任何东西，返回空停止函数', () => {
    const stop = trackSiteTheme(null, memoryStorage());

    expect(typeof stop).toBe('function');
    expect(() => stop()).not.toThrow();
  });
});