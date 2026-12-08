/**
 * @file siteHostDomainSingleSource.test.ts
 * @description 站点域名的唯一来源锁：域名 → 站点必须由站点名册回答，消费方不许自带清单
 * @module tests/regression
 *
 * 立约原因（12-08）：同一条「这个主机算哪一站」的问题，仓里一度有多份互不同源的答案——
 * 站点表 `shared/siteLines.ts`（内置域 + 域族规则 + 出厂线路）、`manifest.json` 的浏览器匹配范围、
 * `listDisplayControl.ts` 的三域数组、`superRankingNav.ts` 的三域判定、`passwordHelper-standalone.ts`
 * 的逐条手写 + `includes('javdb')` 兜底。后果是**线路配成 javdb36 时**站点表认得这一站，
 * 列表显示控制与超排导航却认不出，功能静默不生效（用户只看到"开关点了没反应"）。
 *
 * 本文件做三件事：
 * 1. 正向对齐：站点表列出的每个主机，反查站点必须回到同一站，且三个消费方与站点表的答案一致；
 * 2. 反向锁：这三个消费方源文件里不许再出现 javdb 族域名字面量（注释、测试不在面内）；
 * 3. manifest 对齐：浏览器匹配范围必须与内置域清单的可注册域集合一致（manifest 是静态 JSON，
 *    只能手写第二份，靠这条锁保证两份不漂移；理由见下方 `manifest 为什么必须手写两份`）。
 *
 * 盲区（不假装这条锁万能）：域名字面量先存进变量再拼、把清单挪进 JSON/HTML 资源、
 * 或者新站用别的形状判定——都不在文本扫描面内，属 review 面。
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import manifest from '../../apps/extension/src/manifest.json';
import { isListDisplayControlAllowedHost } from '../../apps/extension/src/features/listEnhancement/ui/listDisplayControl';
import { isSuperRankingSupportedHost } from '../../apps/extension/src/features/rankings/superRankingNav';
import {
  hostMatchesSite,
  resolveSiteIdByHost,
} from '../../apps/extension/src/features/siteSupport/domain/siteHosts';
import {
  SITE_LINE_TYPE_META,
  SITE_LINE_TYPES,
  originOf,
  registrableDomainOf,
  type SiteLineType,
} from '../../apps/extension/src/shared/siteLines';

const root = process.cwd();

/** 默认必须用站点名册判定的消费方（新增一处同类判定就加进这张表，锁自动生效）。 */
const CONSUMER_FILES: readonly string[] = [
  'apps/extension/src/features/listEnhancement/ui/listDisplayControl.ts',
  'apps/extension/src/features/rankings/superRankingNav.ts',
  'apps/extension/src/content/passwordHelper-standalone.ts',
];

/** 站点表覆盖到的品牌族：只认这些形状的域名字面量，页面 URL 模板与 CDN 域不在面内。 */
const SITE_BRANDS: readonly SiteLineType[] = ['javdb', 'javbus', 'missav'];

/** javdb 族域名字面量（含 570/575 这类编号镜像）。 */
const SITE_DOMAIN_LITERAL = /(?:javdb|javbus|missav|seejav|busjav|fanbus)[a-z0-9-]*\.(?:com|ws|cyou|ai|cm|vip|run|chat|cloud)\b/i;

