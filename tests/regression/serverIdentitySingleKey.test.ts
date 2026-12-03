/**
 * @file serverIdentitySingleKey.test.ts
 * @description 服务器地址口径锁：判定键与副本身份只有一个定义点，新分叉一写出来就红
 * @module tests/regression
 *
 * 立约出处：`.trellis/spec/frontend/records-derived-states.md` §3.1 与 §5。
 * 病根不是算法而是**抄了多份**：读侧用大小写敏感那把、写侧用另一把时，用户在设置里
 * 改一次地址大小写，「已入库 / 真实已看」两枚牌子整台消失且不报错（12-03 用户报的那条链）。
 *
 * 本文件做两件事：
 * 1. 正向锁住 `serverIdentity` 三把尺子各自的语义（判定忽略大小写、展示保留用户写法）；
 * 2. 反向扫源码拦住「再长出第五份地址处理」。
 *
 * 扫描是**源码文本级**的，不做类型分析，因此：
 * - 拦得住有可辨认痕迹的写法（手工去尾斜杠、地址 `toLowerCase()`、手拼带原始地址的键、
 *   拿展示那把做比较、调用已废弃的旧名字）；
 * - 拦不住刻意绕开的写法（换了变量名、把地址先赋给一个叫 `base` 的变量再加工、
 *   或把比较挪进另一个表达式）——那属 review 面，不假装这条锁万能。
 * - 白名单精确到**行片段**：白名单文件里新长出的另一处违规同样会红。
 *
 * 每条规则都做过变异验证（临时引入违规 → 本文件红 → 还原），读数记在任务报告里。
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  displayServerUrl,
  entryCopyId,
  serverKeyOf,
  serverUrlKey,
} from '../../apps/extension/src/features/embyLibrary/domain/serverIdentity';
import { buildLibraryIndex } from '../../apps/extension/src/features/embyLibrary/domain/libraryIndex';
import type { EmbyMediaServer, EmbyMediaItem } from '../../apps/extension/src/features/embyLibrary/types';

const root = process.cwd();
const srcDir = path.resolve(root, 'apps/extension/src');
/** 唯一允许定义地址处理的地方（相对仓库根，与报错信息一致）。 */
const identityFile = 'apps/extension/src/features/embyLibrary/domain/serverIdentity.ts';
const compatFile = 'apps/extension/src/features/embyLibrary/domain/libraryIndex.ts';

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

/**
 * 只扫「碰媒体服务器地址」的文件：WebDAV / 115 / AI 的 baseUrl 不归本合同管。
 * 认地址文件的两类痕迹：① 出现地址字段或类型名；② 已经在用 `serverIdentity` 的任一出口
 * （已经拿到口径却又在别处自己加工字符串，正是要拦的形态）。
 */
function isMediaServerFile(source: string): boolean {
  return /\bserverUrl\b|\bmediaServers\b|EmbyMediaServer|embyServer|server\?\.url\b/.test(source)
    || /\b(?:displayServerUrl|serverUrlKey|serverKeyOf|entryCopyId)\b/.test(source);
}

function codeLines(lines: string[]): Array<{ line: string; number: number }> {
  return lines
    .map((line, index) => ({ line, number: index + 1 }))
    .filter(({ line }) => {
      const trimmed = line.trim();
      return !trimmed.startsWith('//') && !trimmed.startsWith('*') && !trimmed.startsWith('/*');
    });
}

function findViolations(
  files: SourceFile[],
  pattern: RegExp,
  whitelist: readonly WhitelistEntry[],
  options: { onlyMediaServerFiles?: boolean } = {},
): string[] {
  const hits: string[] = [];
  for (const file of files) {
    if (file.relative === identityFile) continue;
    if (options.onlyMediaServerFiles !== false && !isMediaServerFile(file.source)) continue;
    for (const { line, number } of codeLines(file.lines)) {
      if (!pattern.test(line)) continue;
      const known = whitelist.filter((entry) => entry.file === file.relative);
      // 白名单精确到行片段：同文件里换个写法的新违规仍然红。
      if (known.some((entry) => entry.lines.some((fragment) => line.includes(fragment)))) continue;
      const knownReason = known[0]?.reason;
      hits.push(
        `${file.relative}:${number} ${line.trim()}`
        + (knownReason ? `\n    （该文件已在白名单，但理由只覆盖这些行：${known[0]?.lines.join(' / ')}）` : ''),
      );
    }
  }
  return hits;
}

/**
 * 已知残留 A：仍在本地处理地址字符串（去尾斜杠）的地方。
 * 共同点：它们的产出**不是身份键**——要么是用户自己填、要原样存/原样回连的地址，
 * 要么是按真实路径做前缀匹配的 URL，转小写反而会错。
 */
