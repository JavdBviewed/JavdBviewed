/**
 * @vitest-environment jsdom
 * @file EnhancementSettingsPage.back.integration.test.tsx
 * @description 返回按钮真链路集成回归（11-19 遮盖复核追加）：不 mock OrchestratorPageView/actions，
 * 真实骨架 loadPartial 注入 + 真实桥接 enter/exit + fake 遗留 bridge 仅替换 dynamic import 末端。
 * 锁三件事：①点击返回视图真切且 modal 搬回 home 存活（防 React 删除时序吞掉骨架）
 * ②退出后重入骨架复用无冲突 ③openEnhancementOrchestrator 运行时报错不破坏返回能力。
 * 背景：首笔 mock 版 back.test 未覆盖桥接链，真机失效需实测该层。
 * @module apps/dashboard/pages/settings/enhancement
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ENHANCEMENT_SETTINGS_FORM } from './enhancementSettingsModel';
import { ORCHESTRATOR_HOME_ID, ORCHESTRATOR_INLINE_CLASS } from './orchestratorViewBridge';

const modalHtml = readFileSync(
  resolve(__dirname, '../../../../../dashboard/partials/modals/dashboard-modals.html'),
  'utf8',
);

const harness = vi.hoisted(() => {
  const calls = { open: 0, close: 0, refresh: 0 };
  const state = { failOpen: false, loaderHtml: '' };
  const fakeBridge: Record<string, unknown> = {
    openOrchestratorModal: async () => {
      calls.open += 1;
      if (state.failOpen) throw new Error('legacy open boom');
      const modal = document.getElementById('orchestratorModal');
      modal?.classList.remove('hidden');
      modal?.classList.add('visible');
    },
    closeOrchestratorModal: () => {
      calls.close += 1;
      const modal = document.getElementById('orchestratorModal');
      modal?.classList.remove('visible');
      modal?.classList.add('hidden');
    },
    refreshOrchestratorState: async () => {
      calls.refresh += 1;
    },
    renderOrchestratorTimeline: () => {},
    startOrchestratorAutoRefresh: () => {},
    unsubscribeOrchestratorEvents: () => {},
    stopAllTaskDetails: async () => {},
    clearGlobalTaskState: async () => {},
    copyPhasesText: async () => {},
    copyTimelineText: async () => {},
  };
  return { calls, state, fakeBridge };
});

// 真实桥接链：partialsLoader 喂真骨架；actions 用真实实现（importActual），仅桩掉存储读取面
vi.mock('../../../../../dashboard/loaders/partialsLoader', () => ({
  loadPartial: async () => harness.state.loaderHtml,
}));
vi.mock('../../../../../dashboard/tabs/settings/enhancement', () => ({
  getEnhancementSettings: async () => harness.fakeBridge,
}));
vi.mock('../../../../../dashboard/tabs/settings/enhancement/taskDetails/taskDetailsController', () => ({
  TaskDetailsController: class {
    init() {}
    destroy() {}
  },
}));
vi.mock('./enhancementSettingsActions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./enhancementSettingsActions')>();
  return {
    ...actual,
    loadEnhancementSettingsForm: vi.fn(async () => DEFAULT_ENHANCEMENT_SETTINGS_FORM),
    loadLastAppliedActorTags: vi.fn(async () => [] as string[]),
    persistEnhancementForm: vi.fn(async () => ({ ok: true })),
    readAiSelectedModelLabel: vi.fn(async () => ''),
    clearLastAppliedActorTags: vi.fn(async () => {}),
    toast: vi.fn(),
  };
});
vi.mock('./settingsChangeLog', () => ({
  appendSettingsChangeLog: vi.fn(async () => []),
  readSettingsChangeLog: vi.fn(async () => []),
  clearSettingsChangeLog: vi.fn(async () => {}),
}));
vi.mock('../shared/settingsPersist', () => ({
  useDebouncedSettingsSave: () => ({ scheduleSave: vi.fn() }),
}));
vi.mock('./ListTab', () => ({ ListTab: () => createElement('div') }));
vi.mock('./VideoTab', () => ({ VideoTab: () => createElement('div') }));
vi.mock('./ActorTab', () => ({ ActorTab: () => createElement('div') }));
vi.mock('./OtherTab', () => ({ OtherTab: () => createElement('div') }));

import { EnhancementSettingsPage } from './EnhancementSettingsPage';

let root: Root | null = null;
let container: HTMLElement;

async function flush(times = 8) {
  for (let i = 0; i < times; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

function modal(): HTMLElement | null {
  return document.getElementById('orchestratorModal');
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  harness.calls.open = 0;
  harness.calls.close = 0;
  harness.calls.refresh = 0;
  harness.state.failOpen = false;
  harness.state.loaderHtml = modalHtml;
  window.location.hash = '#tab-settings/enhancement-settings/orchestrator';
  document.body.innerHTML = `<div id="${ORCHESTRATOR_HOME_ID}"></div>`;
  container = document.createElement('div');
  container.id = 'enhancement-settings';
  container.className = 'enhancement-settings-react';
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  window.location.hash = '';
});

function click(el: HTMLElement) {
  act(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
}

describe('调度中心返回按钮真链路集成', () => {
  it('深链直达：骨架自愈入宿主，open 桥接被触达', async () => {
    act(() => {
      root!.render(createElement(EnhancementSettingsPage));
    });
    await flush();
    const host = document.getElementById('orchestratorViewHost');
    expect(host).not.toBeNull();
    expect(modal()).not.toBeNull();
    expect(host!.contains(modal()!)).toBe(true);
    expect(modal()!.classList.contains(ORCHESTRATOR_INLINE_CLASS)).toBe(true);
    expect(harness.calls.open).toBe(1);
  });

  it('点击返回：视图真切 cards，modal 搬回 home 存活且不再带页面态 class', async () => {
    act(() => {
      root!.render(createElement(EnhancementSettingsPage));
    });
    await flush();
    const back = document.getElementById('backFromOrchestratorBtn');
    expect(back).not.toBeNull();
    click(back!);
    await flush();
    // 视图切回：调度壳消失、功能舞台出现
    expect(document.getElementById('enhancementOrchestratorView')).toBeNull();
    expect(document.querySelector('[data-enh-v4="stage"]')).not.toBeNull();
    // 骨架存活于 home（React 删除时序不得吞掉 modal）——吞骨架=重入/后续交互坏死的根因候选
    const m = modal();
    expect(m, 'React 卸载后 modal 骨架必须仍在 document').not.toBeNull();
    expect(m!.parentElement?.id).toBe(ORCHESTRATOR_HOME_ID);
    expect(m!.classList.contains(ORCHESTRATOR_INLINE_CLASS)).toBe(false);
    expect(m!.classList.contains('visible')).toBe(false);
    expect(m!.classList.contains('hidden')).toBe(true);
    expect(harness.calls.close).toBe(1);
    // URL 显式导航离开 orchestrator
    expect(window.location.hash).not.toContain('orchestrator');
    expect(window.location.hash).toContain('enhancement-settings/enh-');
  });

  it('删除事件序列：modal 被宿主摘出 document 后必须同拍救回 home（不得悬空丢弃）', async () => {
    const removals: string[] = [];
    const additions: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        record.removedNodes.forEach((n) => {
          if (n instanceof HTMLElement && (n.id === 'orchestratorModal' || n.querySelector?.('#orchestratorModal'))) {
            removals.push(n.id || 'subtree');
          }
        });
        record.addedNodes.forEach((n) => {
          if (n instanceof HTMLElement && n.id === 'orchestratorModal') additions.push('modal');
        });
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    act(() => {
      root!.render(createElement(EnhancementSettingsPage));
    });
    await flush();
    click(document.getElementById('backFromOrchestratorBtn')!);
    await flush();
    observer.takeRecords();
    observer.disconnect();
    expect(removals.length, '应观测到 modal 随宿主被摘出').toBeGreaterThan(0);
    expect(additions.length, '被摘出后必须被救回挂回 document').toBeGreaterThan(0);
    expect(modal()!.parentElement?.id).toBe(ORCHESTRATOR_HOME_ID);
  });

  it('返回后重入：调度中心按钮再次进入，骨架复用回宿主，再返回再次干净退出', async () => {
    act(() => {
      root!.render(createElement(EnhancementSettingsPage));
    });
    await flush();
    click(document.getElementById('backFromOrchestratorBtn')!);
    await flush();
    const enter = document.getElementById('showOrchestratorBtn');
    expect(enter).not.toBeNull();
    click(enter!);
    await flush();
    const host = document.getElementById('orchestratorViewHost')!;
    expect(host.contains(modal()!)).toBe(true);
    expect(document.getElementById('backFromOrchestratorBtn')).not.toBeNull();
    click(document.getElementById('backFromOrchestratorBtn')!);
    await flush();
    expect(modal()!.parentElement?.id).toBe(ORCHESTRATOR_HOME_ID);
    expect(document.querySelectorAll('[id="orchestratorModal"]')).toHaveLength(1);
  });

  it('openEnhancementOrchestrator 抛错不破坏返回能力（UI 仍在，点击仍切视图）', async () => {
    harness.state.failOpen = true;
    act(() => {
      root!.render(createElement(EnhancementSettingsPage));
    });
    await flush();
    const back = document.getElementById('backFromOrchestratorBtn');
    expect(back).not.toBeNull();
    click(back!);
    await flush();
    expect(document.getElementById('enhancementOrchestratorView')).toBeNull();
    expect(document.querySelector('[data-enh-v4="stage"]')).not.toBeNull();
    expect(modal()).not.toBeNull();
    harness.state.failOpen = false;
  });
});
