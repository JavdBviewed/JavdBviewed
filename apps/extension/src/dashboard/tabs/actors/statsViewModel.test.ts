import { describe, expect, it } from 'vitest';
import { orderActorSiteCounts } from '../../../shared/records/actorSource';
import { buildActorStatsHtml } from './statsViewModel';

function stats(over: Record<string, unknown> = {}) {
  return {
    total: 9,
    byGender: { female: 6 },
    byCategory: { censored: 4 },
    blacklisted: 2,
    recentlyAdded: 1,
    ...over,
  } as never;
}

describe('actors stats view model', () => {
  it('renders actor stats cards with fallback counts', () => {
    const html = buildActorStatsHtml(stats());

    // 没有 bySite（老口径）时按 JavDB 一个站点显示总数
    expect(html).toContain('data-filter="javdb"');
    expect(html).toContain('<div class="stat-value">9</div>');
    expect(html).toContain('女演员');
    expect(html).toContain('<div class="stat-value">0</div>');
    expect(html).toContain('本周新增');
  });

  // 一个数字里混两种含义，用户就会按其中一种去读，然后认为系统错了
  it('每个来源站点一张卡、一个数', () => {
    const html = buildActorStatsHtml(stats({ total: 12, bySite: { javdb: 10, stripchat: 2 } }));

    // 12-09 用户口径：卡片写的是两大类别（JP-AV / AV-LIVE），不是站点名；
    // 站点名仍在悬停说明里（下面第 70 行那条断言）。
    expect(html).toContain('JP-AV 演员');
    expect(html).toContain('AV-LIVE 演员');
    expect(html).not.toContain('JavDB 演员');
    expect(html).not.toContain('StripChat 演员');
    expect(html).toContain('data-filter="stripchat"');
    // JavDB 在前
    expect(html.indexOf('data-filter="javdb"')).toBeLessThan(html.indexOf('data-filter="stripchat"'));
    expect(html).toMatch(/data-filter="javdb"[\s\S]*?<div class="stat-value">10<\/div>/);
    expect(html).toMatch(/data-filter="stripchat"[\s\S]*?<div class="stat-value">2<\/div>/);
    // 不再有一个混在一起的总数卡
    expect(html).not.toContain('总演员数');
    expect(html).not.toMatch(/<div class="stat-value">12<\/div>/);
  });

  it('类别名不是站点：不会出现叫"平台主播"的卡', () => {
    const html = buildActorStatsHtml(stats({ total: 12, bySite: { javdb: 10, stripchat: 2 } }));
    expect(html).not.toContain('data-filter="streamer"');
    expect(html).not.toContain('直播平台主播');
  });

  // 这条原来测的是本文件自己那份排序；排序口径合到 shared 之后，用例改成钉住"卡片按那一份口径摆"
  it('站点顺序：JavDB 恒在第一位，其余按站点名排', () => {
    expect(orderActorSiteCounts({})).toEqual([{ site: 'javdb', count: 0 }]);
    expect(orderActorSiteCounts(undefined, 2705)).toEqual([{ site: 'javdb', count: 2705 }]);
    expect(orderActorSiteCounts({ stripchat: 2, bongacams: 1, javdb: 7 }).map(item => item.site))
      .toEqual(['javdb', 'bongacams', 'stripchat']);
    // 库里只有别的站点时也不凭空造一个 JavDB 数
    expect(orderActorSiteCounts({ chaturbate: 3 }).map(item => item.site)).toEqual(['chaturbate']);
    // 卡片顺序跟着这一份口径走
    const html = buildActorStatsHtml(stats({ total: 10, bySite: { stripchat: 2, bongacams: 1, javdb: 7 } }));
    expect(html.indexOf('data-filter="bongacams"')).toBeLessThan(html.indexOf('data-filter="stripchat"'));
  });

  // 统计卡的数字来自 countActorsBySourceSite（已经把 local 折进 javdb），这里补一条兜底：
  // 万一进来带 local 键的计数，也不能多出一张点了没反应的卡
  it('卡片说明写清点下去看的是哪一档（数字是本站的，筛的是整档）', () => {
    const html = buildActorStatsHtml(stats({ total: 8, bySite: { javdb: 6, stripchat: 2 } }));
    const stripchatCard = html.match(/<div class="stat-card[^"]*actor-site-stat-card"[^>]*data-filter="stripchat"[^>]*>/);
    expect(stripchatCard, 'StripChat 那张卡').toBeTruthy();
    expect(stripchatCard?.[0]).toContain('StripChat 有 2 位');
    expect(stripchatCard?.[0]).toContain('点下去看的是AV-LIVE这一档的全部演员');
    expect(stripchatCard?.[0]).not.toContain('点击查看 StripChat 的演员');
  });

  it('local 计数并进 JavDB 那张卡，不多出一张点不动的卡', () => {
    const html = buildActorStatsHtml(stats({ total: 6, bySite: { javdb: 4, local: 2 } }));

    expect(html).not.toContain('data-filter="local"');
    expect(html).toMatch(/data-filter="javdb"[\s\S]*?<div class="stat-value">6<\/div>/);
  });
});
