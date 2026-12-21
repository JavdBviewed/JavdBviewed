/**
 * @file magnetSourcesSettings.test.ts
 * @description 旧版功能增强设置新增磁力来源读写测试
 * @module dashboard/tabs/settings/enhancement
 */
// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { STATE } from '../../../state';
import { bindEvents } from './binding/enhancementBindEvents';
import { doLoadSettings } from './settings/enhancementLoad';
import { doGetSettings } from './settings/enhancementSettingsSync';

function checkbox(checked = false): HTMLInputElement {
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.checked = checked;
  return input;
}

function createHost(): Record<string, any> {
  return {
    enableTranslation: checkbox(),
    enableContentFilter: checkbox(),
    enableMagnetSearch: checkbox(true),
    enableAnchorOptimization: checkbox(),
    enableListEnhancement: checkbox(),
    enableActorEnhancement: checkbox(),
    enablePasswordHelper: checkbox(),
    enableSuperRanking: checkbox(true),
    passwordShowMethod: document.createElement('select'),
    passwordWaitTime: document.createElement('input'),
    magnetSourceSukebei: checkbox(true),
    magnetSourceBtdig: checkbox(true),
    magnetSourceBtsow: checkbox(true),
    magnetSourceTorrentz2: checkbox(),
    magnetSourceJavbus: checkbox(),
    magnetSourceU9a9: checkbox(),
    magnetSourceSokitty: checkbox(),
    magnetSourceBtsearch: checkbox(),
    magnetAutoSearch: checkbox(),
    magnetSortMode: document.createElement('select'),
    renderFilterRules: () => {},
    mountTranslationConfigIntoVideoBlock: () => {},
    toggleConfigSections: () => {},
    injectMagnetConcurrencyControls: () => {},
    initEnhancementToggles: () => {},
    updateAllToggleStates: () => {},
    bindSubtabLinks: () => {},
    bindOrchestratorControls: () => {},
    switchSubtab: () => {},
    setupVolumeControlStyles: () => {},
    setupAnchorConfigStyles: () => {},
    setupCheckboxGroupStyles: () => {},
    initializeActorEnhancementEvents: () => {},
    setupSubSettingsHoverBehavior: () => {},
  };
}

describe('legacy enhancement magnet source settings', () => {
  it('defaults missing new keys to u9a9/sokitty on and btsearch off', async () => {
    const host = createHost();
    STATE.settings = {
      dataEnhancement: {},
      userExperience: {},
      listEnhancement: {},
      magnetSearch: {
        sources: { sukebei: true, btdig: true, btsow: true, torrentz2: false, javbus: false, custom: [] },
      },
    } as any;

    await doLoadSettings(host);
    expect(host.magnetSourceU9a9.checked).toBe(true);
    expect(host.magnetSourceSokitty.checked).toBe(true);
    expect(host.magnetSourceBtsearch.checked).toBe(false);
  });

  it('loads and saves explicit new source toggles', async () => {
    const host = createHost();
    STATE.settings = {
      dataEnhancement: {},
      userExperience: {},
      listEnhancement: {},
      magnetSearch: {
        sources: {
          sukebei: true,
          btdig: true,
          btsow: true,
          torrentz2: false,
          javbus: false,
          u9a9: false,
          sokitty: false,
          btsearch: true,
          custom: [],
        },
      },
    } as any;

    await doLoadSettings(host);
    expect(host.magnetSourceU9a9.checked).toBe(false);
    expect(host.magnetSourceSokitty.checked).toBe(false);
    expect(host.magnetSourceBtsearch.checked).toBe(true);

    host.magnetSourceU9a9.checked = true;
    host.magnetSourceSokitty.checked = true;
    host.magnetSourceBtsearch.checked = false;
    const settings = doGetSettings(host);
    expect(settings.magnetSearch.sources).toMatchObject({
      u9a9: true,
      sokitty: true,
      btsearch: false,
    });
  });

  it('binds change events for the new source checkboxes', () => {
    const host = { ...createHost(), handleSettingChange: vi.fn() };
    bindEvents(host);

    for (const key of ['magnetSourceU9a9', 'magnetSourceSokitty', 'magnetSourceBtsearch']) {
      const input = host[key] as HTMLInputElement;
      input.checked = !input.checked;
      input.dispatchEvent(new Event('change'));
    }
    expect(host.handleSettingChange).toHaveBeenCalledTimes(3);
  });

  it('renders the three source checkboxes in the legacy template with intended defaults', () => {
    const html = fs.readFileSync(
      path.resolve(process.cwd(), 'apps/extension/src/dashboard/partials/tabs/settings-enhancement.html'),
      'utf8',
    );
    expect(html).toMatch(/id="magnetSourceU9a9"\s+checked/);
    expect(html).toMatch(/id="magnetSourceSokitty"\s+checked/);
    expect(html).toMatch(/id="magnetSourceBtsearch"\s*>/);
    expect(html).toContain('待域名恢复后启用');
  });
});
