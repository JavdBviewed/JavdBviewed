/**
 * @file siteSyncRowButtons.test.ts
 * @description 站点容器里行级按钮的实际渲染：按钮跟着执行者表走，JavDB 演员库/番号库与 StripChat 演员库各有行级入口
 * @module tests/dom
 *
 * 本文件按"屏幕上真有什么"来钉形状：
 *  - 整张卡就是入口：点开卡片行下方那块容器，行列表就在容器里；
 *  - JavDB 演员库行（开关 + 同步）、番号库行各有行级「同步」按钮，分别转给 syncContent 的对应行；
 *  - 新作品队列 / 增强信息两行一个按钮都没有（连灰的都没有），行尾是一句人话；
 *  - StripChat 演员库行有行级「同步」按钮（复用关注采集流程，不再走站点级按钮）；
 *  - JavBus 这类没有现成单独流程的站点不画按钮，行尾写清没有单独流程；
 *  - 不再有站点级「同步」主按钮，也没有灰按钮。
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
  const calls = { syncContent: [] as string[] };
  const actions: SiteSyncActions = {
    syncContent: async (siteId, row) => { calls.syncContent.push(`${siteId}/${row}`); return '已发起'; },
    fetchSession: async () => '',
    canSyncSite: siteId => siteId === 'javdb' || siteId === 'stripchat',
    siteRowsHint: () => '把这一站账号里的记录取回来',
    siteActionHint: siteId => (siteId === 'javbus' ? '这一站同步功能暂不可用' : ''),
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
  it('JavDB：演员库与番号库有行级「同步」，新作品队列与增强信息没有按钮', () => {
    makeView([entry({
      siteId: 'javdb',
      dataKinds: ['video', 'newWork', 'enhancedData'],
      actorCount: 1020,
      movieCount: 17470,
    })]);
    openSite('javdb');

    const rows = Array.from(document.querySelectorAll('.sync-row')).map(node => node.getAttribute('data-row'));
    expect(rows).toEqual(['演员库', '番号库', '新作品队列', '增强信息']);

    expect(rowOf('演员库')?.querySelector('[data-sync-action="sync-content"]')?.textContent).toBe('同步');
    expect(rowOf('番号库')?.querySelector('[data-sync-action="sync-content"]')?.textContent).toBe('同步');
    for (const name of ['新作品队列', '增强信息']) {
      expect(rowOf(name)?.querySelector('button'), `${name} 这一行不该出现任何按钮`).toBeNull();
    }
    expect(document.querySelector('[data-sync-action="sync-site"]')).toBeNull();
  });

  it('演员库的按钮点的就是演员库：转给 syncContent 的是这一行', async () => {
    const { calls } = makeView([entry({ siteId: 'javdb', dataKinds: ['video'], actorCount: 8 })]);
    openSite('javdb');
    (rowOf('演员库')?.querySelector('[data-sync-action="sync-content"]') as HTMLElement).click();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(calls.syncContent).toEqual(['javdb/演员库']);
  });

  it('番号库的按钮点的就是番号库：转给 syncContent 的是这一行', async () => {
    const { calls } = makeView([entry({ siteId: 'javdb', dataKinds: ['video'], movieCount: 20 })]);
    openSite('javdb');
    (rowOf('番号库')?.querySelector('[data-sync-action="sync-content"]') as HTMLElement).click();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(calls.syncContent).toEqual(['javdb/番号库']);
  });

  it('不画按钮的两行，行尾写的是这一项在哪儿做（不是空白，也不是灰按钮）', () => {
    makeView([entry({ siteId: 'javdb', dataKinds: ['video', 'newWork', 'enhancedData'] })]);
    openSite('javdb');
    expect(rowOf('新作品队列')?.querySelector('.sync-row-handled')?.textContent)
      .toBe('去新作品页点「立即检查」，或等后台自动检查');
    expect(rowOf('增强信息')?.querySelector('.sync-row-handled')?.textContent)
      .toBe('开影片页时按番号现取，没有整站拉取');
    for (const name of ['新作品队列', '增强信息']) {
      expect(rowOf(name)?.querySelector('button[disabled]'), `${name} 摆灰按钮等于换个形状继续骗人`).toBeNull();
    }
  });

  it('有按钮的行不重复那句人话（同一行不两头说）', () => {
    makeView([entry({ siteId: 'javdb', dataKinds: ['video'] })]);
    openSite('javdb');
    expect(rowOf('演员库')?.querySelector('.sync-row-handled')).toBeNull();
    expect(rowOf('番号库')?.querySelector('.sync-row-handled')).toBeNull();
  });

  it('StripChat 的演员库行也有行级同步按钮，不挂 JavDB 的演员同步开关', () => {
    makeView([entry({ siteId: 'stripchat', actorCount: 8 })]);
    openSite('stripchat');
    expect(rowOf('演员库')?.querySelector('[data-sync-action="sync-content"]')?.textContent).toBe('同步');
    expect(rowOf('演员库')?.querySelector('.sync-row-handled')).toBeNull();
    expect(rowOf('演员库')?.querySelector('#actorSyncEnabled')).toBeNull();
    expect(document.querySelector('[data-sync-action="sync-site"]')).toBeNull();
  });

  it('JavBus 没有单独执行流程：演员库与番号库不画按钮，行尾写清没有单独流程', () => {
    makeView([entry({ siteId: 'javbus', dataKinds: ['video'], actorCount: 0 })]);
    openSite('javbus');
    expect(rowOf('演员库')?.querySelector('button')).toBeNull();
    expect(rowOf('番号库')?.querySelector('button')).toBeNull();
    expect(rowOf('演员库')?.querySelector('.sync-row-handled')?.textContent)
      .toBe('这一站没有单独的演员同步流程');
    expect(rowOf('番号库')?.querySelector('.sync-row-handled')?.textContent)
      .toBe('这一站没有单独的番号同步流程');
    expect(document.getElementById('sync-site-overview')?.textContent).toContain('这一站同步功能暂不可用');
  });
});
