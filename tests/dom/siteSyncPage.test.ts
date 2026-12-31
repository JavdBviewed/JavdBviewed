/**
 * @file siteSyncPage.test.ts
 * @description 数据同步页渲染：站点卡跟着清单走、时刻只来自记过的那一笔、界面不断言登录态有效
 * @module tests/dom
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SiteSyncView, type SiteSyncActions } from '../../apps/extension/src/apps/dashboard/pages/dataSync/siteSyncView';
import { SyncSettingsPanel } from '../../apps/extension/src/apps/dashboard/pages/dataSync/syncSettingsPanel';
import { DEFAULT_SYNC_SETTINGS_FORM } from '../../apps/extension/src/apps/dashboard/pages/settings/sync/syncSettingsModel';
import { describeSiteSessionFetch } from '../../apps/extension/src/apps/dashboard/pages/dataSync/siteSessionFetch';
import type { SiteSyncEntryInput, SiteSyncModelInput } from '../../apps/extension/src/apps/dashboard/pages/dataSync/siteSyncModel';
import type { SyncRunRecord } from '../../apps/extension/src/platform/storage/syncHistory';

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

function makeView(
  sites: readonly SiteSyncEntryInput[],
  extra: Partial<SiteSyncModelInput> = {},
  history: readonly SyncRunRecord[] = [],
) {
  const calls = {
    syncContent: [] as string[],
    fetchSession: [] as string[],
  };
  const actions: SiteSyncActions = {
    syncContent: async (siteId, row) => { calls.syncContent.push(`${siteId}/${row}`); return '内容已发起'; },
    fetchSession: async siteId => { calls.fetchSession.push(siteId); return `${siteId}：已获取 3 项登录态，并传上云端`; },
    canSyncSite: siteId => siteId !== 'javbus',
    siteRowsHint: () => '把账号里的记录取回来',
    siteActionHint: siteId => (siteId === 'javbus' ? 'JavBus 还没有按站点单独拉取现成流程' : ''),
  };
  const notes: string[] = [];
  const settings = new SyncSettingsPanel({
    readForm: () => ({ ...DEFAULT_SYNC_SETTINGS_FORM }),
    saveForm: async form => form,
  });
  const view = new SiteSyncView({ actions, notify: text => notes.push(text), settings });
  view.render(model(sites, extra), history);
  return { view, calls, notes };
}

/** 左侧点一站：右侧同步区切到这一站。 */
function openSite(siteId: string): void {
  const nav = document.querySelector(`[data-site-card="${siteId}"]`) as HTMLElement | null;
  expect(nav, `找不到 ${siteId} 的站点项`).toBeTruthy();
  nav?.click();
}

/** 右侧显示的站点同步区。 */
function container(): HTMLElement {
  const shell = document.getElementById('sync-site-container') as HTMLElement | null;
  expect(shell, '页面里没有右侧站点同步区').toBeTruthy();
  return shell as HTMLElement;
}

beforeEach(() => {
  document.body.innerHTML = `
    <div class="card sync-page">
      <div id="sync-site-overview" class="sync-view"></div>
    </div>
  `;
});

describe('数据同步页 · Beta 提示', () => {
  it('页面顶部有 Beta 高亮块，说明这一页还在测试中', () => {
    makeView(THREE_SITES);
    const notice = document.querySelector('.sync-beta-notice');
    expect(notice, '缺少 Beta 提示块').toBeTruthy();
    expect(notice?.getAttribute('role')).toBe('note');
    expect(notice?.textContent).toContain('Beta');
    expect(notice?.textContent).toContain('数据同步与多站点融合仍在测试中');
  });
});

