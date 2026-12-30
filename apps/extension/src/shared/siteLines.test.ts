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
  it('登记 javdb/javbus/missav/avmoo/javlibrary 五站点且元数据自洽', () => {
    expect(SITE_LINE_TYPES).toEqual(['javdb', 'javbus', 'missav', 'avmoo', 'javlibrary']);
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

// 2026-11-20 定罪锁（三分法与判定方法学见 .trellis/tasks/11-20-cloud-2-0-plan/research/2026-11-20-domain-fix.md；
// git 溯源 0e78a66e3 证明当初「镜像候选=missav.com/.ws/.asia」并无定罪依据，本表为首次定罪登记）：
// missav.ws=正站，.ai/.cm/.cyou/.vip/.run/.chat/.cloud=在用镜像候选；
// 仿冒 farm=com/.asia/.com.tw/missav123.com（301→仿冒首页，禁止登记）；
// 同族掉线=life(404 孤儿)/shop(523 桥接失败)——非仿冒但不入族；存疑未勘=live——同样不入族。
describe('missav 官方域族锁与仿冒域黑名单', () => {
  const MISSAV_FAMILY = ['missav.ws', 'missav.ai', 'missav.cm', 'missav.cyou', 'missav.vip', 'missav.run', 'missav.chat', 'missav.cloud'];
  const FAKE_MISSAV_HOSTS: readonly string[] = ['missav.com', 'missav.asia', 'missav.com.tw', 'missav123.com'];
  const NOT_CANDIDATE_HOSTS: readonly string[] = ['missav.life', 'missav.shop', 'missav.live'];

  it('builtinHosts 恰为在用域名族（正站+7 镜像，顺序无关全等）', () => {
    expect([...SITE_LINE_TYPE_META.missav.builtinHosts].sort()).toEqual([...MISSAV_FAMILY].sort());
  });

  it('官方域常量与主线路禁现仿冒/掉线/存疑域', () => {
    const forbidden = [...FAKE_MISSAV_HOSTS, ...NOT_CANDIDATE_HOSTS];
    for (const id of SITE_LINE_TYPES) {
      const meta = SITE_LINE_TYPE_META[id];
      const primaryHost = (originOf(meta.defaultPrimary) || '').replace(/^https?:\/\//, '');
      expect(forbidden).not.toContain(primaryHost);
      for (const host of meta.builtinHosts) {
        expect(forbidden.some((bad) => host === bad || host.endsWith(`.${bad}`))).toBe(false);
      }
    }
  });

  it('镜像族全域按内置基线自动判定 missav 已适配（popup「是否支持」与内容注册同一口径）', () => {
    for (const host of MISSAV_FAMILY) {
      expect(resolveSiteLine(`https://${host}/cn/ssis-960`, undefined)).toMatchObject({
        matched: true,
        siteType: 'missav',
        source: 'builtin',
        adapted: true,
        effective: true,
      });
    }
  });

  it('仿冒域未配置时一律未命中（不得进任何线路判定或内置基线）', () => {
    for (const fake of FAKE_MISSAV_HOSTS) {
      expect(resolveSiteLine(`https://${fake}/ssis-960`, undefined)).toMatchObject({ matched: false, reason: 'unmatched' });
      expect(resolveSiteLine(`https://${fake}/`, undefined).effective).toBe(false);
    }
  });

  it('掉线/存疑域不入族也未命中（非仿冒定性，仅不登记；用户自配线路机制不受影响）', () => {
    for (const host of NOT_CANDIDATE_HOSTS) {
      expect(SITE_LINE_TYPE_META.missav.builtinHosts).not.toContain(host);
      expect(resolveSiteLine(`https://${host}/ssis-960`, undefined)).toMatchObject({ matched: false, reason: 'unmatched' });
    }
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

  it('自定义线路与 missav 段命中各自的站点类型（配置实体优先于内置基线）', () => {
    // 夹具用官方族内域（missav.ws/.ai）验证「配置覆盖内置」的优先级机制；仿冒域 missav.com/.asia 禁用作夹具（黑名单用例见上方锁）。
    const routes = {
      missav: { primary: 'https://missav.ws', alternatives: [{ url: 'https://missav.ai', enabled: true }] },
    };
    expect(resolveSiteLine('https://missav.ws/filters', routes)).toMatchObject({
      siteType: 'missav',
      source: 'configured',
      isPrimary: true,
      effective: true,
    });
    expect(resolveSiteLine('https://missav.ai/', routes)).toMatchObject({ siteType: 'missav', source: 'configured', isPrimary: false });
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
