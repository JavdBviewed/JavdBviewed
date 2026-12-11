/**
 * @file theme.test.ts
 * @description 日夜主题判据：取值校验、默认收敛、根属性读取三种口径
 * @module shared/theme
 */
import { describe, expect, it } from 'vitest';

import {
  THEMES,
  THEME_ATTRIBUTE,
  THEME_STORAGE_KEY,
  isTheme,
  normalizeTheme,
  readThemeAttribute,
} from './theme';

/** 只实现 getAttribute 的最小元素替身，用来验属性判据而不拉进 DOM 环境。 */
function elementWith(attributeValue: string | null): Element {
  return {
    getAttribute: (name: string) => (name === THEME_ATTRIBUTE ? attributeValue : null),
  } as unknown as Element;
}

describe('shared/theme 判据', () => {
  it('合法取值恰为 light / dark，存储键与属性名固定', () => {
    expect([...THEMES]).toEqual(['light', 'dark']);
    expect(THEME_STORAGE_KEY).toBe('theme_preference');
    expect(THEME_ATTRIBUTE).toBe('data-theme');
  });

  it('isTheme 只认两个字符串，其余（含大小写变体、空值）一律不认', () => {
    expect(isTheme('light')).toBe(true);
    expect(isTheme('dark')).toBe(true);
    for (const value of ['Dark', 'auto', '', null, undefined, 1, {}, ['dark']]) {
      expect(isTheme(value)).toBe(false);
    }
  });

  it('normalizeTheme 把非法值收敛到 fallback，默认 light', () => {
    expect(normalizeTheme('dark')).toBe('dark');
    expect(normalizeTheme('light')).toBe('light');
    expect(normalizeTheme('Dark')).toBe('light');
    expect(normalizeTheme(undefined)).toBe('light');
    expect(normalizeTheme(undefined, 'dark')).toBe('dark');
  });

  it('readThemeAttribute：属性缺失或非法一律按 light（与原 getJavdbTheme 同口径）', () => {
    expect(readThemeAttribute(elementWith('dark'))).toBe('dark');
    expect(readThemeAttribute(elementWith('light'))).toBe('light');
    expect(readThemeAttribute(elementWith(null))).toBe('light');
    expect(readThemeAttribute(elementWith('DARK'))).toBe('light');
    expect(readThemeAttribute(null)).toBe('light');
    expect(readThemeAttribute(undefined)).toBe('light');
  });
});