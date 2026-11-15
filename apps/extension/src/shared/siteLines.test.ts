/**
 * @file siteLines.test.ts
 * @description 站点类型注册表与线路适配解析测试
 * @module shared
 */
import { describe, expect, it } from 'vitest';
import {
  adaptedConfiguredOrigins,
  isSiteLineType,
  normalizeSiteLineType,
  originOf,
  resolveSiteLine,
  SITE_LINE_TYPES,
  SITE_LINE_TYPE_META,
} from './siteLines';

describe('siteLines 站点类型注册表', () => {
  it('登记 javdb/javbus/missav 三站点且元数据自洽', () => {
    expect(SITE_LINE_TYPES).toEqual(['javdb', 'javbus', 'missav']);
    for (const id of SITE_LINE_TYPES) {
      const meta = SITE_LINE_TYPE_META[id];
      expect(meta.id).toBe(id);
      expect(meta.label.length).toBeGreaterThan(0);
      expect(originOf(meta.defaultPrimary)).not.toBeNull();
      expect(meta.builtinHosts.length).toBeGreaterThan(0);
    }
    expect(SITE_LINE_TYPE_META.missav.defaultPrimary).toBe('https://missav.ws');
  });

  it('isSiteLineType / normalizeSiteLineType 只认注册站点', () => {
    expect(isSiteLineType('javdb')).toBe(true);
    expect(isSiteLineType('missav')).toBe(true);
    expect(isSiteLineType('javhd')).toBe(false);
    expect(isSiteLineType(undefined)).toBe(false);
    expect(normalizeSiteLineType('javbus')).toBe('javbus');
    expect(normalizeSiteLineType('nope')).toBe('javdb');
    expect(normalizeSiteLineType(undefined, 'missav')).toBe('missav');
  });
});

describe('originOf', () => {
  it('归一 http(s) origin，拒绝非法与非网页协议', () => {
    expect(originOf('https://javdb.com/v/abc')).toBe('https://javdb.com');
    expect(originOf('http://javdb.com')).toBe('http://javdb.com');
    expect(originOf('https://x.test:8443/a')).toBe('https://x.test:8443');
    expect(originOf('javascript:alert(1)')).toBeNull();
    expect(originOf('')).toBeNull();
    expect(originOf(undefined)).toBeNull();
    expect(originOf(123)).toBeNull();
  });
});

describe('resolveSiteLine', () => {
  it('无配置时按内置域名自动判定为已适配', () => {
    for (const url of ['https://javdb.com/v/1', 'https://www.javdb.com/', 'https://javdb575.com']) {
      expect(resolveSiteLine(url, undefined)).toMatchObject({
        matched: true,
        siteType: 'javdb',
        source: 'builtin',
        adapted: true,
        effective: true,
      });
    }
    expect(resolveSiteLine('https://www.javbus.com/GYCAB', undefined)).toMatchObject({
      siteType: 'javbus',
      source: 'builtin',
      effective: true,
    });
    expect(resolveSiteLine('https://missav.ws/cn/abc', undefined)).toMatchObject({
      siteType: 'missav',
      source: 'builtin',
      effective: true,
    });
  });

  it('未注册域名与非法 URL 判为未命中', () => {
    expect(resolveSiteLine('https://javdb.com.attacker.test/v/1', undefined)).toMatchObject({
      matched: false,
      effective: false,
      reason: 'unmatched',
    });
    expect(resolveSiteLine('https://example.com', undefined).matched).toBe(false);
    expect(resolveSiteLine('not-a-url', undefined).matched).toBe(false);
  });

  it('配置线路旗标优先于内置基线（用户覆盖生效）', () => {
    const routes = {
      javdb: { primary: 'https://javdb.com', primaryAdapted: false, alternatives: [] },
    };
    expect(resolveSiteLine('https://javdb.com', routes)).toMatchObject({
      source: 'configured',
      isPrimary: true,
      adapted: false,
      effective: false,
      reason: 'unadapted',
    });
    // 同站点其他内置域名不受主线路覆盖影响
    expect(resolveSiteLine('https://www.javdb.com', routes)).toMatchObject({ source: 'builtin', effective: true });
  });

  it('备用线路缺省启用+适配，禁用或未适配分别给出原因', () => {
    const routes = {
      javdb: {
        primary: 'https://javdb.com',
        alternatives: [
          { url: 'https://javdb36.com', enabled: true },
          { url: 'https://javdb100.com', enabled: false, adapted: true },
          { url: 'https://javdb200.com', enabled: true, adapted: false },
        ],
      },
    };
    expect(resolveSiteLine('https://javdb36.com', routes)).toMatchObject({
      source: 'configured',
      isPrimary: false,
      enabled: true,
      adapted: true,
      effective: true,
    });
    expect(resolveSiteLine('https://javdb100.com', routes)).toMatchObject({ effective: false, reason: 'disabled' });
    expect(resolveSiteLine('https://javdb200.com', routes)).toMatchObject({ effective: false, reason: 'unadapted' });
  });

  it('自定义线路与 missav 段命中各自的站点类型', () => {
    const routes = {
      missav: { primary: 'https://missav.asia', alternatives: [{ url: 'https://missav.live', enabled: true }] },
    };
    expect(resolveSiteLine('https://missav.asia/filters', routes)).toMatchObject({
      siteType: 'missav',
      isPrimary: true,
      effective: true,
    });
    expect(resolveSiteLine('https://missav.live/', routes)).toMatchObject({ siteType: 'missav', isPrimary: false });
  });

  it('脏数据（非数组 alternatives、非法 url）不抛错', () => {
    expect(resolveSiteLine('https://a.test', { javdb: { primary: 1, alternatives: 'x' } }).matched).toBe(false);
    expect(resolveSiteLine('https://a.test', { javdb: { alternatives: [null, { url: 'ftp://a.test' }] } }).matched).toBe(false);
  });
});

describe('adaptedConfiguredOrigins', () => {
  it('输出启用且已适配的配置线路 origin（缺省旗标视为已适配）', () => {
    const origins = adaptedConfiguredOrigins({
      primary: 'https://javdb.com/',
      alternatives: [
        { url: 'https://javdb36.com', enabled: true },
        { url: 'https://javdb100.com', enabled: false },
        { url: 'https://javdb200.com', enabled: true, adapted: false },
        { url: 'https://www.javdb.com', enabled: true, adapted: true },
      ],
    });
    expect(origins).toEqual([
      'https://javdb.com',
      'https://javdb36.com',
      'https://www.javdb.com',
    ]);
  });

  it('主线路 primaryAdapted=false 时剔除主线路', () => {
    expect(adaptedConfiguredOrigins({ primary: 'https://javdb.com', primaryAdapted: false, alternatives: [] })).toEqual([]);
    expect(adaptedConfiguredOrigins(undefined)).toEqual([]);
  });
});
