/**
 * @file siteLines.hostFamily.test.ts
 * @description 域族形状规则：镜像换号不再靠往域名清单里加条目，仿冒后缀一条都不许因为放宽而漏进来
 * @module shared
 *
 * 只断言域名与布尔——这一层压根碰不到 cookie 值。
 */
import { describe, expect, it } from 'vitest';
import {
  SITE_LINE_TYPE_META,
  hostMatchesDomainFamily,
  hostMatchesSiteHostFamilyRules,
  registrableDomainOf,
  siteHostFamilyRules,
} from './siteLines';

const JAVDB_RULES = siteHostFamilyRules('javdb');

describe('registrableDomainOf · 可注册域收敛', () => {
  it('任意级子域收敛到尾两段', () => {
    expect(registrableDomainOf('www.javdb568.com')).toBe('javdb568.com');
    expect(registrableDomainOf('a.b.javdb.com')).toBe('javdb.com');
    expect(registrableDomainOf('JAVDB568.COM')).toBe('javdb568.com');
    expect(registrableDomainOf('javdb568.com:443')).toBe('javdb568.com');
  });

  it('非法主机写法一律给空串（不当作任何站的域族）', () => {
    for (const bad of ['', '   ', 'javdb568.com.', '.javdb568.com', 'localhost', '127.0.0.1', 'https://javdb.com', 'javdb.com/x', undefined, null, 7]) {
      expect(registrableDomainOf(bad)).toBe('');
    }
  });
});

describe('JavDB 域族规则', () => {
  it('正例：主站与换号镜像（含任意级子域）命中', () => {
    for (const good of ['javdb.com', 'www.javdb.com', 'javdb568.com', 'www.javdb568.com', 'javdb123.com', 'javdb333.com', 'javdb36.com', 'javdb580.com']) {
      expect(hostMatchesSiteHostFamilyRules(good, JAVDB_RULES)).toBe(true);
    }
  });

  it('反例：仿冒后缀、仿冒前缀、无证据的顶级域、尾点写法全部拒绝', () => {
    for (const bad of [
      'javdb.com.evil.com',
      'eviljavdb.com',
      'javdb568.evil.com',
      'javdb568.com.',
      'javdb568.net',
      'javdb.cc',
      'javdb.evil.com',
      'notjavdb.com',
      'javdbx.com',
    ]) {
      expect(hostMatchesSiteHostFamilyRules(bad, JAVDB_RULES)).toBe(false);
    }
  });

  it('规则本身只认 javdb + 可选数字 + .com（写死的形状，不是子串包含）', () => {
    expect(JAVDB_RULES).toEqual([{ brand: 'javdb', numbered: true, tlds: ['com'] }]);
  });
});

describe('没有可信形状的站点：一条规则都不编', () => {
  it('javbus 不写规则（镜像是换牌子不是换号）', () => {
    expect(siteHostFamilyRules('javbus')).toEqual([]);
  });

  it('missav 不写规则：写了就会把已定罪的仿冒 farm 放进来', () => {
    expect(siteHostFamilyRules('missav')).toEqual([]);
    // 反证：一旦有人给 missav 写「品牌+数字」这种形状，仿冒域就会命中——这条是留给未来的提醒
    expect(hostMatchesSiteHostFamilyRules('missav123.com', [{ brand: 'missav', numbered: true, tlds: ['com'] }])).toBe(true);
    for (const farm of ['missav.com', 'missav.asia', 'missav.com.tw', 'missav123.com']) {
      expect(hostMatchesDomainFamily(farm, SITE_LINE_TYPE_META.missav.builtinHosts, siteHostFamilyRules('missav'))).toBe(false);
    }
  });

  it('站点注册表里没有这一站时给空表（调用方不必各自判空）', () => {
    expect(siteHostFamilyRules('stripchat')).toEqual([]);
    expect(siteHostFamilyRules(undefined)).toEqual([]);
    expect(siteHostFamilyRules('')).toEqual([]);
  });
});

describe('hostMatchesDomainFamily · 域名清单那条通道一个字没改', () => {
  it('裸域与点分隔后缀命中；仿冒后缀与非本族域拒绝', () => {
    const javbusHosts = SITE_LINE_TYPE_META.javbus.builtinHosts;
    expect(hostMatchesDomainFamily('javbus.com', javbusHosts, [])).toBe(true);
    expect(hostMatchesDomainFamily('www.javbus.com', javbusHosts, [])).toBe(true);
    expect(hostMatchesDomainFamily('.seejav.cyou', ['seejav.cyou'], [])).toBe(true);
    expect(hostMatchesDomainFamily('javbus.com.evil.com', javbusHosts, [])).toBe(false);
    expect(hostMatchesDomainFamily('eviljavbus.com', javbusHosts, [])).toBe(false);
    expect(hostMatchesDomainFamily('javbus.com.', javbusHosts, [])).toBe(false);
    expect(hostMatchesDomainFamily('', javbusHosts, [])).toBe(false);
  });

  it('清单 + 规则一起给：镜像命中靠规则，仿冒仍然进不来', () => {
    const javdbHosts = SITE_LINE_TYPE_META.javdb.builtinHosts;
    expect(hostMatchesDomainFamily('javdb568.com', javdbHosts, JAVDB_RULES)).toBe(true);
    expect(hostMatchesDomainFamily('www.javdb568.com', javdbHosts, JAVDB_RULES)).toBe(true);
    expect(hostMatchesDomainFamily('javdb.com.evil.com', javdbHosts, JAVDB_RULES)).toBe(false);
    expect(hostMatchesDomainFamily('eviljavdb.com', javdbHosts, JAVDB_RULES)).toBe(false);
    expect(hostMatchesDomainFamily('javdb568.evil.com', javdbHosts, JAVDB_RULES)).toBe(false);
    expect(hostMatchesDomainFamily('javdb568.com.', javdbHosts, JAVDB_RULES)).toBe(false);
  });

  it('javdb 之外的站点名单不会沾到 javdb 规则', () => {
    expect(hostMatchesDomainFamily('javdb568.com', SITE_LINE_TYPE_META.javbus.builtinHosts, siteHostFamilyRules('javbus'))).toBe(false);
    expect(hostMatchesDomainFamily('javdb568.com', SITE_LINE_TYPE_META.missav.builtinHosts, siteHostFamilyRules('missav'))).toBe(false);
  });
});
