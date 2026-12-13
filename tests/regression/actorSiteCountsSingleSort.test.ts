/**
 * @file actorSiteCountsSingleSort.test.ts
 * @description 演员站点计数「只有一处排序」的防再抄锁：
 *              ① 同一份假数据喂首页站名行、演员库统计卡、来源站点名单三处，站点先后必须完全一致；
 *              ② 两处界面代码里不得再出现自己的排序（`localeCompare` / `.sort(`），只能调 shared 那一份口径；
 *              ③ shared 侧不得反向 import features（依赖方向 apps → features → shared）。
 *              口径本身的断言在 `apps/extension/src/shared/records/actorSiteOrder.test.ts`。
 * @module tests/regression
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { collectActorSourceSites } from '../../apps/extension/src/shared/records/actorSource';
import { homeActorSiteItems } from '../../apps/extension/src/dashboard/home/homeActorSites';
import { buildActorStatsHtml } from '../../apps/extension/src/dashboard/tabs/actors/statsViewModel';

const SRC = path.resolve(process.cwd(), 'apps/extension/src');

/** 一段源码连同它的来路，失败信息里要能指回是哪个文件又抄了一份排序 */
interface OrderedSiteSource {
  /** 相对 src 的文件路径，报错时指得回去 */
  file: string;
  /** 读出的源码文本 */
  code: string;
}

function readSource(relativeFile: string): OrderedSiteSource {
  return { file: relativeFile, code: fs.readFileSync(path.join(SRC, relativeFile), 'utf8') };
}

/** 从渲染出的 HTML 里按出现顺序取出站点标识（prefix 要写到值的引号内侧，如 `data-filter="`） */
function sitesFromHtml(html: string, prefix: string): string[] {
  const pattern = new RegExp(`${prefix}([^"]+)"`, 'g');
  const found: string[] = [];
  for (const match of html.matchAll(pattern)) {
    const value = match[1];
    if (value) found.push(value);
  }
  return found;
}

/** 同一份假数据：既有 JavDB、别的站，也有不该单列的 local */
const FIXTURE_COUNTS: Record<string, number> = {
  stripchat: 2,
  local: 3,
  javdb: 7,
  bongacams: 1,
};

/** 统计卡里不是站点的那几张（性别/类别/黑名单/本周新增），取站点顺序时要跳过 */
const PROPERTY_CARDS: readonly string[] = ['female', 'male', 'censored', 'uncensored', 'blacklisted', 'recentlyAdded'];

const FIXTURE_ACTORS: Array<{ source?: string }> = Object.entries(FIXTURE_COUNTS)
  .flatMap(([source, count]) => Array.from({ length: count }, () => ({ source })));

describe('演员站点计数排序只有一处', () => {
  // 口径变更（12-13 用户定）：首页摘要与概览按**类别**（JP-AV / AV-LIVE）显示，
  // 不再逐站点列名；演员库统计卡与来源站点名单仍是站点级。三者仍然只共用 shared 那一份排序，
  // 只是首页多一层"站点 → 类别"的折算（`actorSiteGroupOf`），折算后顺序走 `ACTOR_SITE_GROUPS`。
  it('站点级两处顺序一致；首页按类别且顺序取自 shared', () => {
    const home = sitesFromHtml(homeActorSiteItems(FIXTURE_COUNTS), 'data-stat="site-');
    const cards = sitesFromHtml(
      buildActorStatsHtml({
        total: 13,
        bySite: FIXTURE_COUNTS,
        byGender: {},
        byCategory: {},
        blacklisted: 0,
        recentlyAdded: 0,
      }),
      'data-filter="',
    ).filter(site => !PROPERTY_CARDS.includes(site));
    const roster = collectActorSourceSites(FIXTURE_ACTORS);

    expect(cards).toEqual(roster);
    expect(home).toEqual(['jp-av', 'av-live']);
  });

  // 谁再在界面侧抄一份排序，这条当场红：顺序只能来自 shared 那一个函数
  it('界面两处不再自己排序，只引用 shared 的口径', () => {
    for (const source of [readSource('dashboard/home/homeActorSites.ts'), readSource('dashboard/tabs/actors/statsViewModel.ts')]) {
      expect(source.code, `${source.file}: 又出现了自己的站点排序`).not.toContain('localeCompare');
      expect(source.code, `${source.file}: 又出现了自己的站点排序`).not.toContain('.sort(');
      expect(source.code, `${source.file}: 没有引用 shared 的唯一排序口径`).toContain('orderActorSiteCounts');
    }
  });

  it('shared 侧没有反向依赖 features', () => {
    for (const source of [readSource('shared/records/actorSource.ts'), readSource('shared/records/actorSiteGroup.ts')]) {
      expect(source.code, `${source.file}: shared 反向 import 了 features`).not.toMatch(/from '[^']*features\//);
    }
  });
});
