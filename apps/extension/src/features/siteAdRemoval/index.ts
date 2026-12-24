/**
 * @file index.ts
 * @description 去除原站广告：独立增强功能。隐藏原站推广位、移除推广按钮，与磁力搜索解耦。
 * @module features/siteAdRemoval
 */
import { log } from '../contentState';
import type { SiteAdRemovalSettings } from '../../types';

const STYLE_ID = 'x-javdb-site-ad-removal';
const APP_BANNER_CONTAINER_SELECTOR = '.app-banner-inner';
const APP_BANNER_CLOSE_SELECTOR = '.app-banner-close, [data-action="app-banner#close"]';
const dismissedAppBannerButtons = new WeakSet<Element>();
let appBannerObserver: MutationObserver | null = null;

/**
 * 归一化设置（读语义与 DEFAULT_SETTINGS 对齐）：
 * 主开关/推广按钮默认开（`!== false`），额外广告位默认关（`=== true`）。
 */
export function normalizeSiteAdRemovalSettings(
  input?: Partial<SiteAdRemovalSettings> | null,
): SiteAdRemovalSettings {
  return {
    enabled: input?.enabled !== false,
    removePromoButtons: input?.removePromoButtons !== false,
    removeExtraAds: input?.removeExtraAds === true,
  };
}

/**
 * 幂等回填：存储中无 siteAdRemoval 键时，按旧 magnetSearch.blockMojContent 的意图生成。
 * - 存量用户显式关过 blockMojContent（=== false）→ enabled: false；
 * - 其余情况（含全新默认、磁力开未动过子开关）→ enabled: true（默认开）；
 * - removePromoButtons 恒 true（历史 always-on）；removeExtraAds 恒 false（新增能力默认关）。
 * 已有 siteAdRemoval 键时返回 null，不覆盖用户已保存值。
 */
export function backfillSiteAdRemovalSettings(
  stored: Record<string, unknown> | null | undefined,
): { siteAdRemoval: SiteAdRemovalSettings } | null {
  if (!stored || typeof stored !== 'object') return null;
  if ('siteAdRemoval' in stored) return null;
  const legacyBlockMoj = (stored.magnetSearch as { blockMojContent?: unknown } | undefined)?.blockMojContent;
  return {
    siteAdRemoval: {
      enabled: legacyBlockMoj !== false,
      removePromoButtons: true,
      removeExtraAds: false,
    },
  };
}

/**
 * 生成去除原站广告 CSS。主开关关闭返回空串。
 * - .moj-content：详情页推广位（.top-meta 与 article.message.video-panel 内），
 *   display:none 为主，.top-meta 内追加零尺寸塌缩兜底（与历史磁力侧效果对齐，防 flex 留缝）；
 * - #magnets-content .sda-content：详情页磁力区推广块（6 张外站推广图，静态 HTML 恒在），
 *   scoped 保守口径仅隐藏磁力区内变体（主开关 enabled 组，默认开即生效）。
 * - 推广按钮：与历史 removeUnwantedButtons 的永久 CSS 口径一致；
 * - 额外广告位（默认关）：.sub-header 顶部广告栏、.app-desktop-banner 桌面App推广位。
 */
export function buildSiteAdRemovalCss(s: SiteAdRemovalSettings): string {
  if (!s.enabled) return '';
  const sections: string[] = [];
  sections.push(`
    .moj-content {
      display: none !important;
    }
    #magnets-content .sda-content {
      display: none !important;
    }
    .top-meta .moj-content {
      width: 0 !important;
      height: 0 !important;
      min-width: 0 !important;
      min-height: 0 !important;
      margin: 0 !important;
      padding: 0 !important;
      line-height: 0 !important;
      overflow: hidden !important;
    }`);
  if (s.removePromoButtons) {
    sections.push(`
    a[href*="app.javdb"]:not([href*="javdb.com"]):not(.app-banner-action),
    a[href*="t.me/javdbnews"] {
      display: none !important;
    }`);
  }
  if (s.removeExtraAds) {
    sections.push(`
    .sub-header,
    .app-desktop-banner {
      display: none !important;
    }`);
  }
  return sections.join('\n');
}