const TRAILING_SLASH_RESIDUALS: readonly WhitelistEntry[] = [
  {
    file: 'apps/extension/src/dashboard/mediaStateDiagEntry.ts',
    reason: '只读取证入口：pathname 判「有没有子路径」，产出布尔值而不是键',
    lines: ['hasPath: url.pathname.replace(/\\/+/gu, \'\') !== \'\''],
  },
  {
    file: 'apps/extension/src/dashboard/tabs/settings/emby/EmbySettings.ts',
    reason: '旧设置面板表单写入：存的是用户自己填的地址原文（只去尾斜杠），且设置页归另一条任务线',
    lines: [
      '.emby-create-server-url',
      '.emby-server-url',
    ],
  },
  {
    file: 'apps/extension/src/apps/dashboard/pages/settings/emby/embySettingsModel.ts',
    reason: '设置页写入侧：存用户原文地址，本轮禁改区',
    lines: [
      'url: String(server.url || \'\').trim().replace(/\\/+$/, \'\')',
      'const url = server.url.trim().replace(/\\/+$/, \'\')',
      '? String(patch.url).trim().replace(/\\/+$/, \'\')',
    ],
  },
  {
    file: 'apps/extension/src/apps/dashboard/pages/settings/emby/embySettingsActions.ts',
    reason: '设置页动作侧：拼回连地址与表单校验，属「保留原样」，本轮禁改区',
    lines: ['const serverUrl = String(params.serverUrl || \'\').trim().replace(/\\/+$/, \'\')'],
  },
  {
    file: 'apps/extension/src/apps/dashboard/pages/settings/emby/MediaServerDialogs.tsx',
    reason: '设置页新增/编辑弹窗：写进设置的是用户填的地址原文，本轮禁改区',
    lines: ['url: current.current.url.trim().replace(/\\/+$/, \'\')'],
  },
  {
    file: 'apps/extension/src/features/embyLibrary/domain/localIndexImages.ts',
    reason: '云端索引回来后的本地封面鉴权：要拿 path 前缀精确匹配真实图片 URL，大小写必须原样',
    lines: [
      'return url.toString().replace(/\\/+$/, \'\')',
      'const imagePrefix = `${new URL(base).pathname.replace(/\\/+$/, \'\')}/Items/`',
      // 这条是图片路由的形状校验（结尾带 `(\/\d+)?$`），不是「给地址去尾斜杠」，
      // 被宽版痕迹扫到属误报，按行片段放行。
      '!/^[A-Za-z0-9._~-]+',
    ],
  },
  {
    file: 'apps/extension/src/features/embyEnhancement/domain/matchUrls.ts',
    reason: '产出 Chrome content-script match pattern：pattern 的 path 段本就大小写敏感，转小写会失配',
    lines: ['const path = url.pathname.replace(/\\/+$/, \'\')'],
  },
];

/**
 * 已知残留 B：名字像「规范化服务器地址」的本地函数。
 * 逐条确认过它们算的是**别的**东西，不是第二把钥匙。
 */
const NORMALIZER_DEFINITION_RESIDUALS: readonly WhitelistEntry[] = [
  {
    file: 'apps/extension/src/features/embyLibrary/domain/mediaCatalog.ts',
    reason: '`safeServerUrl` 不是地址规范化，是哈希前剥离用户名/密码/query：它喂 SHA-256 生成 `media:<hash>` 持久 id，'
      + '改成大小写不敏感会让存量 catalog 键整体变号（等于重写数据），按 §5 只堵新入',
    lines: ['function safeServerUrl(raw: string): string {'],
  },
  {
    file: 'apps/extension/src/features/embyEnhancement/domain/matchUrls.ts',
    reason: '`normalizeEmbyServerMatchUrl` 产出的是带 `/*` 的 match pattern，不是身份键',
    lines: ['export function normalizeEmbyServerMatchUrl(rawUrl: unknown): string | null {'],
  },
  {
    file: 'apps/extension/src/dashboard/mediaStateDiagEntry.ts',
    reason: '`safeServerKey` 是取证面板上给人看的对照标签（host:port），不参与判定',
    lines: ['function safeServerKey(serverType: string, serverUrl: string): string {'],
  },
];

/**
 * 已知残留 C：把地址直接 `toLowerCase()` 当键用的写法——**零条**，只许发生在唯一入口。
 * 保留空数组是为了让「新增一条就必须先写理由」这件事在 diff 里可见。
 */
const ADDRESS_LOWER_RESIDUALS: readonly WhitelistEntry[] = [];

/**
 * 已知残留 D：判定路径上仍手拼带原始地址的键。
 */
