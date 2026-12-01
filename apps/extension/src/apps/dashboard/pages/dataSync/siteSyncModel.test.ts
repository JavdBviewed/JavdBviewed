/**
 * @file siteSyncModel.test.ts
 * @description 数据同步页视图模型：站点清单跟着登记表走，没有来源的格子不许填数
 * @module apps/dashboard/pages/dataSync
 */
import { describe, expect, it } from 'vitest';
import {
  buildSiteCards,
  buildSiteContentRows,
  buildSiteStatusLine,
  buildTodayMetrics,
  formatCountText,
  formatRelativeTime,
  resolveSiteChannel,
  siteDisplayName,
  type SiteSyncEntryInput,
  type SiteSyncModelInput,
} from './siteSyncModel';

const NOW = Date.UTC(2026, 11, 1, 12, 0, 0);

function entry(overrides: Partial<SiteSyncEntryInput> & { siteId: string }): SiteSyncEntryInput {
  return {
    registered: true,
    dataKinds: [],
    hasUploadableSession: false,
    actorCount: 0,
    movieCount: null,
    ...overrides,
  };
}

function model(sites: readonly SiteSyncEntryInput[], extra: Partial<SiteSyncModelInput> = {}): SiteSyncModelInput {
  return {
    sites,
    autoSync: { enabled: false, intervalMinutes: 0 },
    newWorkTotal: null,
    now: NOW,
    ...extra,
  };
}

describe('数据同步页 · 站点卡片来自登记表', () => {
  it('登记表里有几站就出几张卡，顺序也照输入', () => {
    const cards = buildSiteCards(model([
      entry({ siteId: 'javdb' }),
      entry({ siteId: 'javbus' }),
      entry({ siteId: 'missav' }),
    ]));
    expect(cards.map(card => card.siteId)).toEqual(['javdb', 'javbus', 'missav']);
  });

  it('登记表多出一站，卡片就多一张（界面不写死站点数量）', () => {
    const two = buildSiteCards(model([entry({ siteId: 'javdb' }), entry({ siteId: 'javbus' })]));
    const three = buildSiteCards(model([
      entry({ siteId: 'javdb' }),
      entry({ siteId: 'javbus' }),
      entry({ siteId: 'stripchat' }),
    ]));
    expect(two).toHaveLength(2);
    expect(three).toHaveLength(3);
  });

  it('三类站点来历分开：可上云、不上传登录态、未登记', () => {
    expect(resolveSiteChannel({ registered: true, hasUploadableSession: true })).toBe('cloud-session');
    expect(resolveSiteChannel({ registered: true, hasUploadableSession: false })).toBe('no-session-upload');
    expect(resolveSiteChannel({ registered: false, hasUploadableSession: false })).toBe('unregistered');
  });

  it('未登记的站点即使有会话规格也不算可上云', () => {
    const card = buildSiteCards(model([entry({ siteId: 'weird', registered: false, hasUploadableSession: true })])).at(0);
    expect(card?.channel).toBe('unregistered');
    expect(card?.stateText).toBe('站点未登记');
  });

  it('可同步内容按这一站登记的数据种类出标签', () => {
    const card = buildSiteCards(model([
      entry({ siteId: 'javdb', dataKinds: ['video', 'newWork', 'enhancedData'] }),
    ])).at(0);
    expect(card?.kindChips).toEqual(['影片资料', '新作品', '增强信息']);
  });

  it('演员库里这一站有记录时多出"演员库"一项，没记录时不出', () => {
    const withActors = buildSiteCards(model([entry({ siteId: 'stripchat', actorCount: 42 })])).at(0);
    const withoutActors = buildSiteCards(model([entry({ siteId: 'stripchat', actorCount: 0 })])).at(0);
    expect(withActors?.kindChips).toEqual(['演员库']);
    expect(withoutActors?.kindChips).toEqual([]);
  });

  it('展示名先查线路表再查演员来源表，都没有就原样显示站点名', () => {
    expect(siteDisplayName('missav', { lineLabel: 'MissAV', actorSourceLabel: 'missav' })).toBe('MissAV');
    expect(siteDisplayName('stripchat', { actorSourceLabel: 'StripChat' })).toBe('StripChat');
    expect(siteDisplayName('whoever', {})).toBe('whoever');
  });
});

describe('数据同步页 · 没有来源的字段如实留空', () => {
  it('没有同步时刻时不编"上次同步"文案', () => {
    const card = buildSiteCards(model([entry({ siteId: 'javdb' })])).at(0);
    expect(card?.lastSyncText).toBeNull();
  });

  it('给了真实时刻才说得出"几分钟前"', () => {
    const card = buildSiteCards(model([entry({ siteId: 'javdb', lastSyncAt: NOW - 2 * 60 * 1000 })])).at(0);
    expect(card?.lastSyncText).toBe('2 分钟前');
    expect(formatRelativeTime(NOW - 6 * 60 * 60 * 1000, NOW)).toBe('6 小时前');
    expect(formatRelativeTime(0, NOW)).toBeNull();
    expect(formatRelativeTime(undefined, NOW)).toBeNull();
  });

  it('今天汇总里批次/失败/等待三格标出"没有记录来源"，数值为空', () => {
    const metrics = buildTodayMetrics(model([entry({ siteId: 'javdb' })]));
    const missing = metrics.filter(metric => metric.missingSource);
    expect(missing.map(metric => metric.label)).toEqual(['同步批次', '失败条目', '等待你处理']);
    for (const metric of missing) {
      expect(metric.valueText).toBeNull();
      expect(metric.noteText).toContain('没有');
    }
  });

  it('自动计划这一格说真话：关掉时是"无 · 由你点击触发"，开着时报真实间隔', () => {
    const off = buildTodayMetrics(model([], { autoSync: { enabled: false, intervalMinutes: 0 } }))
      .find(metric => metric.label === '自动计划');
    expect(off?.valueText).toBe('无');
    expect(off?.noteText).toBe('同步都由你点击触发');

    const on = buildTodayMetrics(model([], { autoSync: { enabled: true, intervalMinutes: 45 } }))
      .find(metric => metric.label === '自动计划');
    expect(on?.valueText).toBe('每 45 分钟一次');
  });

  it('番号库没有按站点的计数来源时不冒充数字', () => {
    const rows = buildSiteContentRows(entry({ siteId: 'javdb', dataKinds: ['video'], movieCount: null }), model([]));
    const videoRow = rows.find(row => row.name === '番号库');
    expect(videoRow?.countText).toBeNull();
  });

  it('新作品队列是全站共用的，不写成这一站的条数', () => {
    const rows = buildSiteContentRows(
      entry({ siteId: 'javdb', dataKinds: ['newWork'] }),
      model([], { newWorkTotal: 1064 }),
    );
    const row = rows.find(item => item.name === '新作品队列');
    expect(row?.countText).toBe('全站共用，不分站点');
  });

  it('条数文案按现成统计出千分位', () => {
    expect(formatCountText(1020)).toBe('1,020 条');
    expect(formatCountText(null)).toBeNull();
  });

  it('状态行在没有同步时刻时不提"上次同步"', () => {
    const card = buildSiteCards(model([entry({ siteId: 'javdb', hasUploadableSession: true })])).at(0);
    expect(card).toBeDefined();
    const line = buildSiteStatusLine(card as NonNullable<typeof card>);
    expect(line).not.toContain('上次同步');
    expect(line).toContain('登录态可上云');
  });
});
