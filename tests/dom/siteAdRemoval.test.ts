/**
 * @file siteAdRemoval.test.ts
 * @description 去除原站广告：DOM 行为（开关两态）+ 磁力解耦回归 + JavBus 去广告（CSS 为底 + JS 移除 + observer 兜底）
 * @module tests/dom
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { applySiteAdRemoval, removePromoButtons } from '../../apps/extension/src/features/siteAdRemoval';
import {
  applyJavbusSiteAdRemoval,
  buildJavbusSiteAdRemovalCss,
} from '../../apps/extension/src/features/siteAdRemoval';
import {
  injectMagnetSourceTagStyles,
  injectUnifiedMagnetListStyles,
} from '../../apps/extension/src/features/magnets/ui/magnetStyles';
import { MagnetSearchManager } from '../../apps/extension/src/features/magnets';

const STYLE_ID = 'x-javdb-site-ad-removal';

function seedDetailPage() {
  document.body.innerHTML = `
    <div class="top-meta">
      <span class="tags">标签</span>
      <div class="moj-content">推广位内容</div>
    </div>
    <article class="message video-panel">
      <div class="moj-content">面板推广位</div>
    </article>
    <div class="sub-header">顶部广告栏</div>
    <div class="app-desktop-banner"><div class="container">桌面App推广</div></div>
    <a href="https://app.javdb.com/download">官方App下载</a>
    <a href="https://t.me/javdbnews">JavDB公告频道</a>
    <a href="https://javdb.com/v/YwzWNz">普通链接</a>
  `;
}

describe('siteAdRemoval DOM 行为', () => {
  beforeEach(() => {
    applySiteAdRemoval({ enabled: false });
    document.body.innerHTML = '';
    document.head.innerHTML = '';
  });
  afterEach(() => {
    applySiteAdRemoval({ enabled: false });
  });

  it('官方 App 横幅：点击站点自带的关闭按钮收起，不靠 CSS 隐藏横幅或下载按钮', () => {
    document.body.innerHTML = `
      <div class="app-banner-inner">
        <img class="app-banner-icon" src="https://c0.jdbstatic.com/images/logo_120x120.png" alt="" width="36" height="36">
        <div class="app-banner-text"><strong>官方 App</strong><span>標籤追蹤</span></div>
        <a class="app-banner-action" href="https://app.javdb586.com"><span>下載 App</span></a>
        <button type="button" class="app-banner-close" aria-label="關閉" data-action="app-banner#close"><span aria-hidden="true">×</span></button>
      </div>`;
    let clicks = 0;
    document.querySelector('.app-banner-close')!.addEventListener('click', () => { clicks += 1; });
    applySiteAdRemoval({ enabled: true, removePromoButtons: true, removeExtraAds: false });
    expect(clicks).toBe(1);
    expect(getComputedStyle(document.querySelector('.app-banner-action')!).display).not.toBe('none');
    expect(document.querySelector('.app-banner-inner')).toBeTruthy();
  });

  it('动态插入的官方 App 横幅也会点关闭，关闭按钮不因重复扫描被连点', async () => {
    applySiteAdRemoval({ enabled: true, removePromoButtons: true, removeExtraAds: false });
    const banner = document.createElement('div');
    banner.className = 'app-banner-inner';
    banner.innerHTML = `<a class="app-banner-action" href="https://app.javdb586.com">下載 App</a><button type="button" class="app-banner-close" data-action="app-banner#close">×</button>`;
    let clicks = 0;
    banner.querySelector<HTMLElement>('.app-banner-close')!.addEventListener('click', () => { clicks += 1; });
    document.body.appendChild(banner);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(clicks).toBe(1);
    // 横幅没被站点移除时，后续 DOM 变动不再对同一按钮重复点击
    const extra = document.createElement('div');
    document.body.appendChild(extra);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(clicks).toBe(1);
  });

  it('主开关关闭：不点官方 App 横幅关闭、不注入样式', () => {
    document.body.innerHTML = `<div class="app-banner-inner"><button type="button" class="app-banner-close" data-action="app-banner#close">×</button></div>`;
    let clicks = 0;
    document.querySelector('.app-banner-close')!.addEventListener('click', () => { clicks += 1; });
    applySiteAdRemoval({ enabled: false, removePromoButtons: true, removeExtraAds: true });
    expect(clicks).toBe(0);
  });

  it('主开关开：注入命名空间样式，.moj-content 计算样式 display:none，推广按钮被移除', () => {
    seedDetailPage();
    applySiteAdRemoval({ enabled: true, removePromoButtons: true, removeExtraAds: false });

    const style = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
    expect(style).toBeTruthy();
    expect(style!.textContent).toContain('.moj-content');
    expect(style!.textContent).toContain('display: none !important');

    const moj = document.querySelectorAll<HTMLElement>('.moj-content');
    expect(moj.length).toBe(2);
    moj.forEach(el => expect(getComputedStyle(el).display).toBe('none'));

    // 推广按钮（文字匹配）被 JS 移除；普通链接保留
    expect(document.querySelector('a[href="https://app.javdb.com/download"]')).toBeNull();
    expect(document.querySelector('a[href="https://t.me/javdbnews"]')).toBeNull();
    expect(document.querySelector('a[href="https://javdb.com/v/YwzWNz"]')).toBeTruthy();

    // 额外广告位默认关：仍可见
    expect(getComputedStyle(document.querySelector<HTMLElement>('.sub-header')!).display).not.toBe('none');
  });

  it('主开关关：不注入样式、不移除任何节点（DOM 原样）', () => {
    seedDetailPage();
    applySiteAdRemoval({ enabled: false, removePromoButtons: true, removeExtraAds: true });

    expect(document.getElementById(STYLE_ID)).toBeNull();
    const moj = document.querySelectorAll<HTMLElement>('.moj-content');
    expect(moj.length).toBe(2);
    expect(document.querySelector('a[href="https://app.javdb.com/download"]')).toBeTruthy();
  });

  it('removeExtraAds 开：.sub-header 与 .app-desktop-banner 被隐藏', () => {
    seedDetailPage();
    applySiteAdRemoval({ enabled: true, removePromoButtons: false, removeExtraAds: true });

    expect(getComputedStyle(document.querySelector<HTMLElement>('.sub-header')!).display).toBe('none');
    expect(getComputedStyle(document.querySelector<HTMLElement>('.app-desktop-banner')!).display).toBe('none');
    expect(getComputedStyle(document.querySelector<HTMLElement>('.moj-content')!).display).toBe('none');
  });

  it('重复调用幂等：只存在一条命名空间样式', () => {
    seedDetailPage();
    applySiteAdRemoval({ enabled: true, removePromoButtons: true, removeExtraAds: true });
    applySiteAdRemoval({ enabled: true, removePromoButtons: true, removeExtraAds: false });

    const styles = document.querySelectorAll(`style#${STYLE_ID}`);
    expect(styles.length).toBe(1);
  });

  it('removePromoButtons 只移除推广按钮，不误伤其他节点', () => {
    document.body.innerHTML = `
      <a href="https://example.com/app.javdb.backup">非推广链接（href 含 app.javdb 但无推广文案）</a>
      <button>官方App按钮（非 a 标签，不应触碰）</button>
    `;
    removePromoButtons();
    expect(document.body.querySelectorAll('a').length).toBe(1);
    expect(document.body.querySelector('button')).toBeTruthy();
  });
});

describe('磁力功能退出去广告职责（解耦回归）', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    document.head.innerHTML = '';
  });

  it('磁力样式注入不再包含 .moj-content 隐藏逻辑', () => {
    injectMagnetSourceTagStyles();
    injectUnifiedMagnetListStyles();

    const allStyles = Array.from(document.querySelectorAll('style'))
      .map(s => s.textContent || '')
      .join('\n');
    expect(allStyles).not.toContain('jdb-hidden-moj-content');
    expect(allStyles).not.toContain('moj-content[style');
  });

  it('MagnetSearchManager 默认配置不再含 blockMojContent 字段', () => {
    const manager = new MagnetSearchManager() as any;
    expect(manager.config).toBeDefined();
    expect(manager.config).not.toHaveProperty('blockMojContent');
  });
});

const JAVBUS_STYLE_ID = 'x-javbus-site-ad-removal';

/**
 * JavBus 论坛页 fixture —— 节点形态严格来自用户提供的真实 DOM 证据：
 * div.ad-box（含 all-top 顶部变体）× .ad-item、jads.co script、ins#1024549/#1024550（728x90, data-ad-client）、
 * #ayx/#kok 内 .csslider1 autoplay 轮播（ads 路径 img + res4jv.vip:9081 / zoty2531.com:35559 外链），
 * 外加一段正常内容用于负锁。
 */
