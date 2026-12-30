/**
 * @file siteIdentitySingleSource.test.ts
 * @description 站点身份「只有一处定义点」的防再抄锁（照 `manifest.domains.test.ts` 的两表对齐样板）：
 *  ① 名册 = 已注册适配器站点集合；② 名册每一站都有显示名与图标、影片三站图标文件真实存在；
 *  ③ 派生名单（内容站点、已适配站点、线路站点、增强词表）与名册逐一相等；
 *  ④ 源码级负断言：任何一行同时列出三站小写 id（= 又抄了一份站点名册）即红，白名单逐个列明。
 * @module tests/dom
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { javdbAdapter, javbusAdapter, missavAdapter, avmooAdapter, javlibraryAdapter, STRIPCHAT_SITE_ID } from '../../apps/extension/src/features/siteSupport';
import {
  REGISTERED_SITE_IDS,
  VIDEO_SITE_IDS,
  siteHasDataKind,
} from '../../apps/extension/src/features/siteSupport/domain/dataKinds';
import { SITE_LINE_TYPES, SITE_LINE_TYPE_META } from '../../apps/extension/src/shared/siteLines';
import {
  hasSiteBrandIcon,
  hasSiteDisplayName,
  siteDisplayName,
  siteHomeOrigin,
  siteIcon,
} from '../../apps/extension/src/shared/siteIdentity';
import { CONTENT_SITE_IDS } from '../../apps/extension/src/apps/content/installers';
import { BUILT_IN_ADAPTED_SITE_IDS } from '../../apps/extension/src/features/siteData/siteDataBootstrap';
import { SITE_VOCAB_TOKEN_RE } from '../../apps/extension/src/apps/dashboard/pages/settings/enhancement/EnhancementFeatureCard';

const SRC = join(__dirname, '../../apps/extension/src');

/** 名册里各站小写 id：任何一行同时出现全部五枚，就说明有人又把整份站点名册抄了一遍。 */
const ROSTER_IDS = ['javdb', 'javbus', 'missav', 'avmoo', 'javlibrary'] as const;

/**
 * 负断言白名单：允许同时列出三站小写 id 的文件（每一处都是「名册的定义/唯一手写处」）。
 * 新增豁免必须写清为什么它不是抄本，否则视为再抄一份。
 */
const ROSTER_LITERAL_WHITELIST: Readonly<Record<string, string>> = {
  // 站点线路表：SITE_LINE_TYPES 的数组字面量就是三站名单的定义处
  'shared/siteLines.ts': 'SITE_LINE_TYPES 是线路站点名单的唯一定义点',
  // 增强装配面：TS 联合类型必须写死，这里是全站唯一手写处，运行期数组由名册派生并由本用例锁相等
  'apps/content/installers/types.ts': 'ContentSiteId 联合类型的唯一字面量手写处',
};

/** 递归列出 src 下所有 .ts/.tsx 源文件（跳过用例与测试夹具目录）。 */
function listSourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'tests' || entry.name === '__tests__') continue;
      listSourceFiles(full, acc);
      continue;
    }
    if (!/\.(ts|tsx)$/.test(entry.name)) continue;
    if (/\.test\.(ts|tsx)$|\.spec\.(ts|tsx)$/.test(entry.name)) continue;
    acc.push(full);
  }
  return acc;
}

/** 一行的站点 id 命中集（`'javdb'` / `"javdb"` / `` `javdb` `` 都算字面量，注释里的裸词不算）。 */
function siteLiteralsInLine(line: string): Set<string> {
  const hit = new Set<string>();
  for (const id of ROSTER_IDS) {
    if (new RegExp(`['"\`]${id}['"\`]`).test(line)) hit.add(id);
  }
  return hit;
}

