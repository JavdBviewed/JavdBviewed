/**
 * @file syncSettingsPanel.test.ts
 * @description 数据同步页内嵌「同步设置」面板：展开、折叠、校验、显式保存、演员开关与测试反馈
 * @module tests/dom
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SiteSyncView, type SiteSyncActions } from '../../apps/extension/src/apps/dashboard/pages/dataSync/siteSyncView';
import { SyncSettingsPanel, type SyncSettingsPanelGateway } from '../../apps/extension/src/apps/dashboard/pages/dataSync/syncSettingsPanel';
import { DEFAULT_SYNC_SETTINGS_FORM, type SyncSettingsFormState } from '../../apps/extension/src/apps/dashboard/pages/settings/sync/syncSettingsModel';
import type { SiteSyncModelInput } from '../../apps/extension/src/apps/dashboard/pages/dataSync/siteSyncModel';

const NOW = Date.UTC(2026, 11, 25, 12, 0, 0);

function makeModel(actorCount = 10): SiteSyncModelInput {
  return {
    sites: [
      {
        siteId: 'javdb',
        registered: true,
        dataKinds: ['video'],
        hasUploadableSession: true,
        actorCount,
        movieCount: 20,
        lineLabel: 'JavDB',
      },
    ],
    autoSync: { enabled: false, intervalMinutes: 0 },
    lastFailure: null,
    now: NOW,
  };
}

function makeActions(): SiteSyncActions {
  return {
    syncSite: async () => '已发起',
    syncContent: async () => '已发起',
    fetchSession: async () => '',
    canSyncSite: () => true,
    sitePullHint: () => '把账号里的记录取回来',
    sitePullActionLabel: () => '同步',
    siteActionHint: () => '',
  };
}

function makeGateway(form: Partial<SyncSettingsFormState> = {}): SyncSettingsPanelGateway & {
  saveForm: ReturnType<typeof vi.fn>;
  saveActorEnabled: ReturnType<typeof vi.fn>;
  testConnection: ReturnType<typeof vi.fn>;
  testParsing: ReturnType<typeof vi.fn>;
} {
  const initial = { ...DEFAULT_SYNC_SETTINGS_FORM, ...form };
  return {
    readForm: () => ({ ...initial }),
    saveForm: vi.fn(async (next: SyncSettingsFormState) => ({ ...next })),
    saveActorEnabled: vi.fn(async (enabled: boolean) => enabled),
    testConnection: vi.fn(async () => ({
      tone: 'success' as const,
      message: '连接测试成功！可以访问演员列表页面。',
    })),
    testParsing: vi.fn(async () => ({
      tone: 'info' as const,
      message: '解析测试暂未开放',
    })),
  };
}

function renderView(gateway: SyncSettingsPanelGateway, notify: (text: string) => void = () => {}): void {
  const settings = new SyncSettingsPanel(gateway);
  const view = new SiteSyncView({ actions: makeActions(), notify, settings });
  view.render(makeModel(), []);
}

async function flush(): Promise<void> {
  for (let index = 0; index < 3; index += 1) {
    await new Promise(resolve => setTimeout(resolve, 0));
  }
}

function card(): HTMLElement {
  const element = document.getElementById('sync-settings-card');
  expect(element, '页面里没有同步设置卡片').toBeTruthy();
  return element as HTMLElement;
}

beforeEach(() => {
  document.body.innerHTML = `
    <div class="card sync-page">
      <div id="sync-site-overview" class="sync-view"></div>
    </div>
  `;
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    value: vi.fn(),
    configurable: true,
  });
});

describe('数据同步页 · 同步设置卡片', () => {
  it('页头「同步设置」按钮展开卡片并滚动过来，卡片自身可收起', () => {
    renderView(makeGateway());
    expect(document.querySelector('[data-sync-action="open-sync-settings"]')?.textContent).toBe('同步设置');
    expect(card().querySelector('#sync-settings-body')?.hasAttribute('hidden')).toBe(true);

    (document.querySelector('[data-sync-action="open-sync-settings"]') as HTMLElement).click();
    expect(card().querySelector('#sync-settings-body')?.hasAttribute('hidden')).toBe(false);
    expect(card().querySelector('[data-sync-action="toggle-sync-settings"]')?.getAttribute('aria-expanded')).toBe('true');
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();

    (card().querySelector('[data-sync-action="toggle-sync-settings"]') as HTMLElement).click();
    expect(card().querySelector('#sync-settings-body')?.hasAttribute('hidden')).toBe(true);
  });

  it('高级地址与高级参数默认折叠，点开后能看到旧页的全部字段', () => {
    renderView(makeGateway({ actorEnabled: true }));
    (document.querySelector('[data-sync-action="open-sync-settings"]') as HTMLElement).click();

    const addresses = card().querySelector('#sync-settings-addresses') as HTMLElement;
    const params = card().querySelector('#sync-settings-params') as HTMLElement;
    expect(addresses.hidden).toBe(true);
    expect(params.hidden).toBe(true);

    (card().querySelector('[data-sync-settings-group="addresses"]') as HTMLElement).click();
    expect(addresses.hidden).toBe(false);
    expect(document.getElementById('dataSyncWantWatchUrl')).toBeTruthy();
    expect(document.getElementById('dataSyncWatchedVideosUrl')).toBeTruthy();
    expect(document.getElementById('actorSyncCollectionUrl')).toBeTruthy();

    (card().querySelector('[data-sync-settings-group="params"]') as HTMLElement).click();
    expect(params.hidden).toBe(false);
    for (const id of [
      'dataSyncRequestInterval',
      'dataSyncBatchSize',
      'dataSyncMaxRetries',
      'actorSyncRequestInterval',
      'actorSyncMaxRetries',
    ]) {
      expect(document.getElementById(id), id).toBeTruthy();
    }
  });

  it('输入校验错误就地提示且不会保存，改回合法值后才写入存储', async () => {
    const gateway = makeGateway({ actorEnabled: true });
    renderView(gateway);
    (document.querySelector('[data-sync-action="open-sync-settings"]') as HTMLElement).click();
    (card().querySelector('[data-sync-settings-group="params"]') as HTMLElement).click();

    const input = document.getElementById('dataSyncRequestInterval') as HTMLInputElement;
    input.value = '0';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById('syncSettingError_requestInterval')?.textContent)
      .toBe('视频同步请求间隔必须在1-60秒之间');

    (card().querySelector('[data-sync-action="save-sync-settings"]') as HTMLElement).click();
    await flush();
    expect(gateway.saveForm).not.toHaveBeenCalled();
    expect(document.getElementById('sync-settings-feedback')?.textContent)
      .toContain('保存失败：视频同步请求间隔必须在1-60秒之间');

    const validInput = document.getElementById('dataSyncRequestInterval') as HTMLInputElement;
    validInput.value = '5';
    validInput.dispatchEvent(new Event('input', { bubbles: true }));
    expect(validInput.getAttribute('aria-invalid')).toBe('false');
    (card().querySelector('[data-sync-action="save-sync-settings"]') as HTMLElement).click();
    await flush();
    expect(gateway.saveForm).toHaveBeenCalledTimes(1);
    expect(gateway.saveForm.mock.calls[0][0]).toEqual(expect.objectContaining({ requestInterval: 5 }));
    expect(document.getElementById('sync-settings-feedback')?.textContent).toBe('设置已保存');
    expect(document.querySelector('[data-sync-settings-state]')?.textContent).toBe('已保存');
  });

  it('保存失败时保留草稿并就地显示错误', async () => {
    const gateway = makeGateway({ actorEnabled: true });
    gateway.saveForm.mockRejectedValueOnce(new Error('存储不可用'));
    renderView(gateway);
    (document.querySelector('[data-sync-action="open-sync-settings"]') as HTMLElement).click();
    const input = document.getElementById('dataSyncRequestInterval') as HTMLInputElement;
    input.value = '7';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    (card().querySelector('[data-sync-action="save-sync-settings"]') as HTMLElement).click();
    await flush();
    expect(document.getElementById('sync-settings-feedback')?.textContent).toBe('保存失败：存储不可用');
    expect(document.querySelector('[data-sync-settings-state]')?.textContent).toBe('有未保存的修改');
    expect((document.getElementById('dataSyncRequestInterval') as HTMLInputElement).value).toBe('7');
  });
});

describe('数据同步页 · 演员库行的演员同步开关', () => {
  it('开关挂在 JavDB 演员库行，改动即时保存并回写状态', async () => {
    const gateway = makeGateway({ actorEnabled: false });
    renderView(gateway);
    const toggle = document.getElementById('actorSyncEnabled') as HTMLInputElement;
    expect(toggle).toBeTruthy();
    expect(toggle.checked).toBe(false);

    (document.querySelector('[data-sync-action="open-sync-settings"]') as HTMLElement).click();
    const actorUrl = document.getElementById('actorSyncCollectionUrl') as HTMLInputElement;
    expect(actorUrl.disabled).toBe(true);
    expect(document.getElementById('testActorSyncConnection')?.hasAttribute('disabled')).toBe(true);

    const liveToggle = document.getElementById('actorSyncEnabled') as HTMLInputElement;
    liveToggle.checked = true;
    liveToggle.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    expect(gateway.saveActorEnabled).toHaveBeenCalledWith(true);
    expect((document.getElementById('actorSyncEnabled') as HTMLInputElement).checked).toBe(true);
    expect(document.querySelector('[data-actor-sync-feedback]')?.textContent).toBe('已开启，已保存');
    expect((document.getElementById('actorSyncCollectionUrl') as HTMLInputElement).disabled).toBe(false);
  });

  it('开关保存失败时回退到已保存值并显示错误', async () => {
    const gateway = makeGateway({ actorEnabled: false });
    gateway.saveActorEnabled.mockRejectedValueOnce(new Error('写入失败'));
    renderView(gateway);
    const toggle = document.getElementById('actorSyncEnabled') as HTMLInputElement;
    toggle.checked = true;
    toggle.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    expect((document.getElementById('actorSyncEnabled') as HTMLInputElement).checked).toBe(false);
    expect(document.querySelector('[data-actor-sync-feedback]')?.textContent).toBe('保存失败：写入失败');
  });

  it('测试按钮就地显示结果，未开启演员同步时提示去演员库行打开开关', async () => {
    const gateway = makeGateway({ actorEnabled: true });
    renderView(gateway);
    (document.querySelector('[data-sync-action="open-sync-settings"]') as HTMLElement).click();
    const connection = document.getElementById('testActorSyncConnection') as HTMLButtonElement;
    connection.click();
    await flush();
    expect(gateway.testConnection).toHaveBeenCalledWith(DEFAULT_SYNC_SETTINGS_FORM.actorCollectionUrl);
    expect(document.getElementById('actorSyncTestResults')?.textContent)
      .toBe('连接测试成功！可以访问演员列表页面。');

    const parsing = document.getElementById('testActorSyncParsing') as HTMLButtonElement;
    parsing.click();
    await flush();
    expect(gateway.testParsing).toHaveBeenCalledTimes(1);
    expect(document.getElementById('actorSyncTestResults')?.textContent).toBe('解析测试暂未开放');
  });

  it('未开启演员同步时测试区提示去哪里打开开关', () => {
    renderView(makeGateway({ actorEnabled: false }));
    (document.querySelector('[data-sync-action="open-sync-settings"]') as HTMLElement).click();
    expect(document.querySelector('.sync-settings-tests-hint')?.textContent)
      .toContain('先在 JavDB 的「演员库」一行打开开关');
    expect(document.getElementById('testActorSyncConnection')?.hasAttribute('disabled')).toBe(true);
    expect(document.getElementById('testActorSyncParsing')?.hasAttribute('disabled')).toBe(true);
  });
});
