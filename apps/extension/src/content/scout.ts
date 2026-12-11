/**
 * @file scout.ts
 * @description 全站侦察器（scout）——零发版域名适配。
 *   静态 manifest 只能列固定域名，站点出新域名（防屏蔽地址）就无法注入。本脚本在全站
 *   （http/https）document_start 运行：认出 javdb 镜像（规则 A）/ bus·dmm 系（规则 B）域名后，
 *   请求 background 注入主链；并扫描 BUS 系站点顶部横幅发现新防屏蔽地址，交 background 持久注册。
 *   → 「新域名零发版自动适配」。
 *
 *   移植自 javbuddy scout.js 第 716 轮（判据三次收紧 + 性能红线四条）。
 *
 * 性能红线（第 716 轮事故复盘：违反任何一条会拖死整台浏览器）：
 *   ① 绝不用 MutationObserver（图片多、DOM 变化频繁，「一变就遍历全页链接」会打满 CPU）；
 *   ② BUS/DMM 域名门禁（其它网站一次都不扫横幅）；
 *   ③ 只轮询 4 次 × 800ms（总 3.2 秒，天然有上限）；
 *   ④ 扫描结果去重发送（同一份名单只发一次）。
 *
 * @module content
 */
import { siteBaseOf, isBannerSameFamily, shouldScoutInject, type ScoutManifestLike } from '../utils/scoutRules';

/** 运行时 manifest（读不到时按「无静态覆盖」处理，宁多注册不漏）。 */
function readManifest(): ScoutManifestLike | null {
  try {
    return chrome.runtime.getManifest() as ScoutManifestLike;
  } catch {
    return null;
  }
}

(() => {
  try {
    const w = window as unknown as Record<string, unknown>;
    if (w.__JAVDB_SCOUT_DONE) return;
    w.__JAVDB_SCOUT_DONE = 1;

    const h = String(location.hostname || '').toLowerCase();
    if (!h) return;
    const base = siteBaseOf(h);
    if (!base) return;

    /* 横幅自动发现——必须放在静态早退之前：静态清单里的域名（javbus.com 等）
       正是最常看到横幅的地方，放在早退之后这些站的横幅永远读不到。 */
    let lastSent = '';
    const scanBanner = (): void => {
      try {
        if (!document.body) return;
        const found = new Set<string>();
        const anchors = Array.from(document.querySelectorAll('body a[href^="http"]'));
        for (const a of anchors) {
          const href = a.getAttribute('href') || '';
          let host = '';
          try { host = new URL(href).hostname.toLowerCase(); } catch { continue; }
          const dom = siteBaseOf(host);
          if (!isBannerSameFamily(dom, base)) continue;
          found.add(dom);
        }
        const list = Array.from(found).sort();
        if (!list.length) return;
        const key = list.join(',');
        if (key === lastSent) return; // 同一份名单只发一次
        lastSent = key;
        chrome.runtime.sendMessage({ type: 'JAVDB_SCOUT:DOMAINS', domains: list }, () => { void chrome.runtime.lastError; });
      } catch { /* 横幅扫描失败不影响主流程 */ }
    };

    /* 红线②：只在 BUS/DMM 系站点扫描（其它站没横幅，扫了纯属浪费 CPU）。 */
    if (/(?:bus|dmm)/.test(base)) {
      let tries = 0;
      const timer = setInterval(() => {
        tries++;
        scanBanner();
        if (tries >= 4) clearInterval(timer);
      }, 800);
    }

    /* 静态 manifest 已覆盖 → 走静态注入，这里不重复请求；
       规则 A/B 命中（且不在静态清单）→ 请求 background 给当前标签注入主链 + 持久注册（供后续导航）。 */
    if (!shouldScoutInject(h, readManifest())) return;
    chrome.runtime.sendMessage({ type: 'JAVDB_SCOUT:INJECT', host: base }, () => { void chrome.runtime.lastError; });
  } catch { /* 任何异常都不阻塞页面 */ }
})();