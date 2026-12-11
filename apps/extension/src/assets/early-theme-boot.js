/**
 * @file early-theme-boot.js
 * @description 早期主题预涂（document_start 静态脚本）：把上次站点实际使用的日夜主题
 *              同步打到 <html> 上，让首帧就按该主题出样式，消除刷新时先闪一下原站亮色的过程
 * @module assets
 *
 * 为什么是裸 JS 而不是 src 里的 TS 入口：@crxjs/vite-plugin 会把 manifest 里登记的每个内容脚本
 * 包一层 `await import(chrome.runtime.getURL(...))` 的异步 loader（2.4.0 的 content*Loader 全是 async），
 * 于是「document_start 同步上装」根本做不到——e2e 实测站点 head 内联脚本先读到 null。
 * 本文件由 scripts/build.ts 逐字节复制进 dist 并追加到 manifest，不经打包器。
 *
 * 与 TS 侧的单源锁：镜像键 / 样式节点 id / 预涂 CSS 文本都必须与
 * apps/extension/src/apps/content/earlyThemeBoot.ts 里的常量一致，
 * 锁在 tests/regression/earlyThemeBootManifest.test.ts（改一边不改另一边会红）。
 */
(function () {
  'use strict';

  var MIRROR_KEY = 'javdb-ext-site-theme-mirror';
  var STYLE_ID = 'javdb-ext-early-theme-style';
  var ATTR = 'data-theme';
  var CSS = 'html[data-theme="light"]{color-scheme:light;}html[data-theme="dark"]{color-scheme:dark;}';

  try {
    var saved = null;
    try { saved = window.localStorage.getItem(MIRROR_KEY); } catch (e) { saved = null; }
    // 没有镜像（首次访问）、或镜像不是合法主题值：一个字节都不动，保持原站行为
    if (saved !== 'light' && saved !== 'dark') return;

    var root = document.documentElement;
    if (!root) return;
    // 页面上已经有主题属性时尊重页面的值，不覆盖
    if (!root.hasAttribute(ATTR)) root.setAttribute(ATTR, saved);

    var style = document.getElementById(STYLE_ID);
    if (!style) {
      style = document.createElement('style');
      style.id = STYLE_ID;
      // document_start 时 head 可能还没解析出来，先挂在 html 上（样式对整页同样生效）
      (document.head || root).appendChild(style);
    }
    style.textContent = CSS;
  } catch (e) {
    /* 预涂只是体验优化，失败就算了，绝不打扰后面的主内容脚本 */
  }
})();