/**
 * @file manifest.domains.test.ts
 * @description 2026-11-20 实勘定罪：manifest 权限/注入两表与 missav 官方域族（八域）一致性锁。
 *
 * 背景：missav 官方镜像依赖 manifest 静态 matches，动态注入（dynamicContentScripts）补的是
 * 用户自配线路那一段——现在它按站点线路表遍历，missav 的配置线路同样在注入面内；
 * 故扩族必须两表同步，且仿冒 farm（missav.com/.asia/.com.tw/missav123.com）与
 * 掉线/存疑域（life/shop/live）禁止取得权限或内容注入。判定见
 * .trellis/tasks/11-20-cloud-2-0-plan/research/2026-11-20-domain-fix.md。
 */
import { describe, expect, it } from 'vitest';

import manifest from './manifest.json';
import { SITE_LINE_TYPES, SITE_LINE_TYPE_META } from './shared/siteLines';

const hostPermissions = manifest.host_permissions as string[];
const contentMatches = (manifest.content_scripts as Array<{ matches: string[] }>)[0].matches;

describe('manifest missav 域名两表锁', () => {
  it.each(SITE_LINE_TYPE_META.missav.builtinHosts)('官方族域 https://%s/* 同时登记在 host_permissions 与 content_scripts', (host) => {
    expect(hostPermissions).toContain(`https://${host}/*`);
    expect(contentMatches).toContain(`https://${host}/*`);
  });
  it('两表 missav 条目恰为八域（无漏无多）', () => {
    const pattern = /^https:\/\/missav\.[a-z]+\/\*$/;
    const family = SITE_LINE_TYPE_META.missav.builtinHosts.map((h) => `https://${h}/*`);
    expect(hostPermissions.filter((p) => pattern.test(p)).sort()).toEqual([...family].sort());
    expect(contentMatches.filter((p) => pattern.test(p)).sort()).toEqual([...family].sort());
  });
  it('仿冒 farm / 掉线 / 存疑域禁止出现在两表', () => {
    const banned = /missav\.(com|asia|live|life|shop)(?:[/.]|$)|missav123\.com/;
    expect(hostPermissions.filter((p) => banned.test(p))).toEqual([]);
    expect(contentMatches.filter((p) => banned.test(p))).toEqual([]);
  });
  it('fourhoi.com（官方封面 CDN）不登记：missav 封面仅 <img>/<a> 纯展示，无 fetch/下载/缓存代码路径（判定见 domain-fix.md；若未来加下载能力须同步补权限）', () => {
    expect(hostPermissions.filter((p) => p.includes('fourhoi'))).toEqual([]);
    expect(contentMatches.filter((p) => p.includes('fourhoi'))).toEqual([]);
  });
});

describe('manifest stripchat 主机权限形态（12-01 关注页采集接入）', () => {
  // 采集走后台按需注入（chrome.scripting），不做静态内容脚本注入，因此只动 host_permissions 一表。
  it('显式登记主域与子域两条通配（zh./www. 等语言子域在采集观测中出现过）', () => {
    expect(hostPermissions).toContain('*://stripchat.com/*');
    expect(hostPermissions).toContain('*://*.stripchat.com/*');
  });

  it('stripchat 条目恰为两条，形态钉死（改写法前先过一遍这条的用意）', () => {
    const family = hostPermissions.filter((p) => p.includes('stripchat'));
    expect(family.sort()).toEqual(['*://*.stripchat.com/*', '*://stripchat.com/*']);
  });

  it('不给静态内容脚本注入 stripchat：影片页快照流程与该站无关', () => {
    expect(contentMatches.filter((p) => p.includes('stripchat'))).toEqual([]);
  });

  it('头像 CDN 域不在权限清单里：头像只存地址，不经扩展代取图（断言对象是权限清单本身）', () => {
    expect(hostPermissions.filter((p) => p.includes('doppiocdn'))).toEqual([]);
    const otherTables = (manifest.content_scripts as Array<{ matches: string[] }>)
      .flatMap((cs) => cs.matches)
      .concat(((manifest.web_accessible_resources as Array<{ matches: string[] }>) ?? []).flatMap((r) => r.matches));
    expect(otherTables.filter((p) => p.includes('doppiocdn'))).toEqual([]);
  });
});

/**
 * javdb / javbus 的两表对齐锁（missav 由上面那组按域族逐条钉住，这里补齐另两站）：
 * 站点线路表里登记的内置基线域，必须在 host_permissions 与 content_scripts 两表都能覆盖到。
 * 通了通配写法（`*://*.javdb.com/*` 覆盖 javdb.com 与其任意级子域）就算覆盖，不要求逐域列全。
 */
describe('manifest javdb / javbus 两表与站点线路表对齐', () => {
  for (const siteType of SITE_LINE_TYPES) {
    if (siteType === 'missav') continue; // missav 已有逐域全等锁
    for (const host of SITE_LINE_TYPE_META[siteType].builtinHosts) {
      it(`${siteType} 基线域 ${host} 同时被 host_permissions 与 content_scripts 覆盖`, () => {
        expect(
          hostPermissions.some((pattern) => patternCoversHost(pattern, host)),
          `host_permissions 里没有能覆盖 ${host} 的写法`,
        ).toBe(true);
        expect(
          contentMatches.some((pattern) => patternCoversHost(pattern, host)),
          `content_scripts 里没有能覆盖 ${host} 的写法`,
        ).toBe(true);
      });
    }
  }
});

/**
 * manifest 通配写法是否覆盖某个主机名：只认本仓用到的两种形态
 * `scheme://domain/*`（精确主机）与 `scheme://*.domain/*`（该域及其任意级子域），
 * 与 Chrome match pattern 语义一致，不做子串包含。
 */
function patternCoversHost(pattern: string, host: string): boolean {
  const match = /^(?:https?|\*):\/\/(\*\.)?([^/]+)\/\*$/.exec(pattern);
  if (!match) return false;
  const domain = match[2];
  if (!domain) return false;
  return match[1] === '*.' ? host === domain || host.endsWith(`.${domain}`) : host === domain;
}
