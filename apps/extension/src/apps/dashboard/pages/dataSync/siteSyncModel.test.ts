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
  buildSessionState,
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

  it('三类站点来历分开：可上云、会话通道用不上、未登记', () => {
    expect(resolveSiteChannel({ registered: true, hasUploadableSession: true })).toBe('cloud-session');
    expect(resolveSiteChannel({ registered: true, hasUploadableSession: false })).toBe('no-session-upload');
    expect(resolveSiteChannel({ registered: false, hasUploadableSession: false })).toBe('unregistered');
  });

  it('StripChat 与别的站同一条规则：登记了名字就按名单取，不再单开"不上传"', () => {
    const card = buildSiteCards(model([
      entry({ siteId: 'stripchat', hasUploadableSession: true }),
    ])).at(0);
    expect(card?.channel).toBe('cloud-session');
    expect(card?.sessionText).toBe('会话来自扩展上传');
    // 没登记名字的站点才说"还没登记"，且这句话要能照着做
    expect(describeSiteSessionFetch({ siteId: 'newsite', outcome: 'unlisted', reconQuestions: [] }, 'NewSite'))
      .toBe('NewSite：这一站还没登记要取哪些登录态，先补齐登记');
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
      entry({ siteId: 'stripchat', actorCount: 0 }),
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
  const DAY = 24 * 60 * 60 * 1000;

  it('本机存着且没过期：胶囊写「已存登录态」，旁边写还剩多久，完整时刻留给悬停', () => {
    const state = buildSessionState(
      entry({ siteId: 'javdb', hasUploadableSession: true, sessionPresence: { checkable: true, present: true, expiresAt: NOW + 6 * DAY } }),
      NOW,
    );
    expect(state.label).toBe('已存登录态');
    expect(state.tone).toBe('ready');
    expect(state.auxText).toBe('剩 6 天');
    // 过期时刻按本机时区渲染，用例只钉住"说得出时刻"这件事，不钉具体时分
    expect(state.detail).toMatch(/^本地存有该站登录态 · 到 \d{2}-\d{2} \d{2}:\d{2} 过期$/);
  });

  it('本机存着但已经过期：胶囊写「已过期」，旁边写已经过期多久', () => {
    const state = buildSessionState(
      entry({ siteId: 'javdb', hasUploadableSession: true, sessionPresence: { checkable: true, present: true, expiresAt: NOW - 45 * DAY } }),
      NOW,
    );
    expect(state.label).toBe('已过期');
    expect(state.tone).toBe('expired');
    expect(state.auxText).toBe('已过期 45 天');
    expect(state.detail).toContain('本地存有该站登录态');
  });

  it('剩不到一天时按小时、分钟说，不写小数', () => {
    expect(buildSessionState(
      entry({ siteId: 'javdb', hasUploadableSession: true, sessionPresence: { checkable: true, present: true, expiresAt: NOW + 5 * 60 * 60 * 1000 } }),
      NOW,
    ).auxText).toBe('剩 5 小时');
    expect(buildSessionState(
      entry({ siteId: 'javdb', hasUploadableSession: true, sessionPresence: { checkable: true, present: true, expiresAt: NOW + 20 * 60 * 1000 } }),
      NOW,
    ).auxText).toBe('剩 20 分钟');
    expect(buildSessionState(
      entry({ siteId: 'javdb', hasUploadableSession: true, sessionPresence: { checkable: true, present: true, expiresAt: NOW - 3 * 60 * 60 * 1000 } }),
      NOW,
    ).auxText).toBe('已过期 3 小时');
    expect(buildSessionState(
      entry({ siteId: 'javdb', hasUploadableSession: true, sessionPresence: { checkable: true, present: true, expiresAt: NOW + 30 * 1000 } }),
      NOW,
    ).auxText).toBe('剩不到 1 分钟');
    expect(buildSessionState(
      entry({ siteId: 'javdb', hasUploadableSession: true, sessionPresence: { checkable: true, present: true, expiresAt: NOW - 30 * 1000 } }),
      NOW,
    ).auxText).toBe('刚刚过期');
  });

  it('浏览器会话键没有过期时间时不编一个时刻出来', () => {
    const state = buildSessionState(
      entry({ siteId: 'javdb', hasUploadableSession: true, sessionPresence: { checkable: true, present: true, expiresAt: null } }),
      NOW,
    );
    expect(state.label).toBe('已存登录态');
    expect(state.auxText).toBe('会话期内有效');
    expect(state.detail).toBe('本地存有该站登录态 · 浏览器会话期间有效');
  });

  it('本机没有：胶囊写「未存登录态」，没有多久可写', () => {
    const state = buildSessionState(
      entry({ siteId: 'javbus', hasUploadableSession: true, sessionPresence: { checkable: true, present: false, expiresAt: null } }),
      NOW,
    );
    expect(state.label).toBe('未存登录态');
    expect(state.auxText).toBe('');
    expect(state.detail).toBe('本地没有该站登录态');
  });

  it('没有可检查的会话规格时不断言有没有登录态，只说通道', () => {
    const noUpload = buildSessionState(entry({ siteId: 'javbus' }), NOW);
    expect(noUpload.label).toBe('不上传登录态');
    expect(noUpload.tone).toBe('local');
    expect(noUpload.auxText).toBe('');
    expect(buildSessionState(
      entry({ siteId: 'javdb', hasUploadableSession: true, sessionPresence: null }),
      NOW,
    ).label).toBe('登录态可上云');
    expect(buildSessionState(
      entry({ siteId: 'javdb', hasUploadableSession: true, sessionPresence: { checkable: false, present: false, expiresAt: null } }),
      NOW,
    ).label).toBe('登录态可上云');
  });

  it('未登记的站点：胶囊写「站点未登记」，没有多久可写', () => {
    const state = buildSessionState(entry({ siteId: 'whoever', registered: false }), NOW);
    expect(state.label).toBe('站点未登记');
    expect(state.tone).toBe('unknown');
    expect(state.auxText).toBe('');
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
      const state = buildSessionState(item, NOW);
      const text = [state.label, state.auxText, state.detail].join(' ');
      for (const word of wordlist) {
        expect(text).not.toContain(word);
      }
    }
  });

  it('过期时刻早于现在也只报「已过期」多少，不顺势断言"要重新登录"', () => {
    const card = buildSiteCards(model([
      entry({ siteId: 'javdb', hasUploadableSession: true, sessionPresence: { checkable: true, present: true, expiresAt: NOW - 60 * 1000 } }),
    ])).at(0);
    expect(card?.stateText).toBe('已过期');
    expect(card?.stateTone).toBe('expired');
    expect(card?.stateAuxText).toBe('已过期 1 分钟');
    expect(card?.stateDetailText).toContain('本地存有该站登录态');
    expect(card?.stateDetailText).not.toContain('重新登录');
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

  it('没有现成单独流程的行，行尾写清这一站没有单独流程，不再说「跟着上面」', () => {
    const rows = buildSiteContentRows(
      entry({ siteId: 'javbus', dataKinds: ['video'] }),
      model([]),
    );
    expect(rows.map(row => row.name)).toEqual(['演员库', '番号库']);
    expect(rows.map(row => row.handledElsewhere)).toEqual([
      '这一站没有单独的演员同步流程',
      '这一站没有单独的番号同步流程',
    ]);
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
