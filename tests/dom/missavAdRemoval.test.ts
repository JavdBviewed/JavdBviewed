/**
 * @file missavAdRemoval.test.ts
 * @description MissAV 去广告 DOM 行为：真实快照 iframe 形态（考证 §5）的选择器清理 + MutationObserver
 *              运行期注入兜底 + 域名清单可配置生效面 + installer 注册装配面。
 * @module tests/dom
 */
import { afterEach, describe, expect, it } from 'vitest';

import {
  applyMissavSiteAdRemoval,
  buildMissavSiteAdRemovalCss,
} from '../../apps/extension/src/features/siteAdRemoval';
import { ENHANCEMENT_INSTALLERS } from '../../apps/extension/src/apps/content/installers';

const MISSAV_STYLE_ID = 'x-missav-site-ad-removal';

/**
 * MissAV 列表页 fixture —— iframe/script 形态逐字取自 10-30 快照证据（考证 §5）：
 * mavrtracktor widgets/v4/Universal 300x250（style display:block）、snaptrckr s1 300x250、
 * myavlive widgets/Player 240p、mayzaent 300x100、tsyndicate ms.js、fozekikikiminu 散列 SDK、
 * mayzaent smartpop。正常内容：fourhoi 预览 video、站内播放 iframe、分类链接（负锁必须存活）。
 */
function seedMissavListPage() {
  document.body.innerHTML = `
    <div class="container">
      <div class="row">
        <div class="col-md-12">
          <iframe width="300px" height="250px" style="display: block" src="https://creative.mavrtracktor.com/widgets/v4/Universal?campaignId=new_side_player&amp;zoneid=86779"></iframe>
          <iframe width="300px" height="250px" src="https://t.snaptrckr.fun/s1/300x250?u=abc"></iframe>
          <iframe width="300px" height="100px" src="https://go.mayzaent.com/banner/748932"></iframe>
        </div>
      </div>
      <h2 class="mb-3"><a class="genre" href="/zh/uncensored-leak">未分類公開</a></h2>
      <div id="player-container">
        <iframe id="main-player" src="https://missav.ws/embed/ABC-123?quality=480p"></iframe>
        <video preload="none" poster="https://fourhoi.com/ABC-123/cover.jpg" data-src="https://fourhoi.com/ABC-123/240p.mp4"></video>
      </div>
      <iframe width="300px" height="250px" src="https://creative.myavlive.com/widgets/Player?quality=240p&amp;autoplay=all"></iframe>
    </div>
    <script src="https://cdn.tsyndicate.com/sdk/v1/ms.js"></script>
    <script src="https://jssdk.fozekikikiminu.com/9f3a41b2c7.js"></script>
    <script src="https://go.mayzaent.com/smartpop/748932/1.js"></script>
  `;
}

