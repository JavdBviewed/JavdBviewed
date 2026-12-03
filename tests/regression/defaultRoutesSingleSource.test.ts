/**
 * @file defaultRoutesSingleSource.test.ts
 * @description 默认线路单一事实源的防再抄锁：三站出厂线路与内置域名只能写在 shared/siteLines.ts
 * @module tests/regression
 *
 * 立约原因（12-04 用户原话：「我看你在很多个地方都是将 JaV 单独做的拆分还是考虑欠妥当……需要酌情而论」）：
 * 同一件事——三站的默认线路与内置域名——仓里一度存在四套互不一致的抄本：
 * 线路管理页两套（`DEFAULT_ROUTES` 三条 JavDB 备用线路 / `RESET_DEFAULT_ROUTES` 两条且首条叫「备用线路」）、
 * 遗留线路面板一套（少 MissAV 整段）、后台出厂配置一套（JavBus 三条防屏蔽地址只在这份里有）。
 * 现在这些都从 `SITE_LINE_TYPE_META` 派生，本文件负责拦住"再新写一份"。
 *
 * 本文件做两件事：
 * 1. 正向锁住派生链：站点表 → `createDefaultRouteSettings` → 线路管理页默认值 / 恢复默认 / 会话注入域；
 * 2. 反向扫源码，拦住"默认主线路 / 默认备用线路 / 内置域名表"的字面量抄本重新长出来。
 *
 * 扫描是**源码文本级**的，不做类型分析也不做数据流分析，因此：
 * - 拦得住有可辨认痕迹的写法（`primary: 'https://…'`、`{ url: '…', description: '…' }`、
 *   `description: '备用线路…'`、`builtinHosts: [...]`、两三个域名字面量排成的数组）；
 * - 拦不住刻意绕开的写法（先把 URL 赋给一个变量再引用、用字符串拼接、把表挪进 JSON/HTML 资源、
 *   或者给三站之外的新站写默认线路）——那属 review 面，不假装这条锁万能。
 *   两条探针的实测结果记在下面 MUTATION NOTES 与本任务报告里。
 * - 白名单精确到**行片段**：白名单文件里新长出的另一处违规同样会红。
 *
 * MUTATION NOTES（12-04 变异验证读数，探针都是临时植入→本文件红→当场还原）：
 * - P1 在 `networkTestSettingsModel.ts` 里再抄一份默认线路（`primary: 'https://javdb571.com'` +
 *   `{ url, enabled, description }` 条目）→ **4 条反向锁同时红**（默认主线路 / 备用线路条目 /
 *   出厂说明文字 / 线路文件站点 URL），报错里带出 `file:line` 与原文。
 * - P2 同样一份抄本植入遗留面板 `NetworkTestSettings.ts` → 同样 **4 条红**（跨文件生效）。
 * - P3 在 `features/siteSupport/domain/siteHosts.ts` 里新写两张域名清单
 *   （`['fanbus.cyou', 'www.fanbus.cyou']` 与 `builtinHosts: ['missav.ws', 'missav.ai']`）→
 *   **2 条红**（`builtinHosts: [` 字面量 / 域名字面量数组）。
 * - P6 `export const RESET_DEFAULT_ROUTES = ...` 复活 → **1 条红**（名字锁）。
 * - P4 **漏网**：`const MUTATION_SEEDS = ['https://javdb572.com']; return { mainUrl: MUTATION_SEEDS[0] };`
 *   —— 16 条全绿。字段名不带 url/primary、URL 先存进变量再引用，本锁抓不到（与上一道
 *   `serverIdentitySingleKey` 那道锁实测出的"变量改名漏网"是同一类盲区），属 review 面。
 * - P5 **漏网**：把默认线路表写进 `features/routeManagement/mutationP5.json` —— 16 条全绿。
 *   本锁只扫 apps/extension/src 下的 .ts/.tsx 源文件，JSON / HTML / partial 资源不在面内。
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  SITE_LINE_TYPES,
  SITE_LINE_TYPE_META,
  hostMatchesDomainFamily,
  originOf,
  registrableDomainOf,
  siteDefaultRouteLines,
  type SiteLineType,
} from '../../apps/extension/src/shared/siteLines';
import { createDefaultRouteSettings } from '../../apps/extension/src/features/routeManagement/defaultRoutes';
import {
  DEFAULT_ROUTES,
  resetDefaultRoutes,
  resetServiceRoutesToDefault,
} from '../../apps/extension/src/apps/dashboard/pages/settings/networkTest/networkTestSettingsModel';
import { SITE_SESSION_SPECS } from '../../apps/extension/src/features/cloudSync/siteSessionVault';
import { isReactFullSettingsPage } from '../../apps/extension/src/apps/dashboard/pages/settings/shared/reactFullPageIds';

const root = process.cwd();
const srcDir = path.resolve(root, 'apps/extension/src');

/** 唯一允许写默认线路与内置域名事实源的地方（相对仓库根，与报错信息一致）。 */
const factFile = 'apps/extension/src/shared/siteLines.ts';

