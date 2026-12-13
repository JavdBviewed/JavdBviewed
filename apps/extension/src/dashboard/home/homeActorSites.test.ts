import { describe, expect, it } from 'vitest';
import { homeActorGroupCounts, homeActorSiteItems, homeActorSiteSummary } from './homeActorSites';

describe('首页演员摘要按类别（JP-AV / AV-LIVE）', () => {
  it('站点折成类别并按类别顺序累加', () => {
    const groups = homeActorGroupCounts({ javdb: 1000, javbus: 20, stripchat: 99 });
    expect(groups).toEqual([
      { group: 'jp-av', count: 1020 },
      { group: 'av-live', count: 99 },
    ]);
  });

  it('两个类别都在时显示 JP-AV / AV-LIVE，不再写站点名', () => {
    expect(homeActorSiteSummary({ javdb: 1021, stripchat: 99 })).toBe('JP-AV 演员 1021 · AV-LIVE 演员 99');
  });

  it('只有 JP-AV 时沿用旧的简短写法', () => {
    expect(homeActorSiteSummary({ javdb: 12 })).toBe('演员 12');
  });

  it('只有 AV-LIVE 时仍标出类别', () => {
    expect(homeActorSiteSummary({ stripchat: 7 })).toBe('AV-LIVE 演员 7');
  });

  it('没有数据时显示演员 0', () => {
    expect(homeActorSiteSummary(undefined)).toBe('演员 0');
    expect(homeActorSiteSummary({})).toBe('演员 0');
  });

  it('概览条目也用类别名，data-stat 用类别 id', () => {
    const html = homeActorSiteItems({ javdb: 3, stripchat: 4 });
    expect(html).toContain('data-stat="site-jp-av"');
    expect(html).toContain('JP-AV 演员');
    expect(html).toContain('data-stat="site-av-live"');
    expect(html).toContain('AV-LIVE 演员');
    expect(html).not.toContain('JavDB 演员');
    expect(html).not.toContain('StripChat 演员');
  });
});
