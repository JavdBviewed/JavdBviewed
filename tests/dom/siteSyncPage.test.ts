/**
 * @file siteSyncPage.test.ts
 * @description 数据同步页渲染：站点卡跟着清单走、没有来源的格子不摆数字、开页不动手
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
  return { sites, autoSync: { enabled: false, intervalMinutes: 0 }, newWorkTotal: null, now: NOW, ...extra };
}

const THREE_SITES = [
  entry({ siteId: 'javdb', dataKinds: ['video', 'newWork', 'enhancedData'], actorCount: 1020, lineLabel: 'JavDB' }),
  entry({ siteId: 'javbus', dataKinds: ['video', 'newWork'], lineLabel: 'JavBus' }),
  entry({ siteId: 'stripchat', registered: true, hasUploadableSession: false, dataKinds: [], actorCount: 8, actorSourceLabel: 'StripChat' }),
];

function makeView(sites: readonly SiteSyncEntryInput[]) {
  const calls = { syncAll: 0, syncSite: [] as string[], syncContent: [] as string[] };
  const actions: SiteSyncActions = {
    syncAll: async () => { calls.syncAll += 1; return '全部同步已发起'; },
    syncSite: async siteId => { calls.syncSite.push(siteId); return `${siteId} 已发起`; },
    syncContent: async (siteId, row) => { calls.syncContent.push(`${siteId}/${row}`); return '内容已发起'; },
    canSyncSite: () => true,
  };
  const notes: string[] = [];
  const view = new SiteSyncView({ actions, notify: text => notes.push(text) });
  view.render(model(sites));
  return { view, calls, notes };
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

  it('三类站点各说各话：可上云、不上传登录态、未登记', () => {
    makeView([
      entry({ siteId: 'javdb', hasUploadableSession: true }),
      entry({ siteId: 'stripchat', hasUploadableSession: false }),
      entry({ siteId: 'whoever', registered: false, hasUploadableSession: false }),
    ]);
    const pills = Array.from(document.querySelectorAll('.sync-pill')).map(node => node.textContent);
    expect(pills).toEqual(['登录态可上云', '登录态不上传', '站点未登记']);
  });

  it('没有同步时刻就不出现"上次同步"这一行', () => {
    makeView(THREE_SITES);
    expect(document.querySelector('.sync-last')).toBeNull();
    expect(document.body.textContent).not.toContain('上次同步');
  });

  it('有真实时刻时才写这一行', () => {
    makeView([entry({ siteId: 'javdb', lastSyncAt: NOW - 2 * 60 * 1000 })]);
    expect(document.querySelector('.sync-last')?.textContent).toBe('上次同步 2 分钟前');
  });

  it('「今天」里三格没有来源就摆占位并写明原因，自动计划一格说真话', () => {
    makeView(THREE_SITES);
    const missing = document.querySelectorAll('[data-missing-source="1"]');
    expect(missing).toHaveLength(3);
    for (const cell of Array.from(missing)) {
      expect(cell.querySelector('.sync-metric-value')?.textContent).toBe('—');
    }
    const auto = Array.from(document.querySelectorAll('.sync-metric'))
      .find(cell => cell.querySelector('.sync-metric-label')?.textContent === '自动计划');
    expect(auto?.querySelector('.sync-metric-value')?.textContent).toBe('无');
    expect(auto?.querySelector('.sync-metric-note')?.textContent).toBe('同步都由你点击触发');
  });

  it('自动计划开着时报真实间隔，不写"无"', () => {
    const sites = [entry({ siteId: 'javdb' })];
    const actions: SiteSyncActions = {
      syncAll: async () => '', syncSite: async () => '', syncContent: async () => '', canSyncSite: () => true,
    };
    const view = new SiteSyncView({ actions, notify: () => {} });
    view.render(model(sites, { autoSync: { enabled: true, intervalMinutes: 30 } }));
    const auto = Array.from(document.querySelectorAll('.sync-metric'))
      .find(cell => cell.querySelector('.sync-metric-label')?.textContent === '自动计划');
    expect(auto?.querySelector('.sync-metric-value')?.textContent).toBe('每 30 分钟一次');
  });

  it('把账号登录与否当成整页开关的老做法不再出现：未登录也照常画出站点卡', () => {
    makeView(THREE_SITES);
    expect(document.getElementById('sync-login-notice')).toBeNull();
    expect(document.body.textContent).not.toContain('需要登录才能使用数据同步功能');
  });
});

describe('数据同步页 · 单站视图', () => {
  it('点「进入该站点」切到单站，点返回切回总览', async () => {
    const { view } = makeView(THREE_SITES);
    const enter = document.querySelector('[data-sync-action="enter"][data-site="javdb"]') as HTMLElement;
    enter.click();
    await Promise.resolve();
    expect(document.getElementById('sync-site-detail')?.hidden).toBe(false);
    expect(document.getElementById('sync-site-overview')?.hidden).toBe(true);
    expect(document.querySelector('.sync-crumb-status')?.textContent).toContain('登录态可上云');

    (document.querySelector('[data-sync-action="back"]') as HTMLElement).click();
    await Promise.resolve();
    expect(document.getElementById('sync-site-overview')?.hidden).toBe(false);
    expect(view).toBeInstanceOf(SiteSyncView);
  });

  it('内容清单的条数只来自现成统计：演员库有数、番号库没有来源就不编', () => {
    makeView(THREE_SITES);
    (document.querySelector('[data-sync-action="enter"][data-site="javdb"]') as HTMLElement).click();
    const counts = Array.from(document.querySelectorAll('.sync-row-count')).map(node => node.textContent);
    expect(counts).toContain('1,020 条');
    expect(counts).toContain('暂无按站点的计数');
    expect(document.body.textContent).not.toContain('17,470');
  });

  it('批次表没有记录来源时不摆假行、不摆假分页', () => {
    makeView(THREE_SITES);
    (document.querySelector('[data-sync-action="enter"][data-site="javdb"]') as HTMLElement).click();
    expect(document.querySelectorAll('[data-row]').length).toBeGreaterThan(0);
    expect(document.body.textContent).toContain('同步批次还没有记录来源');
    expect(document.querySelector('.sync-batch-row')).toBeNull();
    expect(document.querySelector('.sync-pager')).toBeNull();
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

  it('这一站没有单独动作时按钮置灰，点了也不会发起', async () => {
    const actions: SiteSyncActions = {
      syncAll: async () => '',
      syncSite: async () => '不该被调用',
      syncContent: async () => '不该被调用',
      canSyncSite: () => false,
    };
    const view = new SiteSyncView({ actions, notify: () => {} });
    view.render(model([entry({ siteId: 'javbus' })]));
    const button = document.querySelector('[data-site-card="javbus"] [data-sync-action="sync-site"]') as HTMLButtonElement | null;
    expect(button).toBeNull();
    const disabled = document.querySelector('[data-site-card="javbus"] button[disabled]') as HTMLButtonElement | null;
    expect(disabled?.textContent).toBe('立即同步');
  });
});
