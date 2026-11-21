/**
 * @file lightPanelTheme.ts
 * @description 站点声明仅白天形态时的注入面板主题覆盖：向面板样式追加 :host{color-scheme:light}
 * @module features/siteSupport
 */
// 后声明赢：shadow 内 color-scheme 决定 light-dark() 解析方向，追加 light 即强制面板白天，
// 运行时覆盖不动各面板 CSS 里的 light dark 原声明；未声明能力位的站点保持浏览器主题自适应。
import type { SiteContext } from './domain/types';

export function applyPanelLightTheme(style: HTMLStyleElement, context: SiteContext): void {
  if (context.panelLightTheme === true) style.textContent = `${style.textContent ?? ''}\n:host{color-scheme:light}`;
}
