/**
 * @file siteSyncRowButtons.test.ts
 * @description 站点容器里行级按钮的实际渲染：只有演员库这一行有按钮，其余三行改说这一项在哪儿做
 * @module tests/dom
 *
 * 12-08 之前每一行都画一枚「同步」，而 `syncContent` 无论点哪一行都派发站点级那一趟
 * （JavDB 站点级 = `{type:'all'}` = 已观看 + 想看）。本文件按"屏幕上真有什么"来钉修完的形状：
 *  - 整张卡就是入口：点开卡片行下方那块容器，行列表就在容器里；
 *  - 演员库行有一枚能点的按钮，点它转给 `syncContent('javdb','演员库')`；
 *  - 番号库 / 新作品队列 / 增强信息三行一个按钮都没有（连灰的都没有），行尾是一句人话；
 *  - 换成没有单独拉取流程的站点（JavBus），演员库行也跟着不画按钮——按钮跟着执行者走，不跟着行名走。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SiteSyncView, type SiteSyncActions } from '../../apps/extension/src/apps/dashboard/pages/dataSync/siteSyncView';
import { SyncSettingsPanel } from '../../apps/extension/src/apps/dashboard/pages/dataSync/syncSettingsPanel';
import { DEFAULT_SYNC_SETTINGS_FORM } from '../../apps/extension/src/apps/dashboard/pages/settings/sync/syncSettingsModel';
import type { SiteSyncEntryInput, SiteSyncModelInput } from '../../apps/extension/src/apps/dashboard/pages/dataSync/siteSyncModel';

const NOW = Date.UTC(2026, 11, 8, 12, 0, 0);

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

function makeView(sites: readonly SiteSyncEntryInput[]) {
  const calls = { syncContent: [] as string[], syncSite: [] as string[] };
  const actions: SiteSyncActions = {
    syncSite: async siteId => { calls.syncSite.push(siteId); return '已发起'; },
    syncContent: async (siteId, row) => { calls.syncContent.push(`${siteId}/${row}`); return '已发起'; },
    fetchSession: async () => '',
    canSyncSite: siteId => siteId === 'javdb' || siteId === 'stripchat',
    sitePullHint: () => '把这一站账号里的记录取回来',

    sitePullActionLabel: () => '同步',
    siteActionHint: () => '',
  };
  const model: SiteSyncModelInput = {
    sites,
    autoSync: { enabled: false, intervalMinutes: 0 },
    lastFailure: null,
    now: NOW,
  };
  const settings = new SyncSettingsPanel({
    readForm: () => ({ ...DEFAULT_SYNC_SETTINGS_FORM }),
    saveForm: async form => form,
    saveActorEnabled: async enabled => enabled,
    testConnection: async () => ({ tone: 'success', message: '连接测试成功！可以访问演员列表页面。' }),
    testParsing: async () => ({ tone: 'info', message: '解析测试暂未开放' }),
  });
  const view = new SiteSyncView({ actions, notify: () => {}, settings });
  view.render(model, []);
  return { view, calls };
}

function rowOf(name: string): Element | null {
  return document.querySelector(`.sync-row[data-row="${name}"]`);
}

/** 点整张站点卡，展开这一站的容器（行列表在容器里）。 */
function openSite(siteId: string): void {
  (document.querySelector(`[data-site-card="${siteId}"]`) as HTMLElement).click();
}

beforeEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = `
    <div class="card sync-page">
      <div id="sync-site-overview" class="sync-view"></div>
    </div>
  `;
});

describe('站点容器 · 行级按钮只跟着真执行者走', () => {
  it('JavDB：只有演员库这一行有按钮，其余三行一个按钮都没有', () => {
    makeView([entry({
      siteId: 'javdb',
      dataKinds: ['video', 'newWork', 'enhancedData'],
      actorCount: 1020,
      movieCount: 17470,
    })]);
    openSite('javdb');

    const rows = Array.from(document.querySelectorAll('.sync-row')).map(node => node.getAttribute('data-row'));
    expect(rows).toEqual(['演员库', '番号库', '新作品队列', '增强信息']);

    expect(rowOf('演员库')?.querySelector('[data-sync-action="sync-content"]')).not.toBeNull();
    for (const name of ['番号库', '新作品队列', '增强信息']) {
      expect(rowOf(name)?.querySelector('button'), `${name} 这一行不该出现任何按钮`).toBeNull();
    }
  });

  it('演员库的按钮点的就是演员库：转给 syncContent 的是这一行，不是站点级', async () => {
    const { calls } = makeView([entry({ siteId: 'javdb', dataKinds: ['video'], actorCount: 8 })]);
    openSite('javdb');
    (rowOf('演员库')?.querySelector('[data-sync-action="sync-content"]') as HTMLElement).click();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(calls.syncContent).toEqual(['javdb/演员库']);
    // 行级按钮不许顺手把站点级那一趟也发起
    expect(calls.syncSite).toEqual([]);
  });

  it('不画按钮的三行，行尾写的是这一项在哪儿做（不是空白，也不是灰按钮）', () => {
    makeView([entry({ siteId: 'javdb', dataKinds: ['video', 'newWork', 'enhancedData'] })]);
    openSite('javdb');
    expect(rowOf('番号库')?.querySelector('.sync-row-handled')?.textContent)
      .toBe('跟着上面那一次一起处理');
    expect(rowOf('新作品队列')?.querySelector('.sync-row-handled')?.textContent)
      .toBe('去新作品页点「立即检查」，或等后台自动检查');
    expect(rowOf('增强信息')?.querySelector('.sync-row-handled')?.textContent)
      .toBe('开影片页时按番号现取，没有整站拉取');
    for (const name of ['番号库', '新作品队列', '增强信息']) {
      expect(rowOf(name)?.querySelector('button[disabled]'), `${name} 摆灰按钮等于换个形状继续骗人`).toBeNull();
    }
  });

  it('有按钮的那一行不重复那句人话（同一行不两头说）', () => {
    makeView([entry({ siteId: 'javdb', dataKinds: ['video'] })]);
    openSite('javdb');
    expect(rowOf('演员库')?.querySelector('.sync-row-handled')).toBeNull();
  });

  it('换成没有单独拉取流程的站点，演员库行也不画按钮', () => {
    // StripChat 的演员来自卡片上那一趟，行级没有第二条流程；JavBus 更是整站都没有单独拉取
    makeView([
      entry({ siteId: 'stripchat', actorCount: 8 }),
      entry({ siteId: 'javbus', dataKinds: ['video'], actorCount: 0 }),
    ]);
    openSite('stripchat');
    expect(rowOf('演员库')?.querySelector('button')).toBeNull();
    expect(rowOf('演员库')?.querySelector('.sync-row-handled')?.textContent)
      .toBe('跟着上面那一次一起处理');

    // 整站没有接入同步的站点：上面没有那枚按钮，行尾不能再说「跟着上面」。
    openSite('javbus');
    expect(rowOf('演员库')?.querySelector('.sync-row-handled')?.textContent).toBe('暂不可用');
    expect(rowOf('番号库')?.querySelector('.sync-row-handled')?.textContent).toBe('暂不可用');
    expect(document.getElementById('sync-site-overview')?.textContent).toContain('这一站同步功能暂不可用');
  });
});
