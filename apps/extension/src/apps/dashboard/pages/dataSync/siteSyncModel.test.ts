/**
 * @file siteSyncModel.test.ts
 * @description 数据同步页视图模型：站点清单跟着登记表走，界面只说查得到的事实
 * @module apps/dashboard/pages/dataSync
 */
import { describe, expect, it } from 'vitest';
import { describeSiteSessionFetch } from './siteSessionFetch';
import {
  buildLastSyncSummary,
  buildSiteCards,
  buildSiteContentRows,
  buildKindChipsNote,
  buildSiteStatusLine,
  buildSessionStateText,
  buildTodayMetrics,
  formatClockTime,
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
    // 用例默认按"这一站的登录态要上云"给，不上传的那一类必须自己写明——
    // 这正是界面该说的两件事，不能靠 hasUploadableSession 一个布尔倒推。
    sessionUploadNeeded: true,
    actorCount: 0,
    movieCount: null,
    ...overrides,
  };
}

function model(sites: readonly SiteSyncEntryInput[], extra: Partial<SiteSyncModelInput> = {}): SiteSyncModelInput {
  return {
    sites,
    autoSync: { enabled: false, intervalMinutes: 0 },
    lastFailure: null,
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

  it('四类站点来历分开：可上云、不上传登录态、要上云但没核实、未登记', () => {
    expect(resolveSiteChannel({ registered: true, hasUploadableSession: true, sessionUploadNeeded: true })).toBe('cloud-session');
    // "不上传"只在登记这么写时才成立
    expect(resolveSiteChannel({ registered: true, hasUploadableSession: false, sessionUploadNeeded: false })).toBe('no-session-upload');
    // 登记要上云、但取用清单还不可用 → 说"待核实"，不能糊成"这一站不需要"
    expect(resolveSiteChannel({ registered: true, hasUploadableSession: false, sessionUploadNeeded: true })).toBe('session-unverified');
    // 没给这一条时按"要上云"处理（宁可多问一句登记）
    expect(resolveSiteChannel({ registered: true, hasUploadableSession: false })).toBe('session-unverified');
    expect(resolveSiteChannel({ registered: false, hasUploadableSession: false, sessionUploadNeeded: true })).toBe('unregistered');
  });

  it('StripChat 那一句不来自清单状态：登记不上传 + 清单待核实，仍是"不上传"', () => {
    const card = buildSiteCards(model([
      entry({ siteId: 'stripchat', hasUploadableSession: false, sessionUploadNeeded: false }),
    ])).at(0);
    expect(card?.channel).toBe('no-session-upload');
    expect(card?.sessionText).toBe('不需要上传登录态');
    expect(card?.noteText).toBe('数据在你已打开的页面里读取');
    // 同一张卡不许再说"先补齐登记"：那句话只属于要上云的站点
    expect(describeSiteSessionFetch({ siteId: 'stripchat', outcome: 'unlisted', reconQuestions: [] }, 'StripChat', false))
      .toBe('StripChat：这一站的登录态不需要传云端，数据在你已打开的页面里读取');
    expect(describeSiteSessionFetch({ siteId: 'stripchat', outcome: 'unlisted', reconQuestions: [] }, 'StripChat'))
      .toContain('还没登记要取哪些登录态');
  });

  it('可同步内容按这一站登记的数据种类出标签', () => {
    const card = buildSiteCards(model([
      entry({ siteId: 'javdb', dataKinds: ['video', 'newWork', 'enhancedData'] }),
    ])).at(0);
    expect(card?.kindChips).toEqual(['影片资料', '新作品', '增强信息']);
    // 有标签时不需要那句补充说明
    expect(card?.kindChipsNote).toBe('');
  });

  it('标签为空时两句话不许混：登记了但没有影片类内容 ≠ 这一站没登记', () => {
    // StripChat 只有主播账号：库里一条都还没有时，说"本机还没有这一站的记录"
    expect(buildKindChipsNote({ registered: true, dataKinds: [] }, 0)).toBe('本机还没有这一站的记录');
    // 已经有记录了就说这一站同步什么
    expect(buildKindChipsNote({ registered: true, dataKinds: [] }, 12)).toBe('只同步主播记录');
    // 压根没登记的站点才是"没有登记可同步内容"
    expect(buildKindChipsNote({ registered: false, dataKinds: [] }, 0)).toBe('没有登记可同步内容');
    const card = buildSiteCards(model([
      entry({ siteId: 'stripchat', sessionUploadNeeded: false, actorCount: 0 }),
    ])).at(0);
    expect(card?.kindChips).toEqual([]);
    expect(card?.kindChipsNote).toBe('本机还没有这一站的记录');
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

describe('数据同步页 · 登录态只说本机查得到的事实', () => {
  it('本机存着这一站的登录态：说"本地存有该站登录态"并带过期时刻', () => {
    const state = buildSessionStateText(
      entry({ siteId: 'javdb', hasUploadableSession: true, sessionPresence: { checkable: true, present: true, expiresAt: NOW + 6 * 24 * 60 * 60 * 1000 } }),
      NOW,
    );
    // 过期时刻按本机时区渲染，用例只钉住"说得出时刻"这件事，不钉具体时分
    expect(state.text).toMatch(/^本地存有该站登录态 · 到 \d{2}-\d{2} \d{2}:\d{2} 过期$/);
  });

  it('浏览器会话键没有过期时间时不编一个时刻出来', () => {
    const state = buildSessionStateText(
      entry({ siteId: 'javdb', hasUploadableSession: true, sessionPresence: { checkable: true, present: true, expiresAt: null } }),
      NOW,
    );
    expect(state.text).toBe('本地存有该站登录态 · 浏览器会话期间有效');
  });

  it('本机没有：说"本地没有该站登录态"', () => {
    const state = buildSessionStateText(
      entry({ siteId: 'javbus', hasUploadableSession: true, sessionPresence: { checkable: true, present: false, expiresAt: null } }),
      NOW,
    );
    expect(state.text).toBe('本地没有该站登录态');
  });

  it('没有可检查的会话规格时不断言有没有登录态，只说通道', () => {
    expect(buildSessionStateText(entry({ siteId: 'stripchat', sessionUploadNeeded: false }), NOW).text).toBe('登录态不上传');
    // 要上云但没核实：说"待核实"，不说"不上传"，也不断言本机有没有
    expect(buildSessionStateText(entry({ siteId: 'javbus', sessionUploadNeeded: true }), NOW).text).toBe('登录态待核实');
    expect(buildSessionStateText(
      entry({ siteId: 'javdb', hasUploadableSession: true, sessionPresence: null }),
      NOW,
    ).text).toBe('登录态可上云');
    expect(buildSessionStateText(
      entry({ siteId: 'javdb', hasUploadableSession: true, sessionPresence: { checkable: false, present: false, expiresAt: null } }),
      NOW,
    ).text).toBe('登录态可上云');
  });

  it('任何一档说法都不出现"凭据有效"或"需要重新登录"这类断言', () => {
    const wordlist = ['凭据有效', '需要重新登录', '登录已失效', '凭据过期'];
    const cases = [
      entry({ siteId: 'javdb', hasUploadableSession: true, sessionPresence: { checkable: true, present: true, expiresAt: NOW - 1000 } }),
      entry({ siteId: 'javbus', hasUploadableSession: true, sessionPresence: { checkable: true, present: false, expiresAt: null } }),
      entry({ siteId: 'stripchat' }),
      entry({ siteId: 'whoever', registered: false }),
    ];
    for (const item of cases) {
      const text = buildSessionStateText(item, NOW).text;
      for (const word of wordlist) {
        expect(text).not.toContain(word);
      }
    }
  });

  it('过期时刻早于现在也只报时刻，不顺势断言"要重新登录"', () => {
    const card = buildSiteCards(model([
      entry({ siteId: 'javdb', hasUploadableSession: true, sessionPresence: { checkable: true, present: true, expiresAt: NOW - 60 * 1000 } }),
    ])).at(0);
    expect(card?.stateText).toContain('本地存有该站登录态');
    expect(card?.stateText).not.toContain('重新登录');
  });
});

describe('数据同步页 · 同步时刻只来自记过的那一笔', () => {
  it('没记过的站点显示"从未同步"，不显示估算时间', () => {
    const card = buildSiteCards(model([entry({ siteId: 'javdb', hasUploadableSession: true })])).at(0);
    expect(card?.lastSyncText).toBe('从未同步');
  });

  it('换了"现在"也不会凭空多出一个上次同步时间', () => {
    const early = buildSiteCards(model([entry({ siteId: 'javdb' })], { now: NOW })).at(0);
    const late = buildSiteCards(model([entry({ siteId: 'javdb' })], { now: NOW + 86400000 })).at(0);
    expect(early?.lastSyncText).toBe('从未同步');
    expect(late?.lastSyncText).toBe('从未同步');
  });

  it('记过时刻才说得出"几分钟前"', () => {
    const card = buildSiteCards(model([entry({ siteId: 'javdb', lastSyncAt: NOW - 2 * 60 * 1000 })])).at(0);
    expect(card?.lastSyncText).toBe('上次同步 2 分钟前');
    expect(formatRelativeTime(NOW - 6 * 60 * 60 * 1000, NOW)).toBe('6 小时前');
    expect(formatRelativeTime(0, NOW)).toBeNull();
    expect(formatRelativeTime(undefined, NOW)).toBeNull();
  });

  it('状态行把时刻带上，没记过时说从未同步', () => {
    const [recorded] = buildSiteCards(model([entry({ siteId: 'javdb', hasUploadableSession: true, lastSyncAt: NOW - 3 * 60 * 1000 })]));
    const [fresh] = buildSiteCards(model([entry({ siteId: 'javdb', hasUploadableSession: true })]));
    expect(recorded).toBeDefined();
    expect(fresh).toBeDefined();
    expect(buildSiteStatusLine(recorded!)).toContain('上次同步 3 分钟前');
    expect(buildSiteStatusLine(fresh!)).toContain('从未同步');
  });
});

describe('数据同步页 · 今天汇总只留三格', () => {
  it('三格是云端自动同步、最近一次同步结果、本地存有登录态的站点数', () => {
    const metrics = buildTodayMetrics(model([
      entry({ siteId: 'javdb', hasUploadableSession: true, sessionPresence: { checkable: true, present: true, expiresAt: null } }),
      entry({ siteId: 'javbus', hasUploadableSession: true, sessionPresence: { checkable: true, present: false, expiresAt: null } }),
      entry({ siteId: 'stripchat' }),
    ]));
    expect(metrics.map(metric => metric.label)).toEqual([
      '云端自动同步',
      '最近一次同步结果',
      '本地存有登录态的站点',
    ]);
    expect(metrics[2]?.valueText).toBe('1 站');
  });

  it('旧的同步批次、失败条目、等待你处理三格已经不在', () => {
    const labels = buildTodayMetrics(model([])).map(metric => metric.label);
    expect(labels).not.toContain('同步批次');
    expect(labels).not.toContain('失败条目');
    expect(labels).not.toContain('等待你处理');
  });

  it('自动计划报真实设置：开着报间隔，关掉说已关掉', () => {
    const on = buildTodayMetrics(model([], { autoSync: { enabled: true, intervalMinutes: 45 } }))
      .find(metric => metric.label === '云端自动同步');
    expect(on?.valueText).toBe('每 45 分钟');
    expect(on?.noteText).toContain('本页按钮是立刻执行一次');

    const off = buildTodayMetrics(model([], { autoSync: { enabled: false, intervalMinutes: 0 } }))
      .find(metric => metric.label === '云端自动同步');
    expect(off?.valueText).toBe('已关掉');
  });

  it('最近一次同步结果只在有失败留痕时说"没成功"，没有留痕时不谎报成功', () => {
    const failed = buildTodayMetrics(model([], {
      lastFailure: { at: NOW - 60 * 60 * 1000, code: '403', message: '账号或密码错误' },
    })).find(metric => metric.label === '最近一次同步结果');
    expect(failed?.valueText).toBe('没成功');
    expect(failed?.noteText).toContain('账号或密码错误');

    const none = buildTodayMetrics(model([])).find(metric => metric.label === '最近一次同步结果');
    expect(none?.valueText).toBe('没有失败记录');
    expect(none?.valueText).not.toBe('成功');
  });
});

describe('数据同步页 · 条数只来自现成统计', () => {
  it('番号库有按站点的计数就报数，没有就不编', () => {
    const withCount = buildSiteContentRows(
      entry({ siteId: 'javbus', dataKinds: ['video'], movieCount: 17470 }),
      model([]),
    ).find(row => row.name === '番号库');
    const withoutCount = buildSiteContentRows(
      entry({ siteId: 'javbus', dataKinds: ['video'], movieCount: null }),
      model([]),
    ).find(row => row.name === '番号库');
    expect(withCount?.countText).toBe('17,470 条');
    expect(withoutCount?.countText).toBeNull();
  });

  it('新作品队列是全站共用的，不写成这一站的条数', () => {
    const row = buildSiteContentRows(
      entry({ siteId: 'javdb', dataKinds: ['newWork'] }),
      model([]),
    ).find(item => item.name === '新作品队列');
    expect(row?.countText).toBe('全站共用，不分站点');
  });

  it('条数文案按现成统计出千分位', () => {
    expect(formatCountText(1020)).toBe('1,020 条');
    expect(formatCountText(null)).toBeNull();
  });

  it('单站那一小块说这一站的同步时刻与云端最近结果', () => {
    const summary = buildLastSyncSummary(
      entry({ siteId: 'javdb', lastSyncAt: NOW - 5 * 60 * 1000 }),
      model([], { lastFailure: { at: NOW - 2 * 60 * 60 * 1000, code: '403', message: '无法连接 Cloud' } }),
    );
    expect(summary.siteText).toBe('这一站最近一次同步完成于 5 分钟前');
    expect(summary.cloudText).toContain('云端同步最近一次没成功');
    expect(summary.reasonText).toBe('无法连接 Cloud');

    const clean = buildLastSyncSummary(entry({ siteId: 'javdb' }), model([]));
    expect(clean.siteText).toBe('这一站从未同步');
    expect(clean.cloudText).toBe('云端同步没有失败记录');
    expect(clean.reasonText).toBeNull();
  });

  it('时刻文案：同年只写月日，跨年补上年', () => {
    expect(formatClockTime(NOW, NOW)).toMatch(/^\d{2}-\d{2} \d{2}:\d{2}$/);
    expect(formatClockTime(Date.UTC(2025, 11, 1, 12, 0, 0), NOW)).toContain('2025');
    expect(formatClockTime(null, NOW)).toBeNull();
  });
});