describe('数据同步页 · 站点总览', () => {
  it('清单里有几站就画几张卡，标题里的站点数跟着变', () => {
    makeView(THREE_SITES);
    expect(document.querySelectorAll('[data-site-card]')).toHaveLength(3);
    expect(document.querySelector('.sync-sidebar-count')?.textContent).toBe('3 个');

    makeView(THREE_SITES.slice(0, 2));
    expect(document.querySelectorAll('[data-site-card]')).toHaveLength(2);
    expect(document.querySelector('.sync-sidebar-count')?.textContent).toBe('2 个');
  });

  it('站点名用现成的展示名，不显示原始标识', () => {
    makeView(THREE_SITES);
    const names = Array.from(document.querySelectorAll('.sync-site-name')).map(node => node.textContent);
    expect(names).toEqual(['JavDB', 'JavBus', 'StripChat']);
  });

  it('登录态那一行只说本机事实：胶囊写状态，多久写旁边小字，完整时刻放悬停', () => {
    makeView(THREE_SITES);
    const javdbPill = document.querySelector('[data-site-state="javdb"]');
    expect(javdbPill?.textContent).toBe('已存登录态');
    expect(javdbPill?.getAttribute('title')).toContain('本地存有该站登录态 · 到 ');
    expect(javdbPill?.getAttribute('title')).toContain('过期');
    expect(document.querySelector('[data-site-state-aux="javdb"]')?.textContent).toBe('剩 6 天');
    openSite('javbus');
    expect(document.querySelector('[data-site-state="javbus"]')?.textContent).toBe('未存登录态');
    expect(document.querySelector('[data-site-state-aux="javbus"]')).toBeNull();
    openSite('stripchat');
    expect(document.querySelector('[data-site-state="stripchat"]')?.textContent).toBe('不上传登录态');
  });

  it('左列站点项用同一套状态徽标：多久右对齐，没得写就不放', () => {
    makeView(THREE_SITES);
    const javdbState = document.querySelector('[data-site-nav-state="javdb"]');
    expect(javdbState?.textContent).toBe('已存登录态');
    expect(javdbState?.classList.contains('sync-site-nav-state-ready')).toBe(true);
    expect(document.querySelector('[data-site-card="javdb"] .sync-site-nav-when')?.textContent).toBe('剩 6 天');
    expect(document.querySelector('[data-site-card="javdb"]')?.getAttribute('title')).toContain('本地存有该站登录态');
    expect(document.querySelector('[data-site-card="javbus"] .sync-site-nav-when')).toBeNull();
    expect(document.querySelector('[data-site-nav-state="javbus"]')?.textContent).toBe('未存登录态');
    expect(document.querySelector('[data-site-nav-state="stripchat"]')?.textContent).toBe('不上传登录态');
  });

  it('本机存着但已经过期的站点：左列与站点头都写「已过期」并带上过期多久', () => {
    makeView([entry({
      siteId: 'javdb',
      lineLabel: 'JavDB',
      sessionPresence: { checkable: true, present: true, expiresAt: NOW - 45 * 24 * 60 * 60 * 1000 },
    })]);
    const navState = document.querySelector('[data-site-nav-state="javdb"]');
    expect(navState?.textContent).toBe('已过期');
    expect(navState?.classList.contains('sync-site-nav-state-expired')).toBe(true);
    expect(document.querySelector('.sync-site-nav-when')?.textContent).toBe('已过期 45 天');
    expect(document.querySelector('[data-site-state="javdb"]')?.textContent).toBe('已过期');
    expect(document.querySelector('[data-site-state-aux="javdb"]')?.textContent).toBe('已过期 45 天');
    // 过期时刻本身仍在悬停里说得出
    expect(document.querySelector('[data-site-state="javdb"]')?.getAttribute('title')).toContain('过期');
    expect(document.body.textContent || '').not.toContain('重新登录');
  });

  it('登记了名字的站点一律按"会话来自扩展上传"，不给任何站单开"不上传"', () => {
    makeView([entry({ siteId: 'stripchat', hasUploadableSession: true, sessionPresence: null })]);
    expect(document.querySelector('[data-site-state="stripchat"]')?.textContent).toBe('登录态可上云');
    expect(document.querySelector('.sync-site-account')?.textContent).toContain('已上传到云端');
    // 页面里不该再出现"不需要上传"这类按站分流的说法
    expect(document.body.textContent).not.toContain('不需要上传登录态');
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
    openSite('javbus');
    expect(document.querySelector('[data-site-last-sync="javbus"]')?.textContent).toBe('从未同步');
    openSite('stripchat');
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

describe('数据同步页 · 左侧站点栏与右侧同步区', () => {
  it('默认选中第一站，右侧显示它的同步区；点左侧另一站只切右侧', () => {
    makeView(THREE_SITES);
    const shell = container();
    expect(shell.getAttribute('data-open-site')).toBe('javdb');
    expect(document.querySelector('[data-site-card="javdb"]')?.classList.contains('is-active')).toBe(true);
    expect(document.querySelector('[data-site-card="javbus"]')?.classList.contains('is-active')).toBe(false);
    // 页面不再整页切换：左侧站点栏与右侧同步区一直在
    expect(document.getElementById('sync-site-overview')?.hidden).toBe(false);

    openSite('javbus');
    const next = container();
    expect(next.getAttribute('data-open-site')).toBe('javbus');
    expect(document.querySelector('[data-site-card="javdb"]')?.classList.contains('is-active')).toBe(false);
    expect(document.querySelector('[data-site-card="javbus"]')?.classList.contains('is-active')).toBe(true);
    expect(next.querySelector('.sync-site-container-name')?.textContent).toBe('JavBus');
  });

  it('说明句按站点给，取自注入的 siteRowsHint', () => {
    makeView(THREE_SITES);
    expect(container().querySelector('.sync-site-container-hint')?.textContent)
      .toBe('把账号里的记录取回来');
  });

  it('没有单独拉取能力的站：说明句改说"为什么没有"，不去指一枚不存在的按钮', () => {
    makeView(THREE_SITES);
    openSite('javbus');
    const hint = container().querySelector('.sync-site-container-hint')?.textContent ?? '';
    expect(hint).toBe('JavBus 还没有按站点单独拉取现成流程');
    expect(hint, '这一站根本没有那一枚按钮，说明句不许说「这一枚」').not.toContain('这一枚');
  });

  it('左侧每一项是可聚焦的原生按钮，并带 select-site 动作', () => {
    makeView(THREE_SITES);
    const nav = document.querySelector('[data-site-card="javbus"]') as HTMLElement;
    expect(nav.tagName).toBe('BUTTON');
    expect(nav.getAttribute('type')).toBe('button');
    expect(nav.getAttribute('role')).toBe('tab');
    expect(nav.getAttribute('aria-controls')).toBe('sync-site-container');
    expect(nav.getAttribute('data-sync-action')).toBe('select-site');
    expect(nav.getAttribute('aria-selected')).toBe('false');
    nav.click();
    expect(container().getAttribute('data-open-site')).toBe('javbus');
  });

  it('内容清单的条数来自现成统计：演员库与番号库都有真数', () => {
    makeView(THREE_SITES);
    const counts = Array.from(container().querySelectorAll('.sync-row-count')).map(node => node.textContent);
    expect(counts).toContain('1,020 条');
    expect(counts).toContain('17,470 条');
    expect(counts).toContain('全站共用，不分站点');
  });

  it('番号库这一站没有计数来源时，界面不摆一个数上去', () => {
    makeView([entry({ siteId: 'javbus', dataKinds: ['video'], movieCount: null })]);
    const counts = Array.from(container().querySelectorAll('.sync-row-count')).map(node => node.textContent);
    expect(counts).toContain('暂无按站点的计数');
    expect(document.body.textContent || '').not.toContain('17,470');
  });

  it('换站只换右侧内容：站点不同，能同步的行也跟着换', () => {
    makeView(THREE_SITES);
    const rowsBefore = Array.from(container().querySelectorAll('.sync-row')).map(node => node.getAttribute('data-row'));
    expect(rowsBefore).toEqual(['演员库', '番号库', '新作品队列', '增强信息']);

    openSite('javbus');
    expect(container().getAttribute('data-open-site')).toBe('javbus');
    expect(container().querySelector('.sync-site-container-name')?.textContent).toBe('JavBus');
    const rowsAfter = Array.from(container().querySelectorAll('.sync-row')).map(node => node.getAttribute('data-row'));
    // JavBus 没有"增强信息"，内容确实换成了这一站的
    expect(rowsAfter).toEqual(['演员库', '番号库', '新作品队列']);
  });

  it('同步区里不摆批次表与分页：这一块只回答"这一站能同步什么"', () => {
    makeView(THREE_SITES);
    const text = container().textContent || '';
    expect(text).not.toContain('最近同步批次');
    expect(text).not.toContain('开始时间');
    expect(document.querySelector('.sync-batch-row')).toBeNull();
    expect(container().querySelector('.sync-pager')).toBeNull();
  });

  it('没有单独动作的站点：行尾说清没有单独流程，不放灰按钮，也没有站点级同步按钮', () => {
    makeView(THREE_SITES);
    openSite('javbus');
    const actions = container().querySelector('.sync-site-container-actions') as HTMLElement;
    expect(actions.querySelector('[data-sync-action="sync-site"]')).toBeNull();
    expect(actions.querySelector('button[disabled]')).toBeNull();
    expect(actions.querySelector('button')).toBeNull();
    expect(container().querySelectorAll('.sync-row button')).toHaveLength(0);
    expect(container().querySelector('.sync-row[data-row="演员库"] .sync-row-handled')?.textContent)
      .toBe('这一站没有单独的演员同步流程');
    expect(container().querySelector('.sync-row[data-row="番号库"] .sync-row-handled')?.textContent)
      .toBe('这一站没有单独的番号同步流程');
  });

  it('「获取登录态」主按钮在站点头部，底部动作区只留说明文字', () => {
    makeView(THREE_SITES);
    for (const siteId of ['javbus', 'javdb']) {
      openSite(siteId);
      const fetchButton = container().querySelector('.sync-site-head [data-sync-action="fetch-session"]') as HTMLElement | null;
      expect(fetchButton, `${siteId} 站点头部缺「获取登录态」`).toBeTruthy();
      expect(fetchButton?.className).toContain('sync-btn-primary');
      expect(fetchButton?.hasAttribute('disabled')).toBe(false);
      const actions = container().querySelector('.sync-site-container-actions') as HTMLElement;
      expect(actions.querySelectorAll('button')).toHaveLength(0);
      expect(actions.querySelector('.sync-site-actions-note')?.textContent)
        .toBe('登录态没生效时，同步会提示你先去站点登录。');
      expect(container().querySelector('[data-sync-action="sync-site"]')).toBeNull();
    }
  });
});

describe('数据同步页 · 同步只能由人点出来', () => {
  it('打开页面与停留一小时都不会自己发起同步', async () => {
    vi.useFakeTimers();
    try {
      const { calls } = makeView(THREE_SITES);
      vi.advanceTimersByTime(60 * 60 * 1000);
      await Promise.resolve();
      expect(calls.syncContent).toEqual([]);
      // 获取登录态也一样：不开页即取、不定时重试，只有人点才动
      expect(calls.fetchSession).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('数据同步页不再提供云端核对与逐站批量动作，页头只留「同步设置」入口', () => {
    makeView(THREE_SITES);
    expect(document.querySelector('[data-sync-action="sync-all"]')).toBeNull();
    expect(document.querySelector('[data-sync-action="fetch-all"]')).toBeNull();
    const heroActions = document.querySelector('.sync-hero-actions');
    expect(heroActions?.querySelectorAll('button')).toHaveLength(1);
    expect(heroActions?.querySelector('button')?.textContent).toBe('同步设置');
    expect(heroActions?.querySelector('[data-sync-action="open-sync-settings"]')).not.toBeNull();
    expect(document.body.textContent || '').not.toContain('把全部数据与云端核对一遍');
    expect(document.body.textContent || '').not.toContain('逐站取登录态');
  });

  it('JavDB 番号库行的「同步」转给行级动作 syncContent，只此一次', async () => {
    const { calls } = makeView(THREE_SITES);
    const button = container().querySelector('.sync-row[data-row="番号库"] [data-sync-action="sync-content"]') as HTMLElement | null;
    expect(button, 'JavDB 番号库行应有行级同步按钮').toBeTruthy();
    button?.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(calls.syncContent).toEqual(['javdb/番号库']);
  });

  it('行级按钮统一写「同步」，JavBus 不画可用按钮，也没有站点级主按钮', () => {
    makeView(THREE_SITES);
    const javdbButtons = Array.from(container().querySelectorAll('.sync-row [data-sync-action="sync-content"]'));
    expect(javdbButtons.map(node => node.textContent)).toEqual(['同步', '同步']);
    openSite('stripchat');
    expect(container().querySelector('.sync-row[data-row="演员库"] [data-sync-action="sync-content"]')?.textContent)
      .toBe('同步');
    openSite('javbus');
    expect(container().querySelector('.sync-site-container-hint')?.textContent)
      .toBe('JavBus 还没有按站点单独拉取现成流程');
    expect(container().querySelector('button[disabled]')).toBeNull();
    expect(container().querySelector('[data-sync-action="sync-site"]')).toBeNull();
  });

  it('没有单独拉取的站点，点左侧仍能切过去，且不会派发同步动作', async () => {
    const { calls } = makeView(THREE_SITES);
    const card = document.querySelector('[data-site-card="javbus"]') as HTMLElement;
    card.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(calls.syncContent).toEqual([]);
    expect(document.getElementById('sync-site-container')?.getAttribute('data-open-site')).toBe('javbus');
  });
});

describe('数据同步页 · 获取登录态入口不重复', () => {
  it('每一站的同步区都有「获取登录态」，包括没有单独拉取动作的站点', () => {
    makeView(THREE_SITES);
    for (const siteId of ['javdb', 'javbus', 'stripchat']) {
      openSite(siteId);
      const buttons = container().querySelectorAll<HTMLButtonElement>('[data-sync-action="fetch-session"]');
      expect(buttons.length, `${siteId} 应只有一枚获取登录态按钮`).toBe(1);
      for (const button of Array.from(buttons)) {
        expect(button.textContent).toBe('获取登录态');
        // 不置灰：登记没登记要点一下才听得到回话
        expect(button.hasAttribute('disabled')).toBe(false);
        expect(button.getAttribute('data-site')).toBe(siteId);
      }
    }
  });

  it('「获取登录态」在站点头部，点一次就转给 fetchSession', () => {
    const { calls } = makeView(THREE_SITES);
    openSite('javdb');
    const button = container().querySelector('.sync-site-head [data-sync-action="fetch-session"]') as HTMLButtonElement | null;
    expect(button, '站点头部少了「获取登录态」').toBeTruthy();
    button?.click();
    expect(calls.fetchSession).toEqual(['javdb']);
    expect(container().querySelector('.sync-site-container-actions [data-sync-action="fetch-session"]')).toBeNull();
  });

  it('点同步区按钮只取这一站一次，并把结果那句话提示出来', async () => {
    const { calls, notes } = makeView(THREE_SITES);
    openSite('javbus');
    const button = container().querySelector('[data-sync-action="fetch-session"]') as HTMLElement;
    button.click();
    button.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(calls.fetchSession).toEqual(['javbus', 'javbus']);
    expect(notes).toEqual([
      'javbus：已获取 3 项登录态，并传上云端',
      'javbus：已获取 3 项登录态，并传上云端',
    ]);
  });

  it('三种结果的话术各说各话，且都不下有效性结论', () => {
    const seen: string[] = [];
    // 用按钮层的同一份实现取话术：渲染层与按钮层共用一句口径，不许各自另写
    for (const result of [
      { siteId: 'javdb', outcome: 'fetched', cookieCount: 3, host: 'javdb568.com' },
      { siteId: 'javdb', outcome: 'absent' },
      { siteId: 'javdb', outcome: 'unlisted', reconQuestions: [] },
    ] as const) {
      seen.push(describeSiteSessionFetch(result, 'JavDB'));
    }
    expect(new Set(seen).size).toBe(3);
    expect(seen[1]).toContain('请在该站点登录后再获取');
    expect(seen[2]).toContain('还没登记要取哪些登录态');
    for (const text of seen) {
      for (const banned of ['凭据有效', '需要重新登录', '登录已失效', '凭据过期', '有效', '失效']) {
        expect(text).not.toContain(banned);
      }
      expect(text).not.toMatch(/[A-Za-z][A-Za-z0-9_]*=[A-Za-z0-9_-]+/);
    }
  });
});

function run(overrides: Partial<SyncRunRecord>): SyncRunRecord {
  return {
    id: 'r1',
    kind: 'records',
    siteId: 'javdb',
    label: '已观看',
    startedAt: NOW - 10 * 60 * 1000,
    finishedAt: NOW - 9 * 60 * 1000,
    outcome: 'ok',
    message: '已观看同步完成',
    syncedCount: 0,
    skippedCount: 0,
    errorCount: 0,
    progressPercent: 100,
    lastPage: null,
    ...overrides,
  };
}

describe('数据同步页 · 同步记录', () => {
  it('没有记录时只说一句，不摆一张空表', () => {
    makeView(THREE_SITES);
    const block = document.getElementById('sync-history');
    expect(block).toBeTruthy();
    expect(block?.textContent).toContain('还没有同步记录');
    expect(document.querySelectorAll('[data-sync-history]')).toHaveLength(0);
  });

  it('一条记录一行：时刻、来源、状态、条数、耗时都在', () => {
    makeView(THREE_SITES, {}, [
      run({ id: 'a', label: '已观看', startedAt: NOW - 20 * 60 * 1000, finishedAt: NOW - 18 * 60 * 1000, syncedCount: 12, skippedCount: 3 }),
      run({ id: 'b', kind: 'site', siteId: 'stripchat', label: 'StripChat', outcome: 'failed', startedAt: NOW - 5 * 60 * 1000, finishedAt: NOW - 5 * 60 * 1000 + 18_000, message: '采集没成' }),
    ]);
    const rows = Array.from(document.querySelectorAll('[data-sync-history]'));
    expect(rows).toHaveLength(2);
    // 新的在上
    expect(rows[0].getAttribute('data-sync-history')).toBe('b');
    expect(rows[0].textContent).toContain('StripChat');
    expect(rows[0].textContent).toContain('没跑成');
    expect(rows[1].textContent).toContain('跑完了');
    expect(rows[1].textContent).toContain('同步 12 条');
    expect(rows[1].textContent).toContain('跳过 3 条');
    expect(rows[1].textContent).toContain('2 分');
  });

  it('中断的记录说得出停在哪一页', () => {
    makeView(THREE_SITES, {}, [
      run({ id: 'c', outcome: 'cancelled', lastPage: 7, syncedCount: 240 }),
    ]);
    const row = document.querySelector('[data-sync-history="c"]');
    expect(row?.textContent).toContain('中途取消');
    expect(row?.textContent).toContain('停在第 7 页');
  });

  it('记录块不给筛选、不给分页：这一页只回答什么时候、什么状态、进度到哪', () => {
    makeView(THREE_SITES, {}, [run({ id: 'd' })]);
    const block = document.getElementById('sync-history');
    expect(block?.querySelectorAll('select, input, button')).toHaveLength(0);
  });

  it('那一格装不下的原因：格子里是裁短的一句，完整的话挂在这格的悬浮说明上', () => {
    const long = '这一趟跑到一半的时候站点页面突然打不开了，来回重试了三次还是一样，最后没有再往下走';
    makeView(THREE_SITES, {}, [run({ id: 'e', outcome: 'failed', message: long, lastPage: 8 })]);
    const cell = document.querySelector('[data-sync-history="e"] .sync-history-detail');
    const shown = cell?.textContent ?? '';
    const tip = cell?.getAttribute('title') ?? '';
    // 那一格只留一句，裁掉的用省略号表示
    expect(shown).toContain('…');
    expect(shown).toContain('这一趟跑到一半的时候站点页面突然打不开了');
    expect(shown.length).toBeLessThan(tip.length);
    // 完整的那句只有从悬浮说明才读得到
    expect(tip).toBe(`${long} · 停在第 8 页`);
  });

  it('一句话说得完的原因不外加悬浮说明', () => {
    makeView(THREE_SITES, {}, [run({ id: 'f', outcome: 'failed', message: '用户未登录，请先登录 JavDB 账号', lastPage: 3 })]);
    const cell = document.querySelector('[data-sync-history="f"] .sync-history-detail');
    expect(cell?.textContent).toBe('用户未登录，请先登录 JavDB 账号 · 停在第 3 页');
    expect(cell?.hasAttribute('title')).toBe(false);
  });
});