function seedJavbusForumPage() {
  document.body.innerHTML = `
    <div class="ad-box all-top">
      <div class="ad-item">顶部广告一</div>
      <div class="ad-item">顶部广告二</div>
    </div>
    <script src="https://www.jads.co/js/jads.js"></script>
    <div class="row">
      <ins id="1024549" data-ad-client="ca-pub-0123456789" style="width: 728px; height: 90px"></ins>
      <ins id="1024550" data-ad-client="ca-pub-0123456789" style="width: 728px; height: 90px"></ins>
      <ins id="1024551" data-ad-client="ca-pub-0123456789" style="width: 728px; height: 90px"></ins>
    </div>
    <div id="ayx">
      <div class="csslider1 autoplay">
        <ul>
          <li>
            <a href="http://res4jv.vip:9081/thread-9999-1-1.html"><img src="/forum/data/attachment/forum/ads/ayx1.jpg" alt="广告图"></a>
          </li>
        </ul>
      </div>
    </div>
    <div id="kok">
      <div class="csslider1 autoplay">
        <ul>
          <li>
            <a href="http://zoty2531.com:35559/forum.php?mod=viewthread"><img src="/forum/data/attachment/forum/ads/kok2.jpg" alt="广告图"></a>
          </li>
        </ul>
      </div>
    </div>
    <div id="normcontent">
      <a href="/forum-2-1.html">正常板块</a>
      <a href="/thread-12345-1-1.html">正常帖子</a>
      <img src="/forum/data/attachment/forum/cover/normal.jpg" alt="正常封面">
    </div>
  `;
}

