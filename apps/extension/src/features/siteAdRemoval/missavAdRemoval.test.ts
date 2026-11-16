/**
 * @file missavAdRemoval.test.ts
 * @description MissAV 去广告纯函数面：内置域名清单、清单消毒/解析（可配置口径）、CSS 生成。
 *              域名与 iframe 形态取自 2026-11-16 增强考证 §5（10-30 快照真实 DOM 证据）。
 * @module features/siteAdRemoval
 */
import { describe, expect, it } from 'vitest';

import {
  MISSAV_AD_DOMAIN_DEFAULTS,
  buildMissavSiteAdRemovalCss,
  resolveMissavAdDomains,
  sanitizeMissavAdDomains,
} from './index';

describe('MISSAV_AD_DOMAIN_DEFAULTS（考证 §5 域名清单）', () => {
  it('内置默认清单覆盖快照实锤的六个广告网络域', () => {
    for (const domain of [
      'mavrtracktor.com',
      'snaptrckr.fun',
      'myavlive.com',
      'mayzaent.com',
      'fozekikikiminu.com',
      'tsyndicate.com',
    ]) {
      expect(MISSAV_AD_DOMAIN_DEFAULTS).toContain(domain);
    }
  });
});

describe('sanitizeMissavAdDomains（清单消毒）', () => {
  it('去 scheme/路径/端口、转小写、滤非法项、按序去重', () => {
    const out = sanitizeMissavAdDomains([
      'https://Creative.Mavrtracktor.com/widgets/v4/Universal?campaignId=x',
      'snaptrckr.fun',
      '  t.snaptrckr.fun ',
      'not_a_domain!!',
      '',
      '//mayzaent.com/banner/300x100',
      'tsyndicate.com:123',
      'snaptrckr.fun',
      123,
    ]);
    expect(out).toEqual([
      'creative.mavrtracktor.com',
      'snaptrckr.fun',
      't.snaptrckr.fun',
      'mayzaent.com',
      'tsyndicate.com',
    ]);
  });

  it('非数组输入返回 undefined（交由默认清单），数组输入含空数组原样返回', () => {
    expect(sanitizeMissavAdDomains(undefined)).toBeUndefined();
    expect(sanitizeMissavAdDomains('mavrtracktor.com')).toBeUndefined();
    expect(sanitizeMissavAdDomains({})).toBeUndefined();
    expect(sanitizeMissavAdDomains([])).toEqual([]);
  });

  it('单标签主机名与非法前导点被过滤', () => {
    expect(sanitizeMissavAdDomains(['localhost', '.evil.com', 'evil..com', 'ok.example.org'])).toEqual([
      'ok.example.org',
    ]);
  });
});

describe('resolveMissavAdDomains（配置优先，缺省回落默认）', () => {
  it('未配置 missavAdDomains → 内置默认清单副本', () => {
    expect(resolveMissavAdDomains(undefined)).toEqual([...MISSAV_AD_DOMAIN_DEFAULTS]);
    expect(resolveMissavAdDomains({ enabled: true, removePromoButtons: true, removeExtraAds: false })).toEqual([
      ...MISSAV_AD_DOMAIN_DEFAULTS,
    ]);
  });

  it('已配置（含全非法项消毒后为空）→ 以配置为准，绝不回落默认', () => {
    expect(resolveMissavAdDomains({ missavAdDomains: ['evil-rotated.xyz'] })).toEqual(['evil-rotated.xyz']);
    expect(resolveMissavAdDomains({ missavAdDomains: [] })).toEqual([]);
    expect(resolveMissavAdDomains({ missavAdDomains: ['!!!'] })).toEqual([]);
  });

  it('返回列表与默认常量解耦（外部篡改不污染内置清单）', () => {
    const list = resolveMissavAdDomains(undefined);
    list.push('polluted.test');
    expect(MISSAV_AD_DOMAIN_DEFAULTS).not.toContain('polluted.test');
  });
});

describe('buildMissavSiteAdRemovalCss', () => {
  it('主开关关 → 空串（不产生任何样式）', () => {
    expect(
      buildMissavSiteAdRemovalCss({ enabled: false, removePromoButtons: true, removeExtraAds: false }),
    ).toBe('');
  });

  it('主开关开 → 结构性 widget 选择器 + 默认清单逐域 iframe 选择器', () => {
    const css = buildMissavSiteAdRemovalCss({ enabled: true, removePromoButtons: true, removeExtraAds: false });
    // 结构性底线：SSR widget 与 Vue 运行期注入的 under_player 都走 /widgets/ 路径
    expect(css).toContain('iframe[src*="/widgets/"]');
    expect(css).toContain('display: none !important');
    for (const domain of MISSAV_AD_DOMAIN_DEFAULTS) {
      expect(css).toContain(`iframe[src*="${domain}"]`);
    }
    // 子开关保持 JavDB 专属：不掺入任何 JavDB/JavBus 选择器
    expect(css).not.toContain('.moj-content');
    expect(css).not.toContain('ad-box');
    expect(css).not.toContain('ins[');
  });

  it('域名清单可配置：自定义清单只生成自定义域 + 结构性底线，不残留默认域', () => {
    const css = buildMissavSiteAdRemovalCss(
      { enabled: true, removePromoButtons: true, removeExtraAds: false, missavAdDomains: ['evil-rotated.xyz'] },
    );
    expect(css).toContain('iframe[src*="evil-rotated.xyz"]');
    expect(css).toContain('iframe[src*="/widgets/"]');
    expect(css).not.toContain('mavrtracktor');
    expect(css).not.toContain('tsyndicate');
  });

  it('空清单：仅保留结构性 widget 底线选择器，域名选择器清零', () => {
    const css = buildMissavSiteAdRemovalCss(
      { enabled: true, removePromoButtons: true, removeExtraAds: false, missavAdDomains: [] },
    );
    expect(css).toContain('iframe[src*="/widgets/"]');
    expect(css).not.toContain('mavrtracktor');
  });
});