/**
 * 移除「官方App / JavDB公告(Telegram)」推广按钮（自 pageChrome.removeUnwantedButtons 迁入，逻辑不变）。
 * JS 移除当前节点 + 调用方注入的持久 CSS 覆盖后续动态插入。
 */
export function removePromoButtons(): void {
  try {
    const appButtons = document.querySelectorAll('a[href*="app.javdb"], a[href*="t.me/javdbnews"]');
    appButtons.forEach(button => {
      if (button.closest(APP_BANNER_CONTAINER_SELECTOR)) {
        return;
      }
      if (
        button.textContent?.includes('官方App') ||
        button.textContent?.includes('JavDB公告') ||
        button.textContent?.includes('Telegram')
      ) {
        log('Removing promo button:', button.textContent);
        button.remove();
      }
    });
  } catch (error) {
    log('Error removing promo buttons:', error);
  }
}

const JAVBUS_STYLE_ID = 'x-javbus-site-ad-removal';

/** JavBus 论坛页广告节点选择器（唯一依据：用户提供的真实 DOM 证据，勿凭猜测扩充）。 */
const JAVBUS_AD_SELECTORS: string[] = [
  'script[src*="jads.co"]',
  'ins[id^="10245"]',
  'div.ad-box',
  '#ayx .csslider1',
  '#kok .csslider1',
  'img[src*="/forum/data/attachment/forum/ads/"]',
  'a[href*="res4jv.vip"]',
  'a[href*="zoty2531.com"]',
];

/**
 * 生成 JavBus 去广告 CSS。仅挂 siteAdRemoval.enabled 总开关（子开关保持 JavDB 专属）。
 * - div.ad-box：论坛页广告容器（含顶部变体 .ad-box.all-top，父选择器已覆盖），内含 .ad-item；
 * - ins[id^="10245"]：jads.co 驱动的 728x90 横幅（zone id 随投放轮换递增，1024549/50/51… 前缀一次覆盖；属性选择器写法规避纯数字 id）；
 * - #ayx .csslider1 / #kok .csslider1：广告容器内 autoplay 轮播；
 * - img[src*="/forum/data/attachment/forum/ads/"]：轮播广告图；
 * - a[href*="res4jv.vip"] / a[href*="zoty2531.com"]：轮播父链外链（:9081 / :35559 端口由前缀匹配覆盖）。
 */
export function buildJavbusSiteAdRemovalCss(s: SiteAdRemovalSettings): string {
  if (!s.enabled) return '';
  return `
    div.ad-box {
      display: none !important;
    }
    ins[id^="10245"] {
      display: none !important;
    }
    #ayx .csslider1,
    #kok .csslider1 {
      display: none !important;
    }
    img[src*="/forum/data/attachment/forum/ads/"] {
      display: none !important;
    }
    a[href*="res4jv.vip"],
    a[href*="zoty2531.com"] {
      display: none !important;
    }`;
}

/**
 * 移除 scope 内（含 scope 自身）的 JavBus 广告节点：jads.co 脚本、横幅 ins、.ad-box 容器、
 * 轮播、广告图与外链。与注入 CSS 配合：CSS 为底，JS 移除当前已存在节点为辅。
 */
export function removeJavbusAdNodes(scope: Document | Element = document): void {
  try {
    for (const selector of JAVBUS_AD_SELECTORS) {
      if (scope instanceof Element && scope.matches(selector)) {
        scope.remove();
        continue;
      }
      scope.querySelectorAll(selector).forEach(node => node.remove());
    }
  } catch (error) {
    log('Error removing JavBus ad nodes:', error);
  }
}

/**
 * 应用 JavBus 去广告：幂等注入命名空间样式 + 初始 JS 移除 + MutationObserver 兜底
 * （轮播 autoplay 与懒加载插入的节点，命中即删）。返回 dispose（关样式、断观察）。
 * 与 JavDB 版共用 siteAdRemoval.enabled 总开关；主开关关闭时不做任何 DOM 变更。
 */