/** 三站已知域：新抄本一定带着这些域，认它们就够 */
const SITE_DOMAIN_PATTERN = /(?:javdb|javbus|missav|seejav|busjav|fanbus)[a-z0-9-]*\.[a-z]+/i;

type SourceFile = { relative: string; source: string; lines: string[] };

/** 白名单条目：文件 + 为什么放行 + 放行到哪一行（行片段，必须命中才算已知残留）。 */
type WhitelistEntry = { file: string; reason: string; lines: string[] };

function collectSources(): SourceFile[] {
  const out: SourceFile[] = [];
  const visit = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const absolute = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(absolute);
        continue;
      }
      if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) continue;
      const source = fs.readFileSync(absolute, 'utf8');
      out.push({
        relative: path.relative(root, absolute).replace(/\\/g, '/'),
        source,
        lines: source.split(/\r?\n/),
      });
    }
  };
  visit(srcDir);
  return out;
}

const SOURCES = collectSources();

/** 注释行不算违规（本文件的理由注释里会出现域名与字段名）。 */
function codeLines(lines: string[]): Array<{ line: string; number: number }> {
  return lines
    .map((line, index) => ({ line, number: index + 1 }))
    .filter(({ line }) => {
      const trimmed = line.trim();
      return !trimmed.startsWith('//') && !trimmed.startsWith('*') && !trimmed.startsWith('/*');
    });
}

/**
 * 只扫「管线路」的文件：磁力、刷新、同步里那些 `https://javdb.com/v/...` 是页面 URL 模板，
 * 不是出厂线路，不归本合同管。认线路文件的两类痕迹：① 出现线路段的字段或类型名；
 * ② 已经在用派生出口（拿到默认线路表却又在别处自己写字面量，正是要拦的形态）。
 */
function isRouteFile(source: string): boolean {
  return /\balternatives\b|RoutesConfig|RouteSettings|SiteRouteBlock|builtinHosts|defaultAlternatives/.test(source)
    || /\b(?:createDefaultRouteSettings|siteDefaultRouteLines|RESET_DEFAULT_ROUTES|DEFAULT_ROUTES)\b/.test(source);
}

function findViolations(
  files: SourceFile[],
  pattern: RegExp,
  whitelist: readonly WhitelistEntry[],
  options: { onlyRouteFiles?: boolean; skipFactFile?: boolean } = {},
): string[] {
  const hits: string[] = [];
  for (const file of files) {
    if (options.skipFactFile !== false && file.relative === factFile) continue;
    if (options.onlyRouteFiles !== false && !isRouteFile(file.source)) continue;
    for (const { line, number } of codeLines(file.lines)) {
      if (!pattern.test(line)) continue;
      const known = whitelist.filter((entry) => entry.file === file.relative);
      // 白名单精确到行片段：同文件里换个写法的新违规仍然红。
      if (known.some((entry) => entry.lines.some((fragment) => line.includes(fragment)))) continue;
      hits.push(
        `${file.relative}:${number} ${line.trim()}`
        + (known[0]?.reason ? `\n    （该文件已在白名单，但理由只覆盖这些行：${known[0].lines.join(' / ')}）` : ''),
      );
    }
  }
  return hits;
}

