/**
 * @file theme.ts
 * @description 日夜主题的唯一判据：取值、存储键、根属性都从这里出，Dashboard、Popup 与内容脚本早期预涂共用一套
 * @module shared/theme
 */

/**
 * 日夜主题取值。
 *
 * Dashboard 把它写成 `document.documentElement` 的 `data-theme`；原站（JavDB 系）也用同名属性
 * 表示自己的夜间模式，所以内容脚本判断站点主题时读的是同一个属性、同一套取值。
 */
export type Theme = 'light' | 'dark';

/** 全部合法主题值。 */
export const THEMES: readonly Theme[] = ['light', 'dark'];

/** 扩展侧主题偏好的存储键（`chrome.storage.local`）。 */
export const THEME_STORAGE_KEY = 'theme_preference';

/** 日夜唯一开关的属性名。 */
export const THEME_ATTRIBUTE = 'data-theme';

/** 任意值是否是合法主题。 */
export function isTheme(value: unknown): value is Theme {
  return value === 'light' || value === 'dark';
}

/** 收敛为合法主题，非法值落到 `fallback`（默认 light，与原主题系统口径一致）。 */
export function normalizeTheme(value: unknown, fallback: Theme = 'light'): Theme {
  return isTheme(value) ? value : fallback;
}

/**
 * 读取元素上的主题属性。
 * 属性缺失或取值非法时按 light 处理——这是内容脚本一直以来的判据（`getJavdbTheme`），
 * 站点没开夜间模式、以及站点压根没这套属性，都算亮色。
 */
export function readThemeAttribute(root: Element | null | undefined): Theme {
  if (!root) return 'light';
  return normalizeTheme(root.getAttribute(THEME_ATTRIBUTE));
}