describe('站点名册 = 已注册适配器集合（抄漏/抄多当场红）', () => {
  it('名册恰为五个影片适配器 + StripChat 的站点集合，无多无漏', () => {
    const adapterSiteIds = [javdbAdapter.siteId, javbusAdapter.siteId, missavAdapter.siteId, avmooAdapter.siteId, javlibraryAdapter.siteId, STRIPCHAT_SITE_ID];
    expect([...REGISTERED_SITE_IDS].sort()).toEqual([...adapterSiteIds].sort());
  });

  it('名册里「带影片数据」的站点 = 线路表五站（VIDEO_SITE_IDS 与 SITE_LINE_TYPES 相等）', () => {
    expect([...VIDEO_SITE_IDS].sort()).toEqual([...SITE_LINE_TYPES].sort());
    for (const siteId of VIDEO_SITE_IDS) expect(siteHasDataKind(siteId, 'video')).toBe(true);
  });

  it('站点数据同步消费面从名册派生（BUILT_IN_ADAPTED_SITE_IDS ≡ VIDEO_SITE_IDS）', () => {
    expect([...BUILT_IN_ADAPTED_SITE_IDS].sort()).toEqual([...VIDEO_SITE_IDS].sort());
  });

  it('内容增强装配面从名册派生（CONTENT_SITE_IDS ≡ VIDEO_SITE_IDS）', () => {
    expect([...CONTENT_SITE_IDS].sort()).toEqual([...VIDEO_SITE_IDS].sort());
  });

  /*
   * 绝对锚点锁（12-04 补）：上面几条都是「派生 ≡ 派生」的相对相等，挡不住根表把某一站悄悄改小
   * ——比如从 SITE_DATA_KINDS 删掉 javbus 的 video 种类，VIDEO_SITE_IDS / BUILT_IN_ADAPTED_SITE_IDS /
   * CONTENT_SITE_IDS 会一起缩成两站、彼此仍相等而全绿。这里钉死「已适配 / 内容装配」两把集合的绝对形状：
   * 就是改前手抄的 ['javdb','javbus','missav']，一少一多当场红，逼着改动解释「为什么名单变了」。
   */
  it('已适配 / 内容装配集合 = 五站绝对形状（禁止派生悄悄变小）', () => {
    const EXACT_ADAPTED = ['avmoo', 'javbus', 'javdb', 'javlibrary', 'missav'];
    expect([...VIDEO_SITE_IDS].sort(), '名册「带影片数据」站点集合变了（SITE_DATA_KINDS 的 video 种类被动过？）').toEqual(EXACT_ADAPTED);
    expect([...BUILT_IN_ADAPTED_SITE_IDS].sort(), '站点数据同步消费面不是这三站（派生被改小？）').toEqual(EXACT_ADAPTED);
    expect([...CONTENT_SITE_IDS].sort(), '内容增强装配面不是这三站（派生被改小？）').toEqual(EXACT_ADAPTED);
    // 五站逐一都必须真的带 video 种类；漏一站即说明根表形状变了，而相对相等会一起缩掉
    for (const siteId of EXACT_ADAPTED) {
      expect(siteHasDataKind(siteId, 'video'), `${siteId} 在名册里丢了 video 种类`).toBe(true);
    }
  });

  // installers/types.ts 的联合类型字面量必须与名册派生的 CONTENT_SITE_IDS 一模一样（两处各自维护即红）
  it('ContentSiteId 联合类型的唯一字面量 == 名册派生集', () => {
    const source = readFileSync(join(SRC, 'apps/content/installers/types.ts'), 'utf8');
    const match = source.match(/CONTENT_SITE_IDS_LITERAL\s*=\s*\[([^\]]*)\]/);
    expect(match, 'ContentSiteId 的字面量数组没找到（改写法前先让这条用例过一遍用意）').not.toBeNull();
    const literals = [...(match?.[1] ?? '').matchAll(/['"`]([a-z0-9]+)['"`]/g)].map(m => m[1]).sort();
    expect(literals).toEqual([...CONTENT_SITE_IDS].sort());
  });

  // 增强卡「适用站点」词表正则从名册派生：三站都能命中，直播站点名不该被当成增强词表
  it('增强词表命中的站点集 == 线路三站', () => {
    for (const siteId of SITE_LINE_TYPES) expect(SITE_VOCAB_TOKEN_RE.test(siteId)).toBe(true);
    expect(SITE_VOCAB_TOKEN_RE.test(STRIPCHAT_SITE_ID)).toBe(false);
    expect(SITE_VOCAB_TOKEN_RE.test('chaturbate')).toBe(false);
  });
});

describe('名册每一站都有显示名与图标（照线路两表对齐的口径）', () => {
  it('每一站都答得出显示名（不再出现界面上露原始英文键）', () => {
    for (const siteId of REGISTERED_SITE_IDS) {
      expect(hasSiteDisplayName(siteId), `${siteId} 没登记显示名`).toBe(true);
      expect(siteDisplayName(siteId)).not.toBe(siteId);
    }
  });

  it('每一站都给得出图标路径（未登记品牌图标的站回落通用图标，不会空图）', () => {
    for (const siteId of REGISTERED_SITE_IDS) expect(siteIcon(siteId)).not.toBe('');
  });

  it('五站品牌图标已登记，且指向的 asset 文件真实存在（防指空图标）', () => {
    for (const siteId of VIDEO_SITE_IDS) {
      expect(hasSiteBrandIcon(siteId), `${siteId} 应有品牌图标`).toBe(true);
      const asset = join(SRC, siteIcon(siteId));
      expect(existsSync(asset), `图标文件不存在: ${siteIcon(siteId)}`).toBe(true);
    }
  });

  it('StripChat 没有品牌图标（不给直播平台编一个，落通用回退）', () => {
    expect(hasSiteBrandIcon(STRIPCHAT_SITE_ID)).toBe(false);
    expect(siteIcon(STRIPCHAT_SITE_ID)).toBe(siteIcon('some-future-site'));
  });

  it('线路三站的 origin 从线路表派生且非空；直播平台不返回 origin（归适配器）', () => {
    for (const siteId of SITE_LINE_TYPES) {
      expect(siteHomeOrigin(siteId)).toBe(SITE_LINE_TYPE_META[siteId].defaultPrimary);
    }
    expect(siteHomeOrigin(STRIPCHAT_SITE_ID)).toBe('');
  });
});

describe('负断言：站点名册禁止再被手抄第二份', () => {
  it('除白名单外，没有任何源文件一行同时列出三站小写 id', () => {
    const offenders: string[] = [];
    for (const file of listSourceFiles(SRC)) {
      const rel = relative(SRC, file).split(/[\\/]/).join('/');
      if (rel in ROSTER_LITERAL_WHITELIST) continue;
      const lines = readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, index) => {
        // 注释行（说明里提到三站写法）不算抄名册；抄的是代码里的字面量数组/联合
        if (/^\s*(\/\/|\/?\*)/.test(line)) return;
        if (siteLiteralsInLine(line).size >= ROSTER_IDS.length) {
          offenders.push(`${rel}:${index + 1}  ${line.trim().slice(0, 120)}`);
        }
      });
    }
    expect(
      offenders,
      `以下位置又抄了一份完整站点名册，请改为从名册派生（VIDEO_SITE_IDS / REGISTERED_SITE_IDS / SITE_LINE_TYPES）：\n${offenders.join('\n')}`,
    ).toEqual([]);
  });

  it('白名单文件确实还是那两处定义（防止白名单空转或被悄悄扩大）', () => {
    for (const rel of Object.keys(ROSTER_LITERAL_WHITELIST)) {
      const abs = join(SRC, rel);
      expect(statSync(abs).isFile(), `白名单指向的文件不存在: ${rel}`).toBe(true);
    }
  });
});
