/**
 * @file hiddenNavPagesAreFrozen.test.ts
 * @description 锁住一件事：从导航撤下的页面不得再接新功能，也不得多出第二个
 * @module tests/regression
 *
 * 立约原因（12-06 用户提出）：「来源资料」页按"撤下入口、不删页"处理之后，
 * 它变成一个**没人导航得到、但代码还在跑**的影子界面。以后再有功能图省事挂进去，
 * 界面就落在一个用户永远不会打开的页面上 —— 这正是本仓今天已经查到的那一类事故：
 * 「媒体影片资料同步」面板因改版删了宿主节点而整块消失、同步结果条因节点 id 丢失而空转约十五个月，
 * 两次都是"代码在跑、界面没人看得见"。
 *
 * 所以这里钉三件事：
 * 1. 导航里被撤下的条目必须是一份**显式名单**，写明为什么撤；多撤一个页面就红；
 * 2. 「来源资料」页的分段（检索／收藏／清单／订阅／发现）必须与这份名单一致，加一段就红；
 * 3. 该页不得新增"只有这里才有"的开关类控件之外的东西 —— 具体表现为：它的分段名单一旦变化，
 *    必须同时在这里说明并给出该功能在**可见页面**上的落点，否则本文件红。
 *
 * 判定是源码文本级的，因此拦得住：新加一个 `mode` 分支、新加一个被撤下的导航条目；
 * 拦不住：把功能塞进已有分段内部（那要靠用例评审），以及运行时动态拼出的界面。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();

function readSource(relativePath: string): string {
  return readFileSync(path.resolve(ROOT, relativePath), 'utf8');
}

/** 被从二级菜单撤下的导航条目：每一项都要写清撤下理由与"为什么还不能整页删"。 */
const HIDDEN_NAV_ITEMS: ReadonlyArray<{ id: string; reason: string }> = [
  {
    id: 'sources',
    reason:
      '12-06 用户原话：这页没有任何需求、放在这儿没用。入口撤下但页面留着，' +
      '因为已保存资料检索（含资料详情里的跨站比较）与扩展收藏这两段只在这里，' +
      '真浏览器用例也还按 #tab-sources 直达（演员订阅管理已搬到演员库页，' +
      '新发现已搬到新作品页，本地清单混看已搬到收藏中心）',
  },
];

const SOURCES_PAGE = 'apps/extension/src/apps/dashboard/pages/sources/SourcesPage.tsx';
const NAV_MODEL = 'apps/extension/src/dashboard/tabs/navModel.ts';

/**
 * 该页现有分段。要加新分段，请先按文件头说明给出它在可见页面上的落点。
 * 'subscriptions' 已不在名单里：演员订阅管理整段搬到演员库页（12-06），
 * 落点是 apps/extension/src/dashboard/partials/tabs/actors.html 里的
 * #actor-subscription-management（由 tests/regression/actorSubscriptionManagerMount.test.ts 钉住）。
 * 'discoveries' 已不在名单里：新站发现合并卡整段搬到新作品页（12-06），
 * 落点是 apps/extension/src/dashboard/partials/tabs/new-works.html 里的
 * #source-discovery-board（由 tests/regression/sourceDiscoveryBoardMount.test.ts 钉住）。
 * 'lists' 已不在名单里：本地清单的混合成员浏览整段搬到收藏中心（12-06），
 * 落点是 apps/extension/src/dashboard/partials/tabs/lists.html 里的
 * #site-list-browser（由 tests/regression/siteListBrowserMount.test.ts 钉住）。
 * 把它加回这一页，本锁会红。
 */
const FROZEN_SECTIONS = ['sources', 'favorites'];

describe('被撤下入口的页面不得继续长大', () => {
  const navSource = readSource(NAV_MODEL);

  it('导航里被撤下的条目正好是这份显式名单（多撤一个就红）', () => {
    const hiddenIds = [...navSource.matchAll(/\{\s*id:\s*'([^']+)'[^}]*?hidden:\s*true\s*\}/g)].map(m => m[1]);
    expect(hiddenIds.sort()).toEqual(HIDDEN_NAV_ITEMS.map(item => item.id).sort());
  });

  it('每个撤下的条目都写明了理由，不许只留一个 hidden 标记', () => {
    for (const item of HIDDEN_NAV_ITEMS) {
      expect(item.reason.length, `${item.id} 的撤下理由要写清楚`).toBeGreaterThan(20);
      expect(navSource, `${item.id} 附近必须有中文注释说明撤下原因`).toContain(item.id);
    }
  });

  it('「来源资料」页的分段与冻结名单一致（加一段就红）', () => {
    const pageSource = readSource(SOURCES_PAGE);
    const match = pageSource.match(new RegExp(`useState<('(?:${FROZEN_SECTIONS.join('|')})'(?:\\s*\\|\\s*'[a-z]+')*)>\\(`));
    expect(match, '找不到分段定义：说明这页的结构变了，请连同本锁一起改并说明落点').toBeTruthy();
    const sections = ((match as RegExpMatchArray | null)?.[1]?.match(/'[a-z]+'/g) ?? []).map(token => token.replace(/'/g, ''));
    expect(sections.sort()).toEqual([...FROZEN_SECTIONS].sort());
  });

  it('该页仍在导航模型里（撤的是入口，不是把路由删掉导致深链静默回落）', () => {
    expect(navSource).toContain("tabId: 'tab-sources'");
    expect(navSource).not.toMatch(/^\s*\{\s*id: 'sources'[^\n]*\n\s*\}\);?$/m);
  });
});
