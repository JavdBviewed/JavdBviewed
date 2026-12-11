/**
 * @file scoutRules.test.ts
 * @description scout 域名判定纯函数单测（12-11-scout-domain-adapt）：
 *   规则 A（javdb 镜像）/ 规则 B（bus·dmm 系）命中面、误伤面（business 等普通英文站）、
 *   静态清单覆盖即跳过、以及 manifest 静态主机表的解析口径。
 * @module tests
 */
import { describe, expect, it } from 'vitest';

import manifest from '../apps/extension/src/manifest.json';
import {
  isJavdbMirror,
  isBusFamily,
  isBusFamilyAnyTld,
  isBannerSameFamily,
  shouldScoutInject,
  siteBaseOf,
  staticScoutHosts,
  type ScoutManifestLike,
} from '../apps/extension/src/utils/scoutRules';

const realManifest = manifest as unknown as ScoutManifestLike;

describe('siteBaseOf', () => {
  it('取末两段作可注册域', () => {
    expect(siteBaseOf('javdb580.com')).toBe('javdb580.com');
    expect(siteBaseOf('www.javdb580.com')).toBe('javdb580.com');
    expect(siteBaseOf('a.b.javbus.com')).toBe('javbus.com');
  });

  it('非法输入不抛错', () => {
    expect(siteBaseOf('')).toBe('');
    expect(siteBaseOf('localhost')).toBe('localhost');
  });
});

describe('规则 A：javdb 镜像', () => {
  it.each(['javdb.com', 'javdb580.com', 'javdb6570.com', 'www.javdb580.com', 'a.b.javdb580.com'])(
    '%s 命中',
    (host) => {
      expect(isJavdbMirror(host)).toBe(true);
    },
  );

  it.each(['javdb580.casa', 'javdbx.com', 'javdb580.com.evil.com', 'myjavdb580.com'])(
    '%s 不命中',
    (host) => {
      expect(isJavdbMirror(host)).toBe(false);
    },
  );
});

describe('规则 B：bus·dmm 系防屏蔽域名', () => {
  it.each(['javbus.com', 'javbus2.com', 'dmmsee.casa', 'seedmm.casa', 'busdmm.casa'])(
    '%s 命中（.com/.casa 族）',
    (host) => {
      expect(isBusFamily(host)).toBe(true);
    },
  );

  it.each(['business.com', 'businesstoday.com', 'dmm-lab.com', 'bus.com', 'dmm.com', 'javbus.net'])(
    '%s 不命中（普通英文站 / 裸词 / 未登记后缀）',
    (host) => {
      expect(isBusFamily(host)).toBe(false);
    },
  );

  it('javbus.hair 不在规则 B 的后缀里，靠横幅同族收进（站点自己发布的权威名单）', () => {
    expect(isBusFamily('javbus.hair')).toBe(false);
    expect(isBannerSameFamily('javbus.hair', 'javbus.com')).toBe(true);
  });

  it('不限定顶级域的同族判定：javbus.hair 收，business.com 仍排除', () => {
    expect(isBusFamilyAnyTld('javbus.hair')).toBe(true);
    expect(isBusFamilyAnyTld('www.busfan.io')).toBe(true);
    expect(isBusFamilyAnyTld('business.com')).toBe(false);
    expect(isBusFamilyAnyTld('businesstoday.com')).toBe(false);
  });

  it('横幅同族只看主体含 bus|dmm，排除主域自身', () => {
    expect(isBannerSameFamily('busfan.casa', 'javbus.com')).toBe(true);
    expect(isBannerSameFamily('javbus.com', 'javbus.com')).toBe(false);
    expect(isBannerSameFamily('example.com', 'javbus.com')).toBe(false);
  });
});

describe('manifest 静态清单', () => {
  it('只认具体主机，通配条目（<all_urls> / http://*/*）不参与', () => {
    const hosts = staticScoutHosts({
      content_scripts: [
        { matches: ['*://*.javbus.com/*', '*://javdb570.com/*'] },
        { matches: ['<all_urls>', 'http://*/*', 'https://*/*'] },
      ],
    });
    expect(hosts).toEqual(['javbus.com', 'javdb570.com']);
  });

  it('真实 manifest 覆盖 javdb.com / javdb570.com / javbus.com，且不含 scout 自己的全站条目', () => {
    const hosts = staticScoutHosts(realManifest);
    expect(hosts).toContain('javdb.com');
    expect(hosts).toContain('javdb570.com');
    expect(hosts).toContain('javbus.com');
    expect(hosts.some((host) => host.includes('*'))).toBe(false);
  });
});

describe('shouldScoutInject', () => {
  it('静态已覆盖的 javdb.com / javbus.com 跳过（静态注入已生效）', () => {
    expect(shouldScoutInject('javdb.com', realManifest)).toBe(false);
    expect(shouldScoutInject('www.javdb.com', realManifest)).toBe(false);
    expect(shouldScoutInject('javbus.com', realManifest)).toBe(false);
    expect(shouldScoutInject('www.javbus.com', realManifest)).toBe(false);
  });

  it('未在静态清单的镜像/防屏蔽域要请求注入', () => {
    expect(shouldScoutInject('javdb580.com', realManifest)).toBe(true);
    expect(shouldScoutInject('javdb6570.com', realManifest)).toBe(true);
    expect(shouldScoutInject('www.javdb590.com', realManifest)).toBe(true);
    expect(shouldScoutInject('dmmsee.casa', realManifest)).toBe(true);
  });

  it('普通站点不请求注入（business 误伤面钉住）', () => {
    expect(shouldScoutInject('business.com', realManifest)).toBe(false);
    expect(shouldScoutInject('businesstoday.com', realManifest)).toBe(false);
    expect(shouldScoutInject('example.com', realManifest)).toBe(false);
  });
});