export function applyJavbusSiteAdRemoval(settings?: Partial<SiteAdRemovalSettings> | null): () => void {
  try {
    const s = normalizeSiteAdRemovalSettings(settings);
    if (!s.enabled) {
      return () => {};
    }
    const css = buildJavbusSiteAdRemovalCss(s);
    const existing = document.getElementById(JAVBUS_STYLE_ID);
    if (existing) {
      existing.remove();
    }
    if (css) {
      const style = document.createElement('style');
      style.id = JAVBUS_STYLE_ID;
      style.textContent = css;
      document.head.appendChild(style);
    }
    removeJavbusAdNodes();
    let observer: MutationObserver | undefined;
    try {
      observer = new MutationObserver(mutations => {
        for (const mutation of mutations) {
          for (const node of mutation.addedNodes) {
            if (node.nodeType === Node.ELEMENT_NODE) {
              removeJavbusAdNodes(node as Element);
            }
          }
        }
      });
      observer.observe(document.documentElement, { childList: true, subtree: true });
    } catch (error) {
      log('Error observing JavBus ad insertions:', error);
    }
    log('JavBus site ad removal applied');
    return () => {
      try {
        observer?.disconnect();
        document.getElementById(JAVBUS_STYLE_ID)?.remove();
      } catch (error) {
        log('Error disposing JavBus site ad removal:', error);
      }
    };
  } catch (error) {
    log('Error applying JavBus site ad removal:', error);
    return () => {};
  }
}

// ============================================================================
// MissAV：SSR widget iframe + 广告网络 SDK 脚本清理（域名清单可配置）。
// 域级网络拦截在后台侧 apps/background/adDomainDnr.ts，与本清单共用
// resolveMissavAdDomains 口径；此处 DOM 清理为底，DNR 阻断为上游闸门。
// ============================================================================

const MISSAV_STYLE_ID = 'x-missav-site-ad-removal';

/**
 * MissAV 内置默认拦截域名清单（唯一依据：2026-11-16 增强考证 §5，10-30 快照真实 DOM 证据）。
 * mavrtracktor/snaptrckr/myavlive/mayzaent/fozekikikiminu 属换皮域名生态，轮换频繁——
 * 清单必须可通过 siteAdRemoval.missavAdDomains 覆盖，勿在覆盖口径上追加默认域。
 */
export const MISSAV_AD_DOMAIN_DEFAULTS: readonly string[] = [
  'mavrtracktor.com',
  'snaptrckr.fun',
  'myavlive.com',
  'mayzaent.com',
  'fozekikikiminu.com',
  'tsyndicate.com',
];

/** 合法拦截域名形态：两段以上点分标签，仅字母数字与连字符，标签不得以连字符开头/结尾。 */
const MISSAV_DOMAIN_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

/**
 * 消毒用户提交的域名清单：容忍 URL 形态（scheme/前导 //、路径、端口）、大小写与空白；
 * 非法项静默丢弃、按序去重。非数组输入返回 undefined（与显式空数组区分：后者=关闭域拦截）。
 */
