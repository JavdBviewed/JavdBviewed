/**
 * @file syncSettingsPanel.test.ts
 * @description 数据同步页「同步设置」弹窗：打开/关闭、同步参数展示、校验、显式保存、演员开关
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
} {
  const initial = { ...DEFAULT_SYNC_SETTINGS_FORM, ...form };
  return {
    readForm: () => ({ ...initial }),
    saveForm: vi.fn(async (next: SyncSettingsFormState) => ({ ...next })),
    saveActorEnabled: vi.fn(async (enabled: boolean) => enabled),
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

function openModal(): void {
  (document.querySelector('[data-sync-action="open-sync-settings"]') as HTMLElement).click();
}

function modal(): HTMLElement {
  const element = document.getElementById('sync-settings-modal');
  expect(element, '页面里没有同步设置弹窗').toBeTruthy();
  return element as HTMLElement;
}

beforeEach(() => {
  document.body.innerHTML = `
    <div class="card sync-page">
      <div id="sync-site-overview" class="sync-view"></div>
    </div>
  `;
});

describe('数据同步页 · 同步设置弹窗', () => {
  it('页头「同步设置」按钮打开居中弹窗，关闭按钮 / 取消 / 遮罩 / Esc 都能关闭', () => {
    renderView(makeGateway());
    expect(document.querySelector('[data-sync-action="open-sync-settings"]')?.textContent).toBe('同步设置');
    expect(document.getElementById('sync-settings-modal')).toBeNull();

    openModal();
    const dialog = modal();
    expect(dialog.getAttribute('role')).toBe('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.getAttribute('aria-labelledby')).toBe('sync-settings-title');
    expect(document.getElementById('sync-settings-body')).toBeTruthy();
    // 祖先 .tab-content 有 contain: layout；弹窗层必须挂 body 才能按视口 fixed 居中
    expect(dialog.closest('#sync-site-overview')).toBeNull();
    expect(document.querySelector('.sync-settings-modal-host')?.parentElement).toBe(document.body);

    (dialog.querySelector('.sync-settings-modal-close') as HTMLElement).click();
    expect(document.getElementById('sync-settings-modal')).toBeNull();

    openModal();
    (modal().querySelector('.sync-settings-modal-actions [data-sync-action="close-sync-settings"]') as HTMLElement).click();
    expect(document.getElementById('sync-settings-modal')).toBeNull();

    openModal();
    (document.querySelector('.sync-settings-modal-overlay') as HTMLElement).click();
    expect(document.getElementById('sync-settings-modal')).toBeNull();

    openModal();
    modal().dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    expect(document.getElementById('sync-settings-modal')).toBeNull();

    // 关闭后底层数据同步页仍是原来的选中站点，也没有回到内联卡片
    expect(document.getElementById('sync-site-container')?.getAttribute('data-open-site')).toBe('javdb');
    expect(document.getElementById('sync-settings-card')).toBeNull();
  });

  it('弹窗标题是「同步参数」，直接展示 5 个同步参数，不再有地址折叠组与测试区块', () => {
    renderView(makeGateway({ actorEnabled: true }));
    openModal();

    expect(modal().querySelector('.sync-settings-title')?.textContent).toBe('同步参数');
    const desc = modal().querySelector('.sync-settings-desc')?.textContent ?? '';
    expect(desc).toContain('所有站点共用');
    expect(desc).toContain('请求间隔、批量大小与重试次数');
    expect(desc).not.toContain('想看列表');
    expect(desc).not.toContain('演员库地址');

    for (const id of [
      'dataSyncRequestInterval',
      'dataSyncBatchSize',
      'dataSyncMaxRetries',
      'actorSyncRequestInterval',
      'actorSyncMaxRetries',
    ]) {
      const input = document.getElementById(id);
      expect(input, id).toBeTruthy();
      expect(input?.closest('#sync-settings-body')).toBeTruthy();
    }
    expect(modal().querySelector('[data-sync-settings-group]')).toBeNull();
    expect(document.getElementById('dataSyncWantWatchUrl')).toBeNull();
    expect(document.getElementById('dataSyncWatchedVideosUrl')).toBeNull();
    expect(document.getElementById('actorSyncCollectionUrl')).toBeNull();
    expect(document.getElementById('testActorSyncConnection')).toBeNull();
    expect(document.getElementById('testActorSyncParsing')).toBeNull();
    expect(modal().querySelector('[data-sync-action^="test-"]')).toBeNull();
  });

  it('输入校验错误就地提示且不会保存，改回合法值后才写入存储', async () => {
    const gateway = makeGateway({ actorEnabled: true });
    renderView(gateway);
    openModal();

    const input = document.getElementById('dataSyncRequestInterval') as HTMLInputElement;
    input.value = '0';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById('syncSettingError_requestInterval')?.textContent)
      .toBe('视频同步请求间隔必须在1-60秒之间');

    (modal().querySelector('[data-sync-action="save-sync-settings"]') as HTMLElement).click();
    await flush();
    expect(gateway.saveForm).not.toHaveBeenCalled();
    expect(document.getElementById('sync-settings-feedback')?.textContent)
      .toContain('保存失败：视频同步请求间隔必须在1-60秒之间');
    expect(document.getElementById('sync-settings-modal')).toBeTruthy();

    const validInput = document.getElementById('dataSyncRequestInterval') as HTMLInputElement;
    validInput.value = '5';
    validInput.dispatchEvent(new Event('input', { bubbles: true }));
    expect(validInput.getAttribute('aria-invalid')).toBe('false');
    (modal().querySelector('[data-sync-action="save-sync-settings"]') as HTMLElement).click();
    await flush();
    expect(gateway.saveForm).toHaveBeenCalledTimes(1);
    expect(gateway.saveForm.mock.calls[0][0]).toEqual(expect.objectContaining({ requestInterval: 5 }));
    expect(document.getElementById('sync-settings-feedback')?.textContent).toBe('设置已保存');
    expect(document.querySelector('[data-sync-settings-state]')?.textContent).toBe('已保存');
    expect(document.getElementById('sync-settings-modal')).toBeTruthy();
  });

  it('保存失败时保留草稿并在弹窗内显示错误', async () => {
    const gateway = makeGateway({ actorEnabled: true });
    gateway.saveForm.mockRejectedValueOnce(new Error('存储不可用'));
    renderView(gateway);
    openModal();
    const input = document.getElementById('dataSyncRequestInterval') as HTMLInputElement;
    input.value = '7';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    (modal().querySelector('[data-sync-action="save-sync-settings"]') as HTMLElement).click();
    await flush();
    expect(document.getElementById('sync-settings-feedback')?.textContent).toBe('保存失败：存储不可用');
    expect(document.querySelector('[data-sync-settings-state]')?.textContent).toBe('有未保存的修改');
    expect((document.getElementById('dataSyncRequestInterval') as HTMLInputElement).value).toBe('7');
    expect(document.getElementById('sync-settings-modal')).toBeTruthy();
  });
});

describe('数据同步页 · 演员库行的演员同步开关', () => {
  it('开关挂在 JavDB 演员库行，改动即时保存并回写状态', async () => {
    const gateway = makeGateway({ actorEnabled: false });
    renderView(gateway);
    const toggle = document.getElementById('actorSyncEnabled') as HTMLInputElement;
    expect(toggle).toBeTruthy();
    expect(toggle.checked).toBe(false);

    openModal();
    const actorInterval = document.getElementById('actorSyncRequestInterval') as HTMLInputElement;
    expect(actorInterval.disabled).toBe(true);

    const liveToggle = document.getElementById('actorSyncEnabled') as HTMLInputElement;
    liveToggle.checked = true;
    liveToggle.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    expect(gateway.saveActorEnabled).toHaveBeenCalledWith(true);
    expect((document.getElementById('actorSyncEnabled') as HTMLInputElement).checked).toBe(true);
    expect(document.querySelector('[data-actor-sync-feedback]')?.textContent).toBe('已开启，已保存');
    expect((document.getElementById('actorSyncRequestInterval') as HTMLInputElement).disabled).toBe(false);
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

  it('未开启演员同步时演员相关参数禁用，并提示去演员库行打开开关', () => {
    renderView(makeGateway({ actorEnabled: false }));
    openModal();
    expect((document.getElementById('actorSyncRequestInterval') as HTMLInputElement).disabled).toBe(true);
    expect((document.getElementById('actorSyncMaxRetries') as HTMLInputElement).disabled).toBe(true);
    const hint = modal().querySelector('label[for="actorSyncRequestInterval"] .sync-settings-field-hint')?.textContent
      ?? '';
    expect(hint).toContain('先在 JavDB 的「演员库」一行打开开关');
  });
});