const BARE_KEY_CONCAT_RESIDUALS: readonly WhitelistEntry[] = [
  {
    file: 'apps/extension/src/dashboard/mediaStateDiagEntry.ts',
    reason: '取证入口拼的是展示用对照标签（host:port /「地址读不出」）；判定侧的计数已改走 `serverKeyOf`',
    lines: [
      'return `${serverType}:${urlAuthority(serverUrl).hostPort || \'地址读不出\'}`',
      'const host = `${entry.serverType}:${urlAuthority(entry.serverUrl).hostPort}`',
    ],
  },
  {
    file: 'apps/extension/src/features/embyLibrary/domain/indexReconcile.ts',
    reason: '只为「历史配置没有 id」兜底生成设置项 id；它与索引键不在同一命名空间，改它会换掉设置里的服务器 id',
    lines: ['id: String(server.id || `${type}:${displayServerUrl(server.url)}`)'],
  },
];

/**
 * 已知残留 E：比较「是不是同一台服务器」时仍用大小写敏感那把。
 * 这两处是本轮有意**不改判定**的点：改成判定键就等于让本来认不出的地址重新认出服务器，
 * 凭空多出一次真实网络动作（标记已看 / 取播放地址 / 回连删文件），
 * 已按 §7 登记待用户拍板，与 `handlers.ts` 里那一族同批处理。
 */
const DISPLAY_COMPARE_RESIDUALS: readonly WhitelistEntry[] = [
  {
    file: 'apps/extension/src/features/embyLibrary/background/handlers.ts',
    reason: '按地址找服务器配置 / 按地址找索引条目：命中即发网络请求，本轮刻意不改判定',
    lines: [
      'const sameUrl = displayServerUrl(String(candidate?.url || \'\')) === displayServerUrl(server.url)',
      'displayServerUrl(s.url) === serverUrl',
      '&& displayServerUrl(entry.serverUrl) === serverUrl',
    ],
  },
  {
    file: 'apps/extension/src/features/mediaCleanup/mediaCleanupDelete.ts',
    reason: '按地址找要回连删除的那台：命中即向服务器发 DELETE，本轮刻意不改判定',
    lines: ['&& displayServerUrl(candidate.url) === serverUrl'],
  },
];

/** 旧名字的调用点：兼容出口 `libraryIndex.ts` 只做转发、不含调用，所以此处**零条放行**。 */
const LEGACY_ALIAS_RESIDUALS: readonly WhitelistEntry[] = [];