/**
 * 已知残留 A：不在线路站点表里的站，其域名清单自带一份。
 * stripchat 不在 `SITE_LINE_TYPES`，`SITE_LINE_TYPE_META` 里没有它那一行，派生不出来。
 */
const BUILTIN_TABLE_RESIDUALS: readonly WhitelistEntry[] = [
  {
    file: 'apps/extension/src/shared/protocols/siteSessionCookies.ts',
    reason: 'stripchat 不在线路站点表里（`SITE_LINE_TYPES` 只有三站），这张 cookie 取用策略表只能自带域名；'
      + '要收进唯一事实源，得先把这一站登记进站点表，属另一件事',
    lines: ["builtinHosts: ['stripchat.com']"],
  },
];

/**
 * 已知残留 B：拿域名字面量数组做「这个功能在哪些域生效」的开关。
 * 它们既不是出厂线路也不是站点身份基线，本轮按硬约束**不改判定行为**，所以只放行现有这一行：
 * 改派生会把域族规则（`javdb\\d+.com`）引进判定，等于凭空扩大生效面。
 */
const DOMAIN_ARRAY_RESIDUALS: readonly WhitelistEntry[] = [
  {
    file: 'apps/extension/src/features/listEnhancement/ui/listDisplayControl.ts',
    reason: '列表显示控制的生效域清单（不是站点身份也不是线路）；改成按域族规则判定会扩大生效面，本轮禁改行为',
    lines: ["const ALLOWED_DOMAINS = ['javdb.com', 'javdb570.com', 'javdb575.com']"],
  },
];

/** 已知残留 C：默认主线路字面量抄本——**零条**，出厂值只许来自站点表。 */
const DEFAULT_PRIMARY_RESIDUALS: readonly WhitelistEntry[] = [];

/** 已知残留 D：出厂备用线路的说明文字抄本——**零条**，「备用线路N / 防屏蔽地址N」只许写在站点表里。 */
const FACTORY_LINE_TEXT_RESIDUALS: readonly WhitelistEntry[] = [];

/** 已知残留 E：线路文件里手写的站点 URL 抄本——**零条**。 */
const ROUTE_URL_LITERAL_RESIDUALS: readonly WhitelistEntry[] = [];

/** 已知残留 F：会话注入兜底 origin 的字面量——**零条**，三站都改取 `defaultPrimary`。 */
const FALLBACK_ORIGIN_RESIDUALS: readonly WhitelistEntry[] = [];

/** 出厂默认线路摊成可比对的形状（URL + 说明 + 启用位） */
function linesOf(block: { primary: string; alternatives: Array<{ url: string; description: string; enabled: boolean }> }): string[] {
  return [`${block.primary}|<primary>`, ...block.alternatives.map((r) => `${r.url}|${r.description}|${r.enabled}`)];
}