export function sanitizeMissavAdDomains(input: unknown): string[] | undefined {
  if (!Array.isArray(input)) return undefined;
  const out: string[] = [];
  for (const item of input) {
    if (typeof item !== 'string') continue;
    const host = String(item)
      .trim()
      .toLowerCase()
      .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
      .replace(/^\/\//, '')
      .replace(/[:/].*$/, '');
    if (!MISSAV_DOMAIN_PATTERN.test(host)) continue;
    if (!out.includes(host)) out.push(host);
  }
  return out;
}

/**
 * 解析生效域名清单：配置优先，缺省回落内置默认。
 * missavAdDomains 显式提供（哪怕消毒后为空）→ 以配置为准，绝不回落默认；
 * 未提供 → 默认清单的可变态副本（防止外部篡改污染常量）。
 */
export function resolveMissavAdDomains(settings?: Partial<SiteAdRemovalSettings> | null): string[] {
  const custom = sanitizeMissavAdDomains(settings?.missavAdDomains);
  return custom ?? [...MISSAV_AD_DOMAIN_DEFAULTS];
}

/**
 * 生成 MissAV 去广告 CSS。主开关关返回空串；子开关保持 JavDB 专属不掺入。
 * - 结构性底线 iframe[src*="/widgets/"]：快照中 SSR 的 new_side_player 与 Vue 运行期注入的
 *   under_player 均走广告网络 /widgets/ 路径，换皮新域只要沿用 widget 形态即仍被压制；
 * - 逐域 iframe[src*="{domain}"]：覆盖非 widget 形态（snaptrckr /s1/、mayzaent banner 等）。
 */
export function buildMissavSiteAdRemovalCss(s: Partial<SiteAdRemovalSettings>): string {
  if (s.enabled === false) return '';
  const domains = resolveMissavAdDomains(s);
  const selectors: string[] = ['iframe[src*="/widgets/"]'];
  for (const domain of domains) {
    selectors.push(`iframe[src*="${domain}"]`);
  }
  return `${selectors.join(',\n')} {
      display: none !important;
    }`;
}

/**
 * 结构性 widget 底线 + 域名清单派生的 JS 移除选择器：iframe 删壳，
 * SDK script（tsyndicate ms.js / smartpop / fozekikikiminu 散列包）一并移除，
 * 与 DNR 域阻断形成双保险（DNR 生效前已入页的脚本节点在此清掉）。
 */
function buildMissavAdSelectors(domains: readonly string[]): string[] {
  const selectors: string[] = ['iframe[src*="/widgets/"]'];
  for (const domain of domains) {
    selectors.push(`iframe[src*="${domain}"]`, `script[src*="${domain}"]`);
  }
  return selectors;
}

/** 移除 scope 内（含 scope 自身）的 MissAV 广告节点：widget/清单域 iframe 与域 SDK 脚本。 */
export function removeMissavAdNodes(scope: Document | Element = document, domains?: readonly string[]): void {
  try {
    const list = domains ?? resolveMissavAdDomains();
    for (const selector of buildMissavAdSelectors(list)) {
      if (scope instanceof Element && scope.matches(selector)) {
        scope.remove();
        continue;
      }
      scope.querySelectorAll(selector).forEach(node => node.remove());
    }
  } catch (error) {
    log('Error removing MissAV ad nodes:', error);
  }
}

/**
 * 应用 MissAV 去广告：幂等注入命名空间样式 + 初始 JS 移除 + MutationObserver 兜底
 * （快照实锤 Vue 运行期还会注入 under_player widget iframe，静态清一次不够）。
 * 返回 dispose（撤样式、断观察）。仅挂 siteAdRemoval.enabled 总开关，站点闸由 installer
 * assembleOn 决定；域名清单按 resolveMissavAdDomains 现读现用（设置变更热更新走 reconfigure）。
 */
export function applyMissavSiteAdRemoval(settings?: Partial<SiteAdRemovalSettings> | null): () => void {
  try {
    const s = normalizeSiteAdRemovalSettings(settings);
    if (!s.enabled) {
      return () => {};
    }
    const domains = resolveMissavAdDomains(settings);
    const css = buildMissavSiteAdRemovalCss({ ...s, missavAdDomains: domains });
    const existing = document.getElementById(MISSAV_STYLE_ID);
    if (existing) {
      existing.remove();
    }
    if (css) {
      const style = document.createElement('style');
      style.id = MISSAV_STYLE_ID;
      style.textContent = css;
      document.head.appendChild(style);
    }
    removeMissavAdNodes(document, domains);
    let observer: MutationObserver | undefined;
    try {
      observer = new MutationObserver(mutations => {
        for (const mutation of mutations) {
          for (const node of mutation.addedNodes) {
            if (node.nodeType === Node.ELEMENT_NODE) {
              removeMissavAdNodes(node as Element, domains);
            }
          }
        }
      });
      observer.observe(document.documentElement, { childList: true, subtree: true });
    } catch (error) {
      log('Error observing MissAV ad insertions:', error);
    }
    log('MissAV site ad removal applied', { domains });
    return () => {
      try {
        observer?.disconnect();
        document.getElementById(MISSAV_STYLE_ID)?.remove();
      } catch (error) {
        log('Error disposing MissAV site ad removal:', error);
      }
    };
  } catch (error) {
    log('Error applying MissAV site ad removal:', error);
    return () => {};
  }
}

/** 官方 App 横幅：点击它自己的关闭按钮（站点把「已关闭」记在 cookie/本地存储里，后续页面短期不再出现），不靠 CSS 遮蔽。 */
export function dismissAppBanner(scope: ParentNode = document): void {
  try {
    const banners: Element[] = [];
    if (scope instanceof Element) {
      const own = scope.closest(APP_BANNER_CONTAINER_SELECTOR);
      if (own) banners.push(own);
      banners.push(...Array.from(scope.querySelectorAll(APP_BANNER_CONTAINER_SELECTOR)));
    } else {
      banners.push(...Array.from(scope.querySelectorAll(APP_BANNER_CONTAINER_SELECTOR)));
    }
    for (const banner of new Set(banners)) {
      const close = banner.querySelector<HTMLElement>(APP_BANNER_CLOSE_SELECTOR);
      if (!close || dismissedAppBannerButtons.has(close)) continue;
      dismissedAppBannerButtons.add(close);
      try {
        close.click();
      } catch (error) {
        log('Error clicking app banner close:', error);
      }
    }
  } catch (error) {
    log('Error dismissing app banner:', error);
  }
}

/** 停掉官方 App 横幅的观察器（主开关/推广子开关关闭时回收）。 */
export function stopAppBannerDismissal(): void {
  if (appBannerObserver) {
    appBannerObserver.disconnect();
    appBannerObserver = null;
  }
}

/** 开始处理官方 App 横幅：先处理当前页，后续动态插入的横幅也点击其关闭按钮。 */
function startAppBannerDismissal(): void {
  dismissAppBanner();
  if (appBannerObserver) return;
  try {
    appBannerObserver = new MutationObserver(mutations => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (node.nodeType === Node.ELEMENT_NODE) {
            dismissAppBanner(node as Element);
          }
        }
      }
    });
    appBannerObserver.observe(document.documentElement, { childList: true, subtree: true });
  } catch (error) {
    log('Error observing app banner:', error);
  }
}