/** 站点表里这一站的全部主机：内置域 + 出厂主线路 + 出厂备用线路。 */
function hostsOfSite(siteType: SiteLineType): string[] {
  const meta = SITE_LINE_TYPE_META[siteType];
  const hosts = new Set<string>(meta.builtinHosts);
  for (const url of [meta.defaultPrimary, ...meta.defaultAlternatives.map((line) => line.url)]) {
    const host = (originOf(url) ?? '').replace(/^https?:\/\//, '');
    if (host) hosts.add(host);
  }
  return [...hosts];
}

/**
 * 去掉行尾注释后再判：`hostMatchesSite('javdb', host); // 见 javdb36` 这种说明不该红。
 * 只砍「前面不是冒号」的 `//`，免得把 `https://…` 一起砍掉（那正是要抓的形态）。
 */
function stripLineComment(line: string): string {
  return line.replace(/(^|[^:])\/\/.*$/, '$1');
}

describe('站点域名的唯一来源（正向对齐）', () => {
  it('站点表列出的每个主机都反查回同一站（不串站、不漏站）', () => {
    for (const siteType of SITE_LINE_TYPES) {
      for (const host of hostsOfSite(siteType)) {
        expect(resolveSiteIdByHost(host), `${host} 应归 ${siteType}`).toBe(siteType);
      }
    }
  });

  it('用户自配线路也进同一套判定：线路管理里加的主机同样算这一站', () => {
    expect(resolveSiteIdByHost('javdb-mirror.example')).toBeNull();
    expect(hostMatchesSite('javdb', 'javdb-mirror.example', {
      javdb: { primary: 'https://javdb-mirror.example' },
    })).toBe(true);
    expect(resolveSiteIdByHost('javdb-mirror.example', {
      javdb: { primary: 'https://javdb-mirror.example' },
    })).toBe('javdb');
  });

  it('列表显示控制与超排导航跟着站点表走：javdb 族生效，别的站一律不生效', () => {
    for (const siteType of SITE_LINE_TYPES) {
      const expected = siteType === 'javdb';
      for (const host of hostsOfSite(siteType)) {
        expect(isListDisplayControlAllowedHost(host), `列表显示控制 @ ${host}（${siteType}）`).toBe(expected);
        expect(isSuperRankingSupportedHost(host), `超排导航 @ ${host}（${siteType}）`).toBe(expected);
      }
    }
    // 仿冒写法两种通道都不认
    expect(isListDisplayControlAllowedHost('javdb.com.evil.com')).toBe(false);
    expect(isSuperRankingSupportedHost('eviljavdb.com')).toBe(false);
  });

  it('javdb36 这条线路：站点表、列表显示控制、超排导航三处读数一致', () => {
    // 改前读数（12-08 实测，HEAD 8834c15c6）：站点表 = javdb，列表显示控制 = false，
    // 超排导航 = false —— 同一台主机三份答案，两个功能静默不生效。
    expect(resolveSiteIdByHost('javdb36.com')).toBe('javdb');
    expect(isListDisplayControlAllowedHost('javdb36.com')).toBe(true);
    expect(isSuperRankingSupportedHost('javdb36.com')).toBe(true);
  });
});

describe('站点域名的唯一来源（反向锁：消费方不许自带清单）', () => {
  it('扫描面自覆盖：三个消费方都要真的读到，文件改名/移动即红', () => {
    const markers: Record<string, string> = {
      'apps/extension/src/features/listEnhancement/ui/listDisplayControl.ts': 'isListDisplayControlAllowedHost',
      'apps/extension/src/features/rankings/superRankingNav.ts': 'isSuperRankingSupportedHost',
      'apps/extension/src/content/passwordHelper-standalone.ts': 'isCoveredByMainContentScript',
    };
    for (const file of CONSUMER_FILES) {
      const source = fs.readFileSync(path.resolve(root, file), 'utf8');
      expect(source.length, `${file} 读出来是空的，扫描面失效`).toBeGreaterThan(500);
      expect(source, `${file} 里找不到 ${markers[file]}，本锁的扫描面已漂移`).toContain(markers[file]);
      expect(source, `${file} 没接站点名册（hostMatchesSite）`).toContain('hostMatchesSite');
    }
  });

  it('这三个文件里不许再出现 javdb 族域名字面量（注释不算，测试不在面内）', () => {
    const hits: string[] = [];
    for (const file of CONSUMER_FILES) {
      const lines = fs.readFileSync(path.resolve(root, file), 'utf8').split(/\r?\n/);
      lines.forEach((line, index) => {
        const trimmed = line.trim();
        if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return;
        const code = stripLineComment(line);
        if (SITE_DOMAIN_LITERAL.test(code)) hits.push(`${file}:${index + 1} ${trimmed}`);
      });
    }
    expect(
      hits,
      `域名清单只许在 shared/siteLines.ts 的站点表里写一次；要判站点请用 hostMatchesSite。命中：\n${hits.join('\n')}`,
    ).toEqual([]);
  });
});

/**
 * manifest 为什么必须手写两份（不自动派生）：
 * `matches` / `host_permissions` 是 Chrome 在**安装时**读的静态 JSON，导入不了 TS 常量；
 * 反过来用脚本生成 manifest 会让"装到浏览器里的匹配范围"多一道构建期加工，
 * 且匹配范围本身有独立约束（子域通配、协议、路径、`<all_urls>` 兜底），不能等于内置域清单。
 * 所以这里不改 manifest 一个字，只用一条锁把「站点表内置域」与「manifest 站点段」钉成同一集合：
 * 谁在站点表加一个内置镜像却忘了让浏览器也匹配它（或反过来），这条锁就红。
 */
describe('manifest 的站点匹配段与内置域清单对齐', () => {
  type PatternHosts = Record<string, string[]>;

  function hostsFromPatterns(patterns: readonly string[]): PatternHosts {
    const out: PatternHosts = { javdb: [], javbus: [], missav: [] };
    for (const pattern of patterns) {
      const matched = /^[a-z*]+:\/\/([^/]+)\//i.exec(pattern);
      if (!matched) continue;
      const host = matched[1].replace(/^\*\./, '').toLowerCase();
      const registrable = registrableDomainOf(host);
      if (!registrable) continue;
      const label = registrable.slice(0, registrable.indexOf('.'));
      for (const brand of SITE_BRANDS) {
        if (label === brand || label.startsWith(brand)) {
          if (!out[brand].includes(registrable)) out[brand].push(registrable);
        }
      }
    }
    for (const brand of SITE_BRANDS) out[brand].sort();
    return out;
  }

  function expectedHosts(brand: SiteLineType): string[] {
    return [...new Set(SITE_LINE_TYPE_META[brand].builtinHosts.map((host) => registrableDomainOf(host)))].sort();
  }

  const contentMatches = manifest.content_scripts[0].matches;
  const hostPermissions = manifest.host_permissions;

  it('content_scripts[0] 就是站点主内容脚本（防止查错块）', () => {
    expect(manifest.content_scripts[0].js).toContain('content/index.ts');
    expect(contentMatches).toContain('*://*.javbus.com/*');
  });

  it('content_scripts.matches 的站点段 = 各站内置域的可注册域集合', () => {
    const actual = hostsFromPatterns(contentMatches);
    for (const brand of SITE_BRANDS) {
      expect(actual[brand], `content_scripts.matches 的 ${brand} 段与站点表内置域不一致`).toEqual(expectedHosts(brand));
    }
  });

  it('host_permissions 的站点段与 content_scripts 同集合（两处手写也不能互相漂移）', () => {
    const content = hostsFromPatterns(contentMatches);
    const permissions = hostsFromPatterns(hostPermissions);
    for (const brand of SITE_BRANDS) {
      expect(permissions[brand], `host_permissions 的 ${brand} 段与站点表内置域不一致`).toEqual(expectedHosts(brand));
      expect(permissions[brand], `host_permissions 与 content_scripts 的 ${brand} 段不一致`).toEqual(content[brand]);
    }
  });
});