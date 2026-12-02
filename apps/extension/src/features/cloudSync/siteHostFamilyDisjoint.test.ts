/**
 * @file siteHostFamilyDisjoint.test.ts
 * @description 防漂移闸：任意两站的域家族必须不相交——A 站的家族不许含 B 站的官方域
 * @module features/cloudSync
 *
 * 起因（12-02）：`JAVDB_MIRROR_HOSTS` 里混进了 `javbus.com`，于是 JavDB 的上行采集与探针会把 JavBus 域上的
 * cookie 当自己人。这类跨站污染不会只有一处，所以这里**不写死"javdb 与 javbus 这一对"**，
 * 而是把所有已登记的家族来源全枚举一遍做两两检查：将来谁往 A 站清单里粘一个 B 站的域，这里直接红。
 *
 * 只比官方域面：清单里登记的都是各站官方域（仿冒 farm 从来没进过表，见 `shared/siteLines.ts` missav 块的三分法），
 * 所以这一层不需要额外黑名单。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SITE_LINE_TYPES,
  SITE_LINE_TYPE_META,
  hostMatchesDomainFamily,
  originOf,
  siteHostFamilyRules,
  type SiteHostFamilyRule,
} from '../../shared/siteLines';
import { SITE_SESSION_COOKIE_POLICIES, listedSessionCookieSites, siteSessionCookiePolicy } from '../../shared/protocols/siteSessionCookies';
import { createDefaultRouteSettings, type RouteSettings } from '../routeManagement/defaultRoutes';
import { JAVDB_MIRROR_HOSTS } from './javdbSessionVault';
import { SITE_SESSION_SPECS, readSiteHostFamily } from './siteSessionVault';

/** 只给 storage 的最小 chrome 桩：readSiteHostFamily 要读 settings.routes 那一段 */
function stubRoutes(routes: Record<string, unknown>): void {
  const store: Record<string, unknown> = { settings: { routes } };
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: vi.fn((keys: unknown, cb: (items: Record<string, unknown>) => void) => {
          queueMicrotask(() => {
            const out: Record<string, unknown> = {};
            const list = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(store);
            for (const k of list) if (store[k] !== undefined) out[k] = structuredClone(store[k]);
            cb(out);
          });
        }),
      },
    },
    runtime: { lastError: undefined },
  });
}

/** 一处家族来源：站点 + 它登记的域名清单 + 域族形状规则。 */
interface FamilySource {
  /** 来源标签：报错时说清是哪张表的锅 */
  source: string;
  siteId: string;
  hosts: readonly string[];
  rules: readonly SiteHostFamilyRule[];
}

/**
 * 把一份线路配置摊成"站点 → 域名清单"，读法与采集侧 `routeBlockHosts` 完全一致
 * （primary / preferredUrl / alternatives[].url），这样默认线路表里塞进别站的域也会被查出来。
 */
function routeHostsBySite(routes: RouteSettings): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [siteId, block] of Object.entries(routes as Record<string, unknown>)) {
    if (!block || typeof block !== 'object') continue;
    const b = block as Record<string, unknown>;
    const hosts = new Set<string>();
    const push = (url: unknown) => {
      const origin = originOf(url);
      if (!origin) return;
      const host = origin.replace(/^https?:\/\//, '').replace(/:\d+$/, '');
      if (host) hosts.add(host);
    };
    push(b.primary);
    push(b.preferredUrl);
    if (Array.isArray(b.alternatives)) {
      for (const alt of b.alternatives) push((alt as Record<string, unknown>)?.url);
    }
    out[siteId] = Array.from(hosts);
  }
  return out;
}

/**
 * 全仓已登记的域家族来源，逐张表枚举，一张都不漏：
 * 线路表（站点注册表）/ cookie 取用清单 / 会话规格表 / JavDB 上行用的那份镜像常量。
 */
const SOURCES: FamilySource[] = [
  ...SITE_LINE_TYPES.map((siteId) => ({
    source: `SITE_LINE_TYPE_META.${siteId}`,
    siteId,
    hosts: SITE_LINE_TYPE_META[siteId].builtinHosts,
    rules: SITE_LINE_TYPE_META[siteId].hostFamilyRules ?? [],
  })),
  ...listedSessionCookieSites().map((siteId) => ({
    source: `SITE_SESSION_COOKIE_POLICIES.${siteId}`,
    siteId,
    hosts: SITE_SESSION_COOKIE_POLICIES[siteId].builtinHosts,
    rules: SITE_SESSION_COOKIE_POLICIES[siteId].hostFamilyRules ?? [],
  })),
  ...Object.keys(SITE_SESSION_SPECS).map((siteId) => ({
    source: `SITE_SESSION_SPECS.${siteId}`,
    siteId,
    hosts: SITE_SESSION_SPECS[siteId as keyof typeof SITE_SESSION_SPECS].builtinHosts,
    rules: SITE_SESSION_SPECS[siteId as keyof typeof SITE_SESSION_SPECS].hostFamilyRules,
  })),
  {
    source: 'JAVDB_MIRROR_HOSTS',
    siteId: 'javdb',
    hosts: [...JAVDB_MIRROR_HOSTS],
    rules: SITE_LINE_TYPE_META.javdb.hostFamilyRules ?? [],
  },
  // 出厂默认线路也是家族来源之一：默认线路把 A 站指到 B 站的域，同样是要防的污染
  ...Object.entries(routeHostsBySite(createDefaultRouteSettings(1760000000000))).map(([siteId, hosts]) => ({
    source: `createDefaultRouteSettings().${siteId}`,
    siteId,
    hosts,
    rules: SITE_LINE_TYPE_META[siteId as keyof typeof SITE_LINE_TYPE_META]?.hostFamilyRules ?? [],
  })),
];

/** 一个站点摊平后的家族：各张表里属于它的域名清单取并集，域族形状规则也取并集。 */
function familyOf(siteId: string): FamilySource {
  const hosts = new Set<string>();
  const rules: SiteHostFamilyRule[] = [];
  for (const s of SOURCES) {
    if (s.siteId !== siteId) continue;
    for (const h of s.hosts) hosts.add(h);
    for (const r of s.rules) {
      const same = (x: SiteHostFamilyRule) => x.brand === r.brand && x.numbered === r.numbered && x.tlds.join() === r.tlds.join();
      if (!rules.some(same)) rules.push(r);
    }
  }
  return { source: siteId, siteId, hosts: Array.from(hosts), rules };
}

const SITE_IDS = Array.from(new Set(SOURCES.map((s) => s.siteId))).sort();

describe('域家族登记表的全枚举（先确认闸覆盖到了每张表）', () => {
  it('枚举到的站点不止两三个，来源表一张都不漏', () => {
    expect(SITE_IDS.length).toBeGreaterThanOrEqual(4);
    expect(SITE_IDS).toEqual(expect.arrayContaining(['javdb', 'javbus', 'missav', 'stripchat']));
    const covered = new Set(SOURCES.map((s) => s.source));
    for (const table of ['SITE_LINE_TYPE_META.javdb', 'SITE_SESSION_COOKIE_POLICIES.stripchat', 'SITE_SESSION_SPECS.missav', 'JAVDB_MIRROR_HOSTS']) {
      expect(covered.has(table), `漏了来源表 ${table}`).toBe(true);
    }
  });

  it('每张表的每一处都登记了域名清单（空清单等于把这一站从家族里抹掉）', () => {
    for (const s of SOURCES) {
      expect(s.hosts.length, `${s.source} 域名清单为空`).toBeGreaterThan(0);
    }
  });
});

