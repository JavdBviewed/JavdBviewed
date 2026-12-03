/**
 * @file siteHosts.test.ts
 * @description 主机名归站：站点集合与域名边界全部来自既有名册与线路表，新站点登记即自动可识别
 * @module features/siteSupport/domain
 *
 * 全部用假 URL / 假配置，不访问任何真实站点。
 */
import { describe, expect, it } from 'vitest';

import { SITE_LINE_TYPE_META } from '../../../shared/siteLines';
import { REGISTERED_SITE_IDS } from './dataKinds';
import { hostMatchesSite, listRosterSiteIds, resolveSiteIdByHost, resolveSiteIdByUrl } from './siteHosts';

describe('resolveSiteIdByHost · 站点名册派生', () => {
  it('JavDB：已知示例域与换号镜像都算这一站', () => {
    for (const host of ['javdb.com', 'www.javdb.com', 'javdb570.com', 'javdb575.com']) {
      expect(resolveSiteIdByHost(host), host).toBe('javdb');
    }
    // 换号镜像不在域名清单里，靠 siteLines 的域族形状规则认出（这就是不手抄域名的意义）
    expect(resolveSiteIdByHost('javdb568.com')).toBe('javdb');
    expect(resolveSiteIdByHost('mirror.javdb.com')).toBe('javdb');
  });

  it('JavBus：主域与默认线路里的换牌子镜像都算这一站', () => {
    for (const host of ['javbus.com', 'www.javbus.com', 'seejav.cyou', 'www.busjav.cyou', 'fanbus.cyou']) {
      expect(resolveSiteIdByHost(host), host).toBe('javbus');
    }
  });

  it('MissAV：官方族八域都算这一站（此前截图保护完全不认这一站）', () => {
    for (const host of SITE_LINE_TYPE_META.missav.builtinHosts) {
      expect(resolveSiteIdByHost(host), host).toBe('missav');
    }
  });

  it('StripChat：主域与语言子域都算这一站', () => {
    expect(resolveSiteIdByHost('stripchat.com')).toBe('stripchat');
    expect(resolveSiteIdByHost('www.stripchat.com')).toBe('stripchat');
    expect(resolveSiteIdByHost('zh.stripchat.com')).toBe('stripchat');
  });

  it('仿冒写法一律不认领（清单后缀与可注册域两条通道都拒绝）', () => {
    const rejected = [
      'javdb.com.evil.com',
      'eviljavdb.com',
      'javdb568.evil.com',
      'missav.com.evil.io',
      'evilstripchat.com',
      'stripchat.com.evil.io',
      // missav 仿冒 farm：不在任何一张登记表里，结论就是「认不出」
      'missav.com',
      'missav.asia',
      'missav123.com',
    ];
    for (const host of rejected) {
      expect(resolveSiteIdByHost(host), host).toBeNull();
    }
  });

  it('空值、非法主机名、其它域名都认不出站点', () => {
    for (const host of ['', '   ', 'example.com', 'localhost', '127.0.0.1', 'javdb.com.']) {
      expect(resolveSiteIdByHost(host), host).toBeNull();
    }
    expect(resolveSiteIdByHost(undefined)).toBeNull();
    expect(resolveSiteIdByHost(null)).toBeNull();
  });

  it('cookie 的域写法（前导点）照常命中，带尾点的非法写法不命中', () => {
    expect(resolveSiteIdByHost('.javdb.com')).toBe('javdb');
    expect(resolveSiteIdByHost('.missav.ws')).toBe('missav');
  });

  it('带端口的写法照旧归到同一站', () => {
    expect(resolveSiteIdByHost('javdb.com:443')).toBe('javdb');
  });
});

describe('resolveSiteIdByHost · 用户配置的线路域名', () => {
  it('用户自配的镜像域名归到对应站点', () => {
    const routes = {
      missav: { primary: 'https://missav.example-mirror.com', alternatives: [{ url: 'https://missav-2.example.net', enabled: true }] },
    };
    expect(resolveSiteIdByHost('missav.example-mirror.com', routes)).toBe('missav');
    expect(resolveSiteIdByHost('missav-2.example.net', routes)).toBe('missav');
  });

  it('关掉或标了未适配的线路不带来新的域名边界', () => {
    const routes = {
      javdb: {
        primary: 'https://javdb.com',
        alternatives: [
          { url: 'https://off.example.net', enabled: false },
          { url: 'https://na.example.net', enabled: true, adapted: false },
        ],
      },
    };
    expect(resolveSiteIdByHost('off.example.net', routes)).toBeNull();
    expect(resolveSiteIdByHost('na.example.net', routes)).toBeNull();
    // 内置域名不受线路旗标影响
    expect(resolveSiteIdByHost('javdb.com', routes)).toBe('javdb');
  });

  it('线路段形状不可信时不炸（存储数据不做假设）', () => {
    expect(resolveSiteIdByHost('javdb.com', { javdb: null })).toBe('javdb');
    expect(resolveSiteIdByHost('x.example.net', { javdb: { alternatives: '坏了' } })).toBeNull();
    expect(resolveSiteIdByHost('x.example.net', undefined)).toBeNull();
  });
});

describe('resolveSiteIdByUrl', () => {
  it('URL 对象、location 形状、完整地址字符串三种入参同一结果', () => {
    expect(resolveSiteIdByUrl(new URL('https://missav.ws/cn/ssis-960'))).toBe('missav');
    expect(resolveSiteIdByUrl({ hostname: 'javdb.com', pathname: '/v/abc' })).toBe('javdb');
    expect(resolveSiteIdByUrl('https://www.javbus.com/ABP-123')).toBe('javbus');
    expect(resolveSiteIdByUrl('不是地址')).toBeNull();
    expect(resolveSiteIdByUrl(null)).toBeNull();
  });

  it('协议与路径不参与站点判定', () => {
    expect(resolveSiteIdByUrl('http://javdb.com/anything?x=1')).toBe('javdb');
  });
});

describe('hostMatchesSite', () => {
  it('站点缺省或空主机名都给 false', () => {
    expect(hostMatchesSite(undefined, 'javdb.com')).toBe(false);
    expect(hostMatchesSite('javdb', '')).toBe(false);
    expect(hostMatchesSite('javdb', 'missav.ws')).toBe(false);
  });
});

describe('名册覆盖防漂移', () => {
  it('站点名册的每一站都能被主机判定认出来（登记了站点却认不出域名=功能静默不生效）', () => {
    for (const siteId of listRosterSiteIds()) {
      const sampleHost = SITE_LINE_TYPE_META[siteId as keyof typeof SITE_LINE_TYPE_META]?.builtinHosts[0]
        ?? (siteId === 'stripchat' ? 'stripchat.com' : '');
      expect(sampleHost, `站点 ${siteId} 需要一个可用于识别的域名`).toBeTruthy();
      expect(resolveSiteIdByHost(sampleHost), `域名 ${sampleHost} 应归到 ${siteId}`).toBe(siteId);
    }
  });

  it('名册来源就是站点登记表，本模块不另立站点清单', () => {
    expect([...listRosterSiteIds()].sort()).toEqual([...REGISTERED_SITE_IDS].map(String).sort());
  });
});