describe('siteAdRemoval MissAV DOM 行为', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    document.head.innerHTML = '';
  });

  it('主开关开：注入命名空间样式，快照形态的广告 iframe/SDK script 全被 JS 移除，正常内容不误伤', () => {
    seedMissavListPage();
    const dispose = applyMissavSiteAdRemoval({ enabled: true, removePromoButtons: true, removeExtraAds: false });

    const style = document.getElementById(MISSAV_STYLE_ID) as HTMLStyleElement | null;
    expect(style).toBeTruthy();
    expect(style!.textContent).toContain('iframe[src*="/widgets/"]');

    expect(document.querySelector('iframe[src*="mavrtracktor.com"]')).toBeNull();
    expect(document.querySelector('iframe[src*="snaptrckr.fun"]')).toBeNull();
    expect(document.querySelector('iframe[src*="myavlive.com"]')).toBeNull();
    expect(document.querySelector('iframe[src*="mayzaent.com"]')).toBeNull();
    expect(document.querySelector('script[src*="tsyndicate.com"]')).toBeNull();
    expect(document.querySelector('script[src*="fozekikikiminu.com"]')).toBeNull();
    expect(document.querySelector('script[src*="mayzaent.com"]')).toBeNull();

    // 负锁：站内播放器 iframe、预览 video、正常链接必须存活
    expect(document.getElementById('main-player')).toBeTruthy();
    expect(document.querySelector('video[data-src*="fourhoi.com"]')).toBeTruthy();
    expect(document.querySelector('a.genre')).toBeTruthy();

    dispose();
    expect(document.getElementById(MISSAV_STYLE_ID)).toBeNull();
  });

  it('CSS 为底：仅注入生成样式时快照 iframe 计算样式 display:none，正常内容不受影响', () => {
    seedMissavListPage();
    const style = document.createElement('style');
    style.id = MISSAV_STYLE_ID;
    style.textContent = buildMissavSiteAdRemovalCss({ enabled: true, removePromoButtons: true, removeExtraAds: false });
    document.head.appendChild(style);

    // mavrtracktor 夹具带快照原样的行内 display:block：jsdom 计算样式不支持作者侧
    // !important 压过行内样式（真实浏览器支持），此例改验选择器命中覆盖。
    const inlineAd = document.querySelector<HTMLElement>('iframe[src*="mavrtracktor.com"]')!;
    expect(style.textContent).toContain('iframe[src*="mavrtracktor.com"]');
    expect(inlineAd.matches('iframe[src*="mavrtracktor.com"], iframe[src*="/widgets/"]')).toBe(true);
    for (const sel of [
      'iframe[src*="snaptrckr.fun"]',
      'iframe[src*="myavlive.com"]',
      'iframe[src*="mayzaent.com"]',
    ]) {
      expect(getComputedStyle(document.querySelector<HTMLElement>(sel)!).display).toBe('none');
    }
    expect(getComputedStyle(document.getElementById('main-player')!).display).not.toBe('none');
  });

  it('主开关关：不注入样式、不移除任何节点', () => {
    seedMissavListPage();
    const dispose = applyMissavSiteAdRemoval({ enabled: false, removePromoButtons: true, removeExtraAds: false });
    expect(document.getElementById(MISSAV_STYLE_ID)).toBeNull();
    expect(document.querySelector('iframe[src*="mavrtracktor.com"]')).toBeTruthy();
    expect(document.querySelector('script[src*="tsyndicate.com"]')).toBeTruthy();
    dispose();
  });

  it('MutationObserver 兜底：Vue 运行期注入的 under_player widget iframe 命中即删，dispose 后不再响应', async () => {
    seedMissavListPage();
    const dispose = applyMissavSiteAdRemoval({ enabled: true, removePromoButtons: true, removeExtraAds: false });

    // 快照 A:2832-2833/G:3003-3004：播放卡片渲染后由 Vue 注入的同形态 iframe
    const wrapper = document.createElement('div');
    wrapper.className = "mx-auto";
    wrapper.innerHTML = `
      <iframe width="300px" height="250px" src="https://creative.mavrtracktor.com/widgets/v4/Universal?campaignId=under_player&amp;zoneid=86779"></iframe>
      <p>正常段落文本</p>
    `;
    document.body.appendChild(wrapper);
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(wrapper.querySelector('iframe')).toBeNull();
    expect(wrapper.querySelector('p')?.textContent).toBe('正常段落文本');
    expect(wrapper.isConnected).toBe(true);

    // dispose 后再插入：观察断开，节点保留
    dispose();
    const wrapper2 = document.createElement('div');
    wrapper2.innerHTML = `<iframe width="300px" height="250px" src="https://creative.myavlive.com/widgets/Player?quality=240p"></iframe>`;
    document.body.appendChild(wrapper2);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(wrapper2.querySelector('iframe')).toBeTruthy();
  });

  it('域名清单可配置：自定义清单只拦自定义域；非 widgets 形态的默认域广告保留，widgets 结构性底线仍生效', () => {
    seedMissavListPage();
    const dispose = applyMissavSiteAdRemoval({
      enabled: true,
      removePromoButtons: true,
      removeExtraAds: false,
      missavAdDomains: ['evil-rotated.xyz'],
    });

    // 结构性底线仍在：widgets 路径 iframe 被删（mavrtracktor/myavlive 形态）
    expect(document.querySelector('iframe[src*="mavrtracktor.com"]')).toBeNull();
    expect(document.querySelector('iframe[src*="myavlive.com"]')).toBeNull();
    // 域清单生效面：默认域的非 widgets 形态不再命中（不扩大伤害），自定义域命中
    expect(document.querySelector('iframe[src*="snaptrckr.fun"]')).toBeTruthy();
    expect(document.querySelector('iframe[src*="mayzaent.com"]')).toBeTruthy();
    expect(document.querySelector('script[src*="tsyndicate.com"]')).toBeTruthy();

    const evil = document.createElement('iframe');
    evil.src = 'https://t.evil-rotated.xyz/s1/banner';
    document.body.appendChild(evil);
    const style = document.getElementById(MISSAV_STYLE_ID)!;
    expect(style.textContent).toContain('iframe[src*="evil-rotated.xyz"]');
    dispose();
  });

  it('空清单：仅结构性底线，默认域 script/iframe 全保留', () => {
    seedMissavListPage();
    const dispose = applyMissavSiteAdRemoval({
      enabled: true,
      removePromoButtons: true,
      removeExtraAds: false,
      missavAdDomains: [],
    });
    expect(document.querySelector('script[src*="tsyndicate.com"]')).toBeTruthy();
    expect(document.querySelector('iframe[src*="snaptrckr.fun"]')).toBeTruthy();
    // widgets 底线选择器与域名清单无关，恒生效
    expect(document.querySelector('iframe[src*="mavrtracktor.com"]')).toBeNull();
    dispose();
  });

  it('重复调用幂等：只存在一条 MissAV 命名空间样式', () => {
    seedMissavListPage();
    const dispose1 = applyMissavSiteAdRemoval({ enabled: true });
    const dispose2 = applyMissavSiteAdRemoval({ enabled: true });
    expect(document.querySelectorAll(`style#${MISSAV_STYLE_ID}`).length).toBe(1);
    dispose1();
    dispose2();
  });
});