describe('siteAdRemoval JavBus DOM 行为', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    document.head.innerHTML = '';
  });

  it('主开关开：注入命名空间样式，证据清单内广告节点全部被 JS 移除，正常内容不误伤', () => {
    seedJavbusForumPage();
    const dispose = applyJavbusSiteAdRemoval({ enabled: true, removePromoButtons: true, removeExtraAds: false });

    const style = document.getElementById(JAVBUS_STYLE_ID) as HTMLStyleElement | null;
    expect(style).toBeTruthy();
    expect(style!.textContent).toContain('div.ad-box');
    expect(style!.textContent).toContain('display: none !important');

    expect(document.querySelector('script[src*="jads.co"]')).toBeNull();
    expect(document.getElementById('1024549')).toBeNull();
    expect(document.getElementById('1024550')).toBeNull();
    // 考证附注：id=1024551 同族横幅不在旧清单，前缀匹配修正后必须一并移除
    expect(document.getElementById('1024551')).toBeNull();
    expect(document.querySelectorAll('div.ad-box').length).toBe(0);
    expect(document.querySelectorAll('#ayx .csslider1').length).toBe(0);
    expect(document.querySelectorAll('#kok .csslider1').length).toBe(0);
    expect(document.querySelectorAll('img[src*="/forum/data/attachment/forum/ads/"]').length).toBe(0);
    expect(document.querySelectorAll('a[href*="res4jv.vip"]').length).toBe(0);
    expect(document.querySelectorAll('a[href*="zoty2531.com"]').length).toBe(0);

    expect(document.querySelector('a[href="/forum-2-1.html"]')).toBeTruthy();
    expect(document.querySelector('a[href="/thread-12345-1-1.html"]')).toBeTruthy();
    expect(document.querySelector('img[src="/forum/data/attachment/forum/cover/normal.jpg"]')).toBeTruthy();

    dispose();
    expect(document.getElementById(JAVBUS_STYLE_ID)).toBeNull();
  });

  it('CSS 为底：仅注入生成样式（不跑 JS 移除）时广告计算样式 display:none，正常内容不受影响', () => {
    seedJavbusForumPage();
    const style = document.createElement('style');
    style.id = JAVBUS_STYLE_ID;
    style.textContent = buildJavbusSiteAdRemovalCss({ enabled: true, removePromoButtons: true, removeExtraAds: false });
    document.head.appendChild(style);

    expect(getComputedStyle(document.querySelector<HTMLElement>('.ad-box.all-top')!).display).toBe('none');
    expect(getComputedStyle(document.getElementById('1024549')!).display).toBe('none');
    expect(getComputedStyle(document.getElementById('1024550')!).display).toBe('none');
    expect(getComputedStyle(document.getElementById('1024551')!).display).toBe('none');
    expect(getComputedStyle(document.querySelector<HTMLElement>('#ayx .csslider1')!).display).toBe('none');
    expect(getComputedStyle(document.querySelector<HTMLElement>('#kok .csslider1')!).display).toBe('none');
    expect(
      getComputedStyle(document.querySelector<HTMLElement>('img[src*="/forum/data/attachment/forum/ads/"]')!).display,
    ).toBe('none');
    expect(getComputedStyle(document.querySelector<HTMLElement>('a[href*="res4jv.vip"]')!).display).toBe('none');
    expect(getComputedStyle(document.querySelector<HTMLElement>('a[href*="zoty2531.com"]')!).display).toBe('none');
    // .ad-item 在 .ad-box 内随容器整体隐藏
    expect(document.querySelectorAll('.ad-box .ad-item').length).toBe(2);
    // 负锁：正常封面与链接不隐藏
    expect(
      getComputedStyle(document.querySelector<HTMLElement>('img[src="/forum/data/attachment/forum/cover/normal.jpg"]')!).display,
    ).not.toBe('none');
    expect(getComputedStyle(document.querySelector<HTMLElement>('a[href="/thread-12345-1-1.html"]')!).display).not.toBe('none');
  });

  it('主开关关：不注入样式、不移除任何节点', () => {
    seedJavbusForumPage();
    const dispose = applyJavbusSiteAdRemoval({ enabled: false, removePromoButtons: true, removeExtraAds: true });

    expect(document.getElementById(JAVBUS_STYLE_ID)).toBeNull();
    expect(document.querySelector('div.ad-box')).toBeTruthy();
    expect(document.getElementById('1024549')).toBeTruthy();
    expect(document.querySelector('#ayx .csslider1')).toBeTruthy();
    expect(document.querySelector('script[src*="jads.co"]')).toBeTruthy();
    dispose();
    expect(document.querySelector('div.ad-box')).toBeTruthy();
  });

  it('重复调用幂等：只存在一条 JavBus 命名空间样式', () => {
    seedJavbusForumPage();
    const dispose1 = applyJavbusSiteAdRemoval({ enabled: true, removePromoButtons: true, removeExtraAds: false });
    const dispose2 = applyJavbusSiteAdRemoval({ enabled: true, removePromoButtons: true, removeExtraAds: false });

    expect(document.querySelectorAll(`style#${JAVBUS_STYLE_ID}`).length).toBe(1);
    dispose1();
    dispose2();
  });

  it('MutationObserver 兜底：动态插入的广告节点（含懒加载嵌套形态）被重扫移除，dispose 后不再响应', async () => {
    seedJavbusForumPage();
    const dispose = applyJavbusSiteAdRemoval({ enabled: true, removePromoButtons: true, removeExtraAds: false });

    // 轮播 autoplay / 懒加载形态：整块插入（外层 wrapper 非广告，内部命中选择器）
    const wrapper = document.createElement('div');
    wrapper.innerHTML = `
      <div class="ad-box"><div class="ad-item">动态广告框</div></div>
      <ins id="1024549" data-ad-client="ca-pub-0123456789"></ins>
      <div id="ayx"><div class="csslider1"><img src="/forum/data/attachment/forum/ads/lazy.jpg"></div></div>
    `;
    document.body.appendChild(wrapper);
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(document.querySelectorAll('div.ad-box').length).toBe(0);
    expect(document.getElementById('1024549')).toBeNull();
    expect(document.querySelector('#ayx .csslider1')).toBeNull();
    expect(wrapper.isConnected).toBe(true); // 非广告外层保留

    // 自身即广告节点的插入（scope.matches 分支）
    const box = document.createElement('div');
    box.className = 'ad-box all-top';
    document.body.appendChild(box);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(document.querySelector('div.ad-box.all-top')).toBeNull();

    dispose();

    const afterDispose = document.createElement('div');
    afterDispose.className = 'ad-box';
    document.body.appendChild(afterDispose);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(document.querySelector('div.ad-box')).toBeTruthy();
    expect(document.getElementById(JAVBUS_STYLE_ID)).toBeNull();
    afterDispose.remove();
  });
});
