/**
 * @file siteSyncPage.test.ts
 * @description 数据同步页渲染：站点卡跟着清单走、时刻只来自记过的那一笔、界面不断言登录态有效
 * @module tests/dom
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SiteSyncView, type SiteSyncActions } from '../../apps/extension/src/apps/dashboard/pages/dataSync/siteSyncView';
import type { SiteSyncEntryInput, SiteSyncModelInput } from '../../apps/extension/src/apps/dashboard/pages/dataSync/siteSyncModel';

const NOW = Date.UTC(2026, 11, 1, 12, 0, 0);

function entry(overrides: Partial<SiteSyncEntryInput> & { siteId: string }): SiteSyncEntryInput {
  return {
    registered: true,
    dataKinds: [],
    hasUploadableSession: true,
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

const THREE_SITES = [
  entry({
    siteId: 'javdb',
    dataKinds: ['video', 'newWork', 'enhancedData'],
    actorCount: 1020,
    movieCount: 17470,
    lineLabel: 'JavDB',
    sessionPresence: { checkable: true, present: true, expiresAt: NOW + 6 * 24 * 60 * 60 * 1000 },
    lastSyncAt: NOW - 2 * 60 * 1000,
  }),
  entry({
    siteId: 'javbus',
    dataKinds: ['video', 'newWork'],
    lineLabel: 'JavBus',
    movieCount: 3200,
    sessionPresence: { checkable: true, present: false, expiresAt: null },
  }),
  entry({
    siteId: 'stripchat',
    hasUploadableSession: false,
    dataKinds: [],
    actorCount: 8,
    actorSourceLabel: 'StripChat',
  }),
];

function makeView(sites: readonly SiteSyncEntryInput[], extra: Partial<SiteSyncModelInput> = {}) {
  const calls = { syncAll: 0, syncSite: [] as string[], syncContent: [] as string[] };
  const actions: SiteSyncActions = {
    syncAll: async () => { calls.syncAll += 1; return '全部同步已发起'; },
    syncSite: async siteId => { calls.syncSite.push(siteId); return `${siteId} 已发起`; },
    syncContent: async (siteId, row) => { calls.syncContent.push(`${siteId}/${row}`); return '内容已发起'; },
    canSyncSite: siteId => siteId !== 'javbus',
    siteActionHint: siteId => (siteId === 'javbus' ? 'JavBus 还没有按站点单独拉取现成流程' : ''),
  };
  const notes: string[] = [];
  const view = new SiteSyncView({ actions, notify: text => notes.push(text) });
  view.render(model(sites, extra));
  return { view, calls, notes };
}

function enterSite(siteId: string): void {
  const button = document.querySelector(`[data-site-card="${siteId}"] [data-sync-action="enter"]`) as HTMLElement | null;
  expect(button, `找不到进入 ${siteId} 的按钮`).toBeTruthy();
  button?.click();
}

beforeEach(() => {
  document.body.innerHTML = `
    <div class="card sync-page">
      <div id="sync-site-overview" class="sync-view"></div>
      <div id="sync-site-detail" class="sync-view" hidden></div>
    </div>
  `;
});

describe('数据同步页 · 站点总览', () => {
  it('清单里有几站就画几张卡，标题里的站点数跟着变', () => {
    makeView(THREE_SITES);
    expect(document.querySelectorAll('[data-site-card]')).toHaveLength(3);
    expect(document.querySelector('.sync-section-label')?.textContent).toBe('站点（3）');

    makeView(THREE_SITES.slice(0, 2));
    expect(document.querySelectorAll('[data-site-card]')).toHaveLength(2);
    expect(document.querySelector('.sync-section-label')?.textContent).toBe('站点（2）');
  });

  it('站点名用现成的展示名，不显示原始标识', () => {
    makeView(THREE_SITES);
    const names = Array.from(document.querySelectorAll('.sync-site-name')).map(node => node.textContent);
    expect(names).toEqual(['JavDB', 'JavBus', 'StripChat']);
  });

  it('登录态那一行只说本机事实：有就说有并带过期时刻，没有就说没有', () => {
    makeView(THREE_SITES);
    const javdb = document.querySelector('[data-site-state="javdb"]')?.textContent;
    const javbus = document.querySelector('[data-site-state="javbus"]')?.textContent;
    const stripchat = document.querySelector('[data-site-state="stripchat"]')?.textContent;
    expect(javdb).toContain('本地存有该站登录态');
    expect(javdb).toContain('过期');
    expect(javbus).toBe('本地没有该站登录态');
    expect(stripchat).toBe('登录态不上传');
  });

  it('界面不出现"凭据有效 / 需要重新登录"这类断言词', () => {
    makeView(THREE_SITES);
    const text = document.body.textContent || '';
    for (const banned of ['凭据有效', '需要重新登录', '登录已失效', '凭据过期']) {
      expect(text).not.toContain(banned);
    }
    // 连过期时刻已经过去的站点也只报时刻，不顺势说要去重新登录
    makeView([entry({ siteId: 'javdb', sessionPresence: { checkable: true, present: true, expiresAt: NOW - 60 * 1000 } })]);
    expect(document.body.textContent || '').not.toContain('重新登录');
  });

  it('记过时刻的站显示"上次同步"，没记过的显示"从未同步"', () => {
    makeView(THREE_SITES);
    expect(document.querySelector('[data-site-last-sync="javdb"]')?.textContent).toBe('上次同步 2 分钟前');
    expect(document.querySelector('[data-site-last-sync="javbus"]')?.textContent).toBe('从未同步');
    expect(document.querySelector('[data-site-last-sync="stripchat"]')?.textContent).toBe('从未同步');
  });

  it('「今天」只剩三格，都是站得住的来源', () => {
    makeView(THREE_SITES);
    const labels = Array.from(document.querySelectorAll('.sync-metric-label')).map(node => node.textContent);
    expect(labels).toEqual(['云端自动同步', '最近一次同步结果', '本地存有登录态的站点']);
    const values = Array.from(document.querySelectorAll('.sync-metric-value')).map(node => node.textContent);
    expect(values[1]).toBe('没有失败记录');
    expect(values[2]).toBe('1 站');
    expect(document.body.textContent).not.toContain('同步批次');
    expect(document.body.textContent).not.toContain('等待你处理');
  });

  it('自动同步开着时报真实间隔，有失败留痕时报失败', () => {
    makeView(THREE_SITES, {
      autoSync: { enabled: true, intervalMinutes: 30 },
      lastFailure: { at: NOW - 60 * 60 * 1000, code: '403', message: '无法连接 Cloud' },
    });
    const cells = Array.from(document.querySelectorAll('.sync-metric'));
    const auto = cells.find(cell => cell.querySelector('.sync-metric-label')?.textContent === '云端自动同步');
    expect(auto?.querySelector('.sync-metric-value')?.textContent).toBe('每 30 分钟');
    const result = cells.find(cell => cell.querySelector('.sync-metric-label')?.textContent === '最近一次同步结果');
    expect(result?.querySelector('.sync-metric-value')?.textContent).toBe('没成功');
    expect(result?.querySelector('.sync-metric-note')?.textContent).toContain('无法连接 Cloud');
  });

  it('把账号登录与否当成整页开关的老做法不再出现', () => {
    makeView(THREE_SITES);
    expect(document.getElementById('sync-login-notice')).toBeNull();
    expect(document.body.textContent).not.toContain('需要登录才能使用数据同步功能');
  });
});

describe('数据同步页 · 单站视图', () => {
  it('点「进入该站点」切到单站，点返回切回总览', () => {
    makeView(THREE_SITES);
    enterSite('javdb');
    expect(document.getElementById('sync-site-detail')?.hidden).toBe(false);
    expect(document.getElementById('sync-site-overview')?.hidden).toBe(true);
    expect(document.querySelector('.sync-crumb-status')?.textContent).toContain('本地存有该站登录态');
    expect(document.querySelector('.sync-crumb-status')?.textContent).toContain('上次同步 2 分钟前');

    (document.querySelector('[data-sync-action="back"]') as HTMLElement).click();
    expect(document.getElementById('sync-site-overview')?.hidden).toBe(false);
  });

  it('内容清单的条数来自现成统计：演员库与番号库都有真数', () => {
    makeView(THREE_SITES);
    enterSite('javdb');
    const counts = Array.from(document.querySelectorAll('.sync-row-count')).map(node => node.textContent);
    expect(counts).toContain('1,020 条');
    expect(counts).toContain('17,470 条');
    expect(counts).toContain('全站共用，不分站点');
  });

  it('番号库这一站没有计数来源时，界面不摆一个数上去', () => {
    makeView([entry({ siteId: 'javbus', dataKinds: ['video'], movieCount: null })]);
    enterSite('javbus');
    const counts = Array.from(document.querySelectorAll('.sync-row-count')).map(node => node.textContent);
    expect(counts).toContain('暂无按站点的计数');
    expect(document.body.textContent || '').not.toContain('17,470');
  });

  it('批次表整块删掉：没有表头、没有行、没有分页条', () => {
    makeView(THREE_SITES);
    enterSite('javdb');
    const text = document.body.textContent || '';
    expect(text).not.toContain('最近同步批次');
    expect(text).not.toContain('开始时间');
    expect(document.querySelector('.sync-batch-row')).toBeNull();
    expect(document.querySelector('.sync-pager')).toBeNull();
  });

  it('换成一小块「最近一次同步」：这一站的时刻 + 云端最近结果', () => {
    makeView(THREE_SITES, {
      lastFailure: { at: NOW - 2 * 60 * 60 * 1000, code: '403', message: '无法连接 Cloud' },
    });
    enterSite('javdb');
    const lines = Array.from(document.querySelectorAll('.sync-summary-line')).map(node => node.textContent);
    expect(lines[0]).toBe('这一站最近一次同步完成于 2 分钟前');
    expect(lines[1]).toContain('云端同步最近一次没成功');
    expect(document.querySelector('.sync-summary-reason')?.textContent).toBe('无法连接 Cloud');
  });

  it('没记过的站点在这一块里说从未同步', () => {
    makeView(THREE_SITES);
    enterSite('javbus');
    const lines = Array.from(document.querySelectorAll('.sync-summary-line')).map(node => node.textContent);
    expect(lines[0]).toBe('这一站从未同步');
    expect(lines[1]).toBe('云端同步没有失败记录');
  });

  it('没有单独动作的站点按钮置灰并写明原因', () => {
    makeView(THREE_SITES);
    const javbusCard = document.querySelector('[data-site-card="javbus"]') as HTMLElement;
    expect(javbusCard.querySelector('[data-sync-action="sync-site"]')).toBeNull();
    const disabled = javbusCard.querySelector('button[disabled]') as HTMLButtonElement;
    expect(disabled.title).toContain('还没有按站点单独拉取现成流程');
  });
});

describe('数据同步页 · 同步只能由人点出来', () => {
  it('打开页面与停留一小时都不会自己发起同步', async () => {
    vi.useFakeTimers();
    try {
      const { calls } = makeView(THREE_SITES);
      vi.advanceTimersByTime(60 * 60 * 1000);
      await Promise.resolve();
      expect(calls.syncAll).toBe(0);
      expect(calls.syncSite).toEqual([]);
      expect(calls.syncContent).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('只有点击「全部立即同步」才发起一次', async () => {
    const { calls } = makeView(THREE_SITES);
    (document.querySelector('[data-sync-action="sync-all"]') as HTMLElement).click();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(calls.syncAll).toBe(1);
  });

  it('点总览卡片上的「立即同步」会转给该站的单独动作，只此一次', async () => {
    const { calls } = makeView(THREE_SITES);
    (document.querySelector('[data-site-card="javdb"] [data-sync-action="sync-site"]') as HTMLElement).click();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(calls.syncSite).toEqual(['javdb']);
    expect(calls.syncAll).toBe(0);
  });

  it('置灰的按钮点了不发起任何动作', async () => {
    const { calls } = makeView(THREE_SITES);
    const disabled = (document.querySelector('[data-site-card="javbus"]') as HTMLElement).querySelector('button[disabled]') as HTMLButtonElement;
    disabled.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(calls.syncSite).toEqual([]);
  });
});