/**
 * 应用去除原站广告：幂等注入单条命名空间样式 + 按子开关移除推广按钮。
 * 官方 App 横幅不套 CSS 隐藏：点击横幅内自带的关闭按钮，让站点自己的持久关闭生效。
 * 主开关关闭时不做任何 DOM 变更。页面加载期调用一次，设置变更下次加载生效（与历史行为一致）。
 */
export function applySiteAdRemoval(settings?: Partial<SiteAdRemovalSettings> | null): void {
  try {
    const s = normalizeSiteAdRemovalSettings(settings);
    if (!s.enabled) {
      stopAppBannerDismissal();
      return;
    }
    const css = buildSiteAdRemovalCss(s);
    const existing = document.getElementById(STYLE_ID);
    if (existing) {
      existing.remove();
    }
    if (css) {
      const style = document.createElement('style');
      style.id = STYLE_ID;
      style.textContent = css;
      document.head.appendChild(style);
    }
    if (s.removePromoButtons) {
      removePromoButtons();
      startAppBannerDismissal();
    } else {
      stopAppBannerDismissal();
    }
    log('Site ad removal applied', { removePromoButtons: s.removePromoButtons, removeExtraAds: s.removeExtraAds });
  } catch (error) {
    log('Error applying site ad removal:', error);
  }
}