// 既拦 `.replace(/\/+$/, '')`，也拦把正则先存成常量再用的绕法（`const TAIL = /\/+$/`）。
// 三种痕迹都拦：`replace(/\/` 起手、把去尾斜杠正则存成常量、以及写成字符类 `[\/]+$` 的变体。
const TRAILING_SLASH_PATTERN = /replace\(\s*\/\\\/|\\\/(?:[^\n]{0,8})\$\//;
const NORMALIZER_DEFINITION_PATTERN
  = /\b(?:function|const)\s+(?:normalize|canonical|safe|strip|clean)[A-Za-z0-9]*(?:Server|Media)[A-Za-z0-9]*(?:Url|URL|Key)\s*[(:]/;
const BARE_KEY_CONCAT_PATTERN
  = /\$\{[^}`]*\}\s*:\s*\$\{[^}`]*(?:serverUrl|\.url\b)|\$\{[^}`]*(?:serverUrl|\.url\b)[^}`]*\}\s*:/;
const ADDRESS_LOWER_PATTERN
  = /(?:serverUrl|ServerUrl|\.url\b)[^;\n]*\.toLowerCase\(|\.toLowerCase\([^)\n]*\)[^;\n]*(?:serverUrl|\.url\b)/;
const DISPLAY_COMPARE_PATTERN = /displayServerUrl\([^)]*\)\s*===|===\s*[^\n]*displayServerUrl\(/;
const LEGACY_ALIAS_PATTERN = /\b(?:normalizeServerUrl|normalizeServerKey|buildEntryCopyId)\s*\(/;

describe('服务器地址口径：判定键只有一个定义点（源码级负断言）', () => {
  const files = collectSources();

  it('唯一入口之外不得再写去尾斜杠的地址处理', () => {
    expect(findViolations(files, TRAILING_SLASH_PATTERN, TRAILING_SLASH_RESIDUALS, { onlyMediaServerFiles: true }))
      .toEqual([]);
  });

  it('唯一入口之外不得再定义「规范化服务器地址」的本地函数', () => {
    expect(findViolations(files, NORMALIZER_DEFINITION_PATTERN, NORMALIZER_DEFINITION_RESIDUALS))
      .toEqual([]);
  });

  it('除唯一入口外，不许再把服务器地址直接 toLowerCase() 当键', () => {
    expect(findViolations(files, ADDRESS_LOWER_PATTERN, ADDRESS_LOWER_RESIDUALS))
      .toEqual([]);
  });

  it('判定路径上不得再手拼带原始地址的身份键', () => {
    expect(findViolations(files, BARE_KEY_CONCAT_PATTERN, BARE_KEY_CONCAT_RESIDUALS, { onlyMediaServerFiles: true }))
      .toEqual([]);
  });

  it('比较服务器是不是同一台时，不许用展示/回连那把（大小写敏感）', () => {
    expect(findViolations(files, DISPLAY_COMPARE_PATTERN, DISPLAY_COMPARE_RESIDUALS))
      .toEqual([]);
  });

  it('旧名字（normalizeServerUrl / normalizeServerKey / buildEntryCopyId）不得再被调用', () => {
    expect(findViolations(files, LEGACY_ALIAS_PATTERN, LEGACY_ALIAS_RESIDUALS))
      .toEqual([]);
  });

  it('兼容出口 libraryIndex 只做名字转发，不含第二份实现', () => {
    const compat = files.find((file) => file.relative === compatFile);
    expect(compat).toBeDefined();
    const source = compat?.source ?? '';
    expect(source).toMatch(/export \{[\s\S]*?from '\.\/serverIdentity';/);
    expect(source).not.toMatch(TRAILING_SLASH_PATTERN);
    expect(source).not.toMatch(NORMALIZER_DEFINITION_PATTERN);
    expect(source).not.toMatch(/new URL\(/);
    expect(source).not.toMatch(ADDRESS_LOWER_PATTERN);
  });

});

describe('serverIdentity：三把尺子各自语义（正向锁）', () => {
  const plain = 'http://emby.home:8096';

  it('displayServerUrl：只去空白与尾斜杠，大小写原样保留（展示 / 回连用）', () => {
    expect(displayServerUrl('  http://Emby.Home:8096///  ')).toBe('http://Emby.Home:8096');
    expect(displayServerUrl(undefined)).toBe('');
    expect(displayServerUrl(null)).toBe('');
  });

  it('serverKeyOf：协议 / host / path 大小写与尾斜杠都不换服务器', () => {
    expect(serverKeyOf('emby', 'HTTP://Emby.Home:8096/')).toBe(serverKeyOf('emby', plain));
    expect(serverKeyOf('emby', 'http://emby.home:8096///')).toBe(serverKeyOf('emby', plain));
    // 类型不同就是两台（§3.1 第 2 条）：换服务器类型必须换键。
    expect(serverKeyOf('jellyfin', plain)).not.toBe(serverKeyOf('emby', plain));
  });

  it('entryCopyId：同一副本换个地址写法仍是同一个键；换条目才是另一个键', () => {
    const base = { serverType: 'emby', serverUrl: plain, itemId: 'item-1' };
    expect(entryCopyId(base)).toBe(`emby:${plain}:item-1`);
    expect(entryCopyId({ ...base, serverUrl: 'http://Emby.Home:8096/' })).toBe(entryCopyId(base));
    expect(entryCopyId({ ...base, itemId: ' item-2 ' })).toBe(`emby:${plain}:item-2`);
    expect(entryCopyId({ ...base, itemId: 'item-2' })).not.toBe(entryCopyId(base));
  });

  it('写侧仍存用户写法，判定侧才转小写（两者不许互相污染）', () => {
    const server = {
      id: 'srv-1',
      type: 'emby',
      name: '主服务器',
      url: 'http://Emby.Home:8096/',
      apiKey: 'key',
      enabled: true,
    } satisfies EmbyMediaServer;
    const items = [
      { Id: 'item-1', Name: 'SSIS-001', Type: 'Movie', RunTimeTicks: 6_000_000_000 },
    ] satisfies EmbyMediaItem[];
    const entry = buildLibraryIndex(server, items).entries['SSIS-001']?.[0];

    expect(entry).toBeDefined();
    // 落库地址保留大小写：它是清理面板展示与回连删文件用的地址，不许被改写。
    expect(entry?.serverUrl).toBe('http://Emby.Home:8096');
    // 副本身份与服务器键走小写那把：换个大小写写法不再换键。
    expect(entry ? entryCopyId(entry) : '').toBe(`emby:${plain}:item-1`);
    expect(entry ? serverKeyOf(entry.serverType, entry.serverUrl) : '').toBe(`emby:${plain}`);
    expect(serverUrlKey(entry?.serverUrl)).toBe(plain);
  });
});