describe('missavAdRemoval installer 注册面（R5：installer × 声明站点装配测试）', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    document.head.innerHTML = '';
  });

  const installer = ENHANCEMENT_INSTALLERS.find(entry => entry.id === 'missavAdRemoval');

  it('注册表含 missavAdRemoval：声明「去除原站广告」仅 missav，assembleOn 仅 missav，不受状态控件闸限制', () => {
    expect(installer).toBeTruthy();
    expect(installer!.features).toEqual([
      expect.objectContaining({ feature: '去除原站广告', sites: ['missav'] }),
    ]);
    expect(installer!.assembleOn).toEqual(['missav']);
    expect(installer!.gatedByStateControls).toBe(false);
  });

  it('create→reconfigure(关闭)→样式撤销；reconfigure(新清单)→清单热更新；dispose 撤样式断观察', async () => {
    seedMissavListPage();
    const ctx = { siteId: 'missav', pageInstanceId: 'test', stateControlsEnabled: true } as never;
    const handle = installer!.create(ctx, { siteAdRemoval: { enabled: true } } as never);

    expect(document.getElementById(MISSAV_STYLE_ID)).toBeTruthy();
    expect(document.querySelector('iframe[src*="mavrtracktor.com"]')).toBeNull();

    handle.reconfigure?.({ siteAdRemoval: { enabled: true, missavAdDomains: ['rot.example'] } } as never, ctx);
    const style = document.getElementById(MISSAV_STYLE_ID) as HTMLStyleElement;
    expect(style.textContent).toContain('rot.example');
    expect(style.textContent).not.toContain('snaptrckr');

    handle.reconfigure?.({ siteAdRemoval: { enabled: false } } as never, ctx);
    expect(document.getElementById(MISSAV_STYLE_ID)).toBeNull();

    handle.dispose();
    const after = document.createElement('iframe');
    after.src = 'https://creative.mavrtracktor.com/widgets/v4/Universal?campaignId=under_player';
    document.body.appendChild(after);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(after.isConnected).toBe(true);
  });

  it('JavBus 站点装配闸：assembleOn 不含 javbus，同页不得注入 MissAV 样式（JavBus 行为零变化）', () => {
    seedMissavListPage();
    const javbusHandles = ENHANCEMENT_INSTALLERS.filter(entry => !entry.assembleOn || entry.assembleOn.includes('javbus'));
    expect(javbusHandles.map(entry => entry.id)).not.toContain('missavAdRemoval');
  });
});