describe('默认线路的唯一事实源（正向锁：派生链必须接通）', () => {
  it('站点表每一站都登记了出厂线路的两个字段（新增站点漏登记即红）', () => {
    for (const siteType of SITE_LINE_TYPES) {
      const meta = SITE_LINE_TYPE_META[siteType];
      expect(typeof meta.defaultPrimary, `${siteType}.defaultPrimary`).toBe('string');
      expect(meta.defaultPrimary, `${siteType}.defaultPrimary`).toMatch(/^https:\/\//);
      expect(Array.isArray(meta.defaultAlternatives), `${siteType}.defaultAlternatives 必须是数组（没有备用线路也要显式给空表）`).toBe(true);
      for (const line of meta.defaultAlternatives) {
        expect(typeof line.url, `${siteType} 备用线路 url`).toBe('string');
        expect(typeof line.description, `${siteType} 备用线路 description`).toBe('string');
        expect(line.description.trim(), `${siteType} 备用线路说明不许为空`).not.toBe('');
      }
    }
  });

  it('出厂默认线路的域名合法性：主线路必须是已登记内置域，备用线路不得越站也不得是仿冒域', () => {
    // 为什么备用线路不按 `builtinHosts` 判：JavBus 的三条镜像是「换牌子不换品牌」
    // （seejav/busjav/fanbus），把它们塞进 `builtinHosts` 会同时改变 `resolveSiteLine` 的内置基线
    // 与内容脚本注册面——本轮硬约束是不改任何判定/请求行为，所以这条通道仍由
    // 「线路实体承担身份」既有机制负责（见 features/siteSupport/domain/siteHosts.ts 通道 3）。
    // 跨站污染由 `features/cloudSync/siteHostFamilyDisjoint.test.ts` 全表两两查，本文件不重抄那套。
    const otherSitesBuiltin = (siteType: SiteLineType): string[] => SITE_LINE_TYPES
      .filter((s) => s !== siteType)
      .flatMap((s) => [...SITE_LINE_TYPE_META[s].builtinHosts, ...SITE_LINE_TYPE_META[s].defaultAlternatives.map((l) => originOf(l.url) ?? '')]);
    for (const siteType of SITE_LINE_TYPES) {
      const meta = SITE_LINE_TYPE_META[siteType];
      const primaryHost = (originOf(meta.defaultPrimary) ?? '').replace(/^https?:\/\//, '');
      expect(
        hostMatchesDomainFamily(primaryHost, meta.builtinHosts, meta.hostFamilyRules ?? []),
        `${siteType} 的默认主线路 ${primaryHost} 既不在 builtinHosts 也不命中域族规则`,
      ).toBe(true);
      const hosts = [primaryHost, ...meta.defaultAlternatives.map((l) => (originOf(l.url) ?? '').replace(/^https?:\/\//, ''))];
      expect(new Set(hosts).size, `${siteType} 默认线路里有重复域名`).toBe(hosts.length);
      for (const host of hosts) {
        expect(registrableDomainOf(host), `${siteType} 默认线路域名非法：${host}`).not.toBe('');
        expect(otherSitesBuiltin(siteType), `${siteType} 的默认线路域名 ${host} 同时是别站的登记域`)
          .not.toContain(host);
      }
    }
  });

  it('线路管理页默认值与后台出厂值来自同一处（改前分叉：JavBus 0 条 vs 3 条）', () => {
    const factory = createDefaultRouteSettings(0);
    for (const siteType of SITE_LINE_TYPES) {
      expect(linesOf(DEFAULT_ROUTES[siteType]), siteType).toEqual(linesOf(factory[siteType]));
    }
    // 改前的实测分叉读数：页面兜底 JavBus 0 条、出厂 3 条；现在两边都跟着站点表
    expect(DEFAULT_ROUTES.javbus.alternatives.map((r) => r.url)).toEqual([
      'https://www.seejav.cyou', 'https://www.busjav.cyou', 'https://www.fanbus.cyou',
    ]);
  });

  it('恢复默认与出厂默认同值（改前分叉：恢复默认只有两条 JavDB、首条说明叫「备用线路」）', () => {
    const factory = createDefaultRouteSettings(0);
    const reset = resetDefaultRoutes();
    for (const siteType of SITE_LINE_TYPES) {
      expect(linesOf(reset[siteType]), siteType).toEqual(linesOf(factory[siteType]));
      const perSite = resetServiceRoutesToDefault(DEFAULT_ROUTES, siteType);
      expect(linesOf(perSite[siteType]), siteType).toEqual(linesOf(factory[siteType]));
    }
    expect(reset.javdb.alternatives.map((r) => r.description)).not.toContain('备用线路');
  });

  it('会话注入域与兜底 origin 也从站点表派生，不是另写的一份', () => {
    // 12-04 派生前后逐位一致（原来手抄的 8 项）：注入面一个域没多、没少
    expect([...SITE_SESSION_SPECS.javbus.builtinHosts]).toEqual([
      'javbus.com', 'www.javbus.com', 'seejav.cyou', 'www.seejav.cyou',
      'busjav.cyou', 'www.busjav.cyou', 'fanbus.cyou', 'www.fanbus.cyou',
    ]);
    expect(SITE_LINE_TYPE_META.javbus.builtinHosts.every((h) => SITE_SESSION_SPECS.javbus.builtinHosts.includes(h))).toBe(true);
    for (const siteType of SITE_LINE_TYPES) {
      const spec = SITE_SESSION_SPECS[siteType as keyof typeof SITE_SESSION_SPECS];
      expect(spec.defaultOrigin, `${siteType}.defaultOrigin`).toBe(SITE_LINE_TYPE_META[siteType].defaultPrimary);
      expect([...spec.builtinHosts]).toEqual(expect.arrayContaining([...SITE_LINE_TYPE_META[siteType].builtinHosts]));
    }
  });
});

describe('默认线路防再抄（反向锁：源码里不许再长出第二份）', () => {
  it('不许再写第二份默认主线路（`primary: \'https://…\'` 全仓零处）', () => {
    const hits = findViolations(SOURCES, /\bprimary:\s*['"]https?:\/\//, DEFAULT_PRIMARY_RESIDUALS);
    expect(hits, `默认主线路字面量必须来自站点表；命中：\n${hits.join('\n')}`).toEqual([]);
  });

  it('不许再写第二份默认备用线路表（同一行里 url 与 description 配成一条线路）', () => {
    // 顺序无关：`{ url: '…', enabled: true, description: '…' }` 这种带中间键的写法也要抓到
    const hits = findViolations(
      SOURCES,
      /^(?=.*\burl\s*:\s*['"]https?:\/\/)(?=.*\bdescription\s*:)/,
      ROUTE_URL_LITERAL_RESIDUALS,
    );
    expect(hits, `出厂备用线路条目只许写在站点表里；命中：\n${hits.join('\n')}`).toEqual([]);
  });

  it('不许再抄一遍出厂线路的说明文字（「备用线路N / 防屏蔽地址N」）', () => {
    const hits = findViolations(
      SOURCES,
      /\b(?:description|label|text|title)\s*:\s*['"](备用线路|防屏蔽地址)/,
      FACTORY_LINE_TEXT_RESIDUALS,
    );
    expect(hits, `线路说明文字属于出厂事实，只在站点表里写一次；命中：\n${hits.join('\n')}`).toEqual([]);
  });

  it('线路文件里不许手写站点 URL 字面量（按 origin 形状判，页面路径模板不算）', () => {
    // 只认「线路条目」那种 origin 形状（`primary: 'https://javdb.com'`、`url: 'https://javdb570.com'`）：
    // 带路径的是页面 URL 模板（预告片搜索、演员列表、番号详情），不归本合同管，
    // 否则会把 `features/onlineAvailability` 那种一站一条的模板也算成第二份线路表。
    const hits = findViolations(
      SOURCES,
      /\b(?:url|primary|origin)\s*:\s*['"]https?:\/\/[a-z0-9.-]*(?:javdb|javbus|missav|seejav|busjav|fanbus)[a-z0-9.-]*\/?['"]/i,
      ROUTE_URL_LITERAL_RESIDUALS,
      { onlyRouteFiles: true, skipFactFile: true },
    );
    expect(hits, `线路相关文件只能用派生出口取默认值；命中：\n${hits.join('\n')}`).toEqual([]);
  });

  it('内置域名清单不许另起一张（`builtinHosts: [` 后跟字面量数组）', () => {
    const hits = findViolations(SOURCES, /\bbuiltinHosts:\s*\[/, BUILTIN_TABLE_RESIDUALS);
    expect(hits, `内置域名只在站点表登记；命中：\n${hits.join('\n')}`).toEqual([]);
  });

  it('两三个站域字面量排成的域名表即红（域族清单的第二份形态）', () => {
    const hits = findViolations(
      SOURCES,
      /\[\s*['"][a-z0-9.-]*\.(?:com|ws|cyou|ai|cm|vip|run|chat|cloud)['"]\s*,\s*['"][a-z0-9.-]*\.(?:com|ws|cyou|ai|cm|vip|run|chat|cloud)['"]/i,
      DOMAIN_ARRAY_RESIDUALS,
      { onlyRouteFiles: false },
    );
    expect(hits, `域名清单只在站点表里写一次；命中：\n${hits.join('\n')}`).toEqual([]);
  });

  it('已删掉的那套抄本名字不许复活（RESET_DEFAULT_ROUTES）', () => {
    const hits: string[] = [];
    for (const file of SOURCES) {
      for (const { line, number } of codeLines(file.lines)) {
        if (/\bRESET_DEFAULT_ROUTES\b/.test(line)) hits.push(`${file.relative}:${number} ${line.trim()}`);
      }
    }
    expect(hits, `恢复默认与出厂默认已经同源，第二个名字就是下一次分叉的入口；命中：\n${hits.join('\n')}`).toEqual([]);
  });

  it('会话注入的兜底 origin 不许再写字面量（只许取 defaultPrimary）', () => {
    const hits = findViolations(SOURCES, /\bdefaultOrigin:\s*['"]https?:\/\//, FALLBACK_ORIGIN_RESIDUALS);
    expect(hits, `无线路配置时的兜底 origin 取站点表默认主线路；命中：\n${hits.join('\n')}`).toEqual([]);
  });

  it('遗留线路面板（第三套抄本所在的文件）确实不可达，且不可达的前提变了就红', () => {
    // 结论：`dashboard/tabs/settings/networkTest/NetworkTestSettings.ts` 里的默认值属于遗留抄本，
    // 依据三条，逐条可执行：
    // 1) 该子页在「完整 React 内容页」名单里 → 遗留面板不再被 init；
    expect(isReactFullSettingsPage('network-test-settings')).toBe(true);
    // 2) 两处 init 入口都在 `isReactFullSettingsPage` 命中时早退，早退位置早于遗留 moduleMap；
    const entryPath = path.resolve(srcDir, 'dashboard/tabs/settings/index.ts');
    const entryLines = fs.readFileSync(entryPath, 'utf8').split(/\r?\n/);
    const guardLine = entryLines.findIndex((l) => /if \(isReactFullSettingsPage\(subSection\)\) \{/.test(l));
    const mapLine = entryLines.findIndex((l) => /'network-test-settings': async \(\) => \{/.test(l));
    expect(guardLine, '入口里必须有 React 全页早退判定，删掉它遗留面板就会重新可达').toBeGreaterThan(-1);
    expect(mapLine, '入口里仍留着遗留面板分支').toBeGreaterThan(-1);
    expect(guardLine, 'React 全页判定必须早于遗留分支，否则遗留面板会被重新 init').toBeLessThan(mapLine);
    // 这条是把"前提"钉住：哪天把 network-test-settings 从 React 名单里摘掉（遗留页复活），
    // 上面第一句就红，逼着重新核对该页的默认值来源，而不是让它悄悄带着第三份抄本上线。
    expect(entryLines.filter((l) => /if \(isReactFullSettingsPage\(subSection\)\) \{/.test(l)).length)
      .toBeGreaterThanOrEqual(2);
    // 3) 唯一会注册遗留面板的 `initAllSettingsPanels` 只被 `settings/test.ts` 调用，
    //    而那份文件不在任何构建入口的模块图里（既没被 import，也没被 re-export，也没写进 html）。
    const registerCaller = 'apps/extension/src/dashboard/tabs/settings/index.ts';
    const devHarness = 'apps/extension/src/dashboard/tabs/settings/test.ts';
    const callers = SOURCES.filter((f) => /\binitAllSettingsPanels\b/.test(f.source)).map((f) => f.relative).sort();
    expect(callers, '调用 initAllSettingsPanels 的只许是入口自身与那份没人引用的 test.ts').toEqual([registerCaller, devHarness].sort());
    const importers = SOURCES
      .filter((f) => f.relative !== devHarness)
      .filter((f) => /from '[^']*settings\/test'|from '\.\/test'/.test(f.source))
      .map((f) => f.relative);
    expect(importers, 'dev 入口被引用了 ⇒ 遗留面板会重新可达，本锁的"遗留"结论作废').toEqual([]);
    const htmlDir = path.resolve(srcDir, 'dashboard');
    const htmlWithHarness: string[] = [];
    const visitHtml = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const absolute = path.join(dir, entry.name);
        if (entry.isDirectory()) { visitHtml(absolute); continue; }
        if (!/\.html$/.test(entry.name)) continue;
        if (/settings\/test/.test(fs.readFileSync(absolute, 'utf8'))) htmlWithHarness.push(path.relative(root, absolute));
      }
    };
    visitHtml(htmlDir);
    expect(htmlWithHarness, 'html 入口直接引了 dev harness ⇒ 遗留面板会重新可达').toEqual([]);
  });

  it('扫描本身覆盖到了线路文件（防止"因为没扫到所以绿"）', () => {
    const routeFiles = SOURCES.filter((f) => isRouteFile(f.source)).map((f) => f.relative);
    for (const must of [
      factFile,
      'apps/extension/src/features/routeManagement/defaultRoutes.ts',
      'apps/extension/src/apps/dashboard/pages/settings/networkTest/networkTestSettingsModel.ts',
      'apps/extension/src/dashboard/tabs/settings/networkTest/NetworkTestSettings.ts',
      'apps/extension/src/features/siteSupport/domain/siteHosts.ts',
      'apps/extension/src/apps/shared/siteRegistry.ts',
    ]) {
      expect(routeFiles, `扫描面漏了 ${must}`).toContain(must);
    }
    // 事实源里确实有线路字面量（0 命中若是"表被清空"造成的，同样是假绿）
    const fact = SOURCES.find((f) => f.relative === factFile);
    expect(fact?.source, '事实源必须还写着默认线路').toMatch(/defaultAlternatives/);
    expect((fact?.lines ?? []).filter((l) => /\burl:\s*['"]https?:\/\//.test(l)).length)
      .toBe(SITE_LINE_TYPES.reduce((n, s) => n + SITE_LINE_TYPE_META[s].defaultAlternatives.length, 0));
  });

  it('站点表与派生出口的域名口径一致（可注册域归一后不含仿冒 farm）', () => {
    const forbidden = ['missav.com', 'missav.asia', 'missav.com.tw', 'missav123.com', 'missav.life', 'missav.shop', 'missav.live'];
    for (const siteType of SITE_LINE_TYPES) {
      const urls = [
        SITE_LINE_TYPE_META[siteType].defaultPrimary,
        ...SITE_LINE_TYPE_META[siteType].defaultAlternatives.map((l) => l.url),
      ];
      for (const raw of urls) {
        const host = (originOf(raw) ?? '').replace(/^https?:\/\//, '');
        expect(forbidden, `${siteType} 默认线路含已定罪仿冒域 ${host}`).not.toContain(host);
        expect(registrableDomainOf(host), `${siteType} 默认线路域名非法：${host}`).not.toBe('');
      }
    }
    const derived = siteDefaultRouteLines();
    expect(Object.keys(derived).sort()).toEqual([...SITE_LINE_TYPES].sort());
    for (const siteType of SITE_LINE_TYPES) {
      expect(derived[siteType].alternatives).toBe(SITE_LINE_TYPE_META[siteType].defaultAlternatives);
    }
  });
});