describe('防漂移闸 · 任意两站的域家族不相交', () => {
  it('A 站登记的官方域，一律不许命中 B 站的家族（清单 + 域族形状规则）', () => {
    // 先收集全部违规再一次报出：一处红就中断的话，第二处污染就看不见了
    const violations: string[] = [];
    for (const ownId of SITE_IDS) {
      const own = familyOf(ownId);
      for (const otherId of SITE_IDS) {
        if (otherId === ownId) continue;
        const other = familyOf(otherId);
        for (const host of own.hosts) {
          if (hostMatchesDomainFamily(host, other.hosts, other.rules)) {
            violations.push(`${ownId} 的域 ${host} 落进了 ${otherId} 的域家族`);
          }
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('两站的域族形状规则不许同源（同品牌 + 同顶级域 = 一族两主）', () => {
    const collisions: string[] = [];
    for (const a of SITE_IDS) {
      for (const b of SITE_IDS) {
        if (a >= b) continue;
        for (const ra of familyOf(a).rules) {
          for (const rb of familyOf(b).rules) {
            const sharedTld = ra.tlds.filter((t) => rb.tlds.includes(t));
            if (ra.brand === rb.brand && sharedTld.length > 0) {
              collisions.push(`${a} 与 ${b} 的域族规则同为 ${ra.brand}.{${sharedTld.join(',')}}`);
            }
          }
        }
      }
    }
    expect(collisions).toEqual([]);
  });
});

describe('防漂移闸 · 用户自配线路的并入只吃本站那一段', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('给 javdb 配的线路不会并进 javbus 的家族，反之也一样', async () => {
    stubRoutes({
      javdb: { primary: 'https://javdb568.com', alternatives: [{ url: 'https://db-mirror.example' }] },
      javbus: { primary: 'https://www.javbus.com', alternatives: [{ url: 'https://seejav.cyou' }] },
    });

    const javdb = await readSiteHostFamily('javdb');
    const javbus = await readSiteHostFamily('javbus');

    // 本站配的域进本站
    expect(javdb.hosts).toEqual(expect.arrayContaining(['javdb568.com', 'db-mirror.example']));
    expect(javbus.hosts).toEqual(expect.arrayContaining(['www.javbus.com', 'seejav.cyou']));
    // 别站的线路域名一律不进（这条是结构保证：并入的是 routes[siteId] 那一段）
    expect(javdb.hosts).not.toContain('www.javbus.com');
    expect(javdb.hosts).not.toContain('seejav.cyou');
    expect(javbus.hosts).not.toContain('javdb568.com');
    expect(javbus.hosts).not.toContain('db-mirror.example');
    // 而且别站的域也不该被本站判成同族
    for (const host of javbus.hosts) {
      expect(hostMatchesDomainFamily(host, javdb.hosts, javdb.rules), `javbus 的 ${host} 落进了 javdb 家族`).toBe(false);
    }
    for (const host of javdb.hosts) {
      expect(hostMatchesDomainFamily(host, javbus.hosts, javbus.rules), `javdb 的 ${host} 落进了 javbus 家族`).toBe(false);
    }
  });
});

describe('防漂移闸 · 同族域名表只登记一处（12-02 第③项）', () => {
  it('JavDB 的家族清单就是站点注册表里那一行本身，不是抄出来的第二份', () => {
    const source = SITE_LINE_TYPE_META.javdb.builtinHosts;
    // 断同引用：谁再复制一份字面量清单，这里立刻红——内容相等也不许，漂就是从"各自一份"开始的
    expect(JAVDB_MIRROR_HOSTS).toBe(source);
    expect(SITE_SESSION_SPECS.javdb.builtinHosts).toBe(source);
    expect(siteSessionCookiePolicy('javdb')?.builtinHosts).toBe(source);
    // 摊平后的家族 = 这一份 + 出厂默认线路那几项，不该再有第四处往里塞域名
    const expected = new Set([...source, ...routeHostsBySite(createDefaultRouteSettings(1760000000000)).javdb]);
    expect([...familyOf('javdb').hosts].sort()).toEqual(Array.from(expected).sort());
  });

  it('统一到线路表那 4 项之后，接受集一个字没变（www.javdb.com 本来就被后缀匹配命中）', () => {
    const rules = siteHostFamilyRules('javdb');
    const oldList = ['javdb.com', 'javdb570.com', 'javdb575.com'];
    const newList = SITE_LINE_TYPE_META.javdb.builtinHosts;
    const probes = [
      'javdb.com', 'www.javdb.com', 'm.javdb.com', 'a.www.javdb.com', 'javdb570.com', 'javdb575.com',
      'javdb568.com', 'www.javdb568.com', '.javdb568.com', 'db-mirror.example',
      'javdb.com.evil.com', 'eviljavdb.com', 'javdb568.evil.com', 'javdb568.com.',
      'javbus.com', 'www.javbus.com', 'missav.ws', 'stripchat.com', 'javdb.cc', '',
    ];
    for (const host of probes) {
      expect(hostMatchesDomainFamily(host, newList, rules), host)
        .toBe(hostMatchesDomainFamily(host, oldList, rules));
    }
    // 顺带钉住"这条族确实认 www.javdb.com"（统一前后的真值都在这里，不靠"看起来一样"）
    expect(hostMatchesDomainFamily('www.javdb.com', newList, rules)).toBe(true);
    expect(hostMatchesDomainFamily('javbus.com', newList, rules)).toBe(false);
  });
});
