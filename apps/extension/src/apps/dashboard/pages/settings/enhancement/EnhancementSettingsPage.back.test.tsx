/**
 * @vitest-environment jsdom
 * @file EnhancementSettingsPage.back.test.tsx
 * @description 返回按钮回归（11-19 追加小修）：深链直达 #.../orchestrator（history 无上一页，长度 1 场景）
 * 进入调度中心后，「← 返回增强设置」点击必须走显式导航（React view 态 + URL 锚点回写），
 * 不依赖 history.back；真机失效根因属遮盖层抢点击（见 orchestrator 内嵌覆盖修复），本测锁行为契约。
 * @module apps/dashboard/pages/settings/enhancement
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ENHANCEMENT_SETTINGS_FORM } from './enhancementSettingsModel';

const actions = vi.hoisted(() => ({
  loadEnhancementSettingsForm: vi.fn(async () => DEFAULT_ENHANCEMENT_SETTINGS_FORM),
  loadLastAppliedActorTags: vi.fn(async () => [] as string[]),
  persistEnhancementForm: vi.fn(async () => ({ ok: true } as { ok: boolean; error?: string })),
  readAiSelectedModelLabel: vi.fn(async () => ''),
  clearLastAppliedActorTags: vi.fn(async () => {}),
  toast: vi.fn(),
  openEnhancementOrchestrator: vi.fn(async () => {}),
  closeEnhancementOrchestratorView: vi.fn(async () => {}),
}));

vi.mock('./enhancementSettingsActions', () => ({
  ...actions,
  refreshEnhancementOrchestratorNow: vi.fn(async () => {}),
  stopAllOrchestratorTasks: vi.fn(async () => {}),
  clearOrchestratorGlobalState: vi.fn(async () => {}),
  copyOrchestratorPhasesText: vi.fn(async () => {}),
  copyOrchestratorTimelineText: vi.fn(async () => {}),
  exportOrchestrationDiagnostics: vi.fn(async () => ({ ok: true })),
}));
vi.mock('./settingsChangeLog', () => ({
  appendSettingsChangeLog: vi.fn(async () => []),
  readSettingsChangeLog: vi.fn(async () => []),
  clearSettingsChangeLog: vi.fn(async () => {}),
}));
vi.mock('../shared/settingsPersist', () => ({
  useDebouncedSettingsSave: () => ({ scheduleSave: vi.fn() }),
}));
vi.mock('./OrchestratorPageView', () => ({
  OrchestratorPageView: () => createElement('div', { id: 'orch-view-probe' }),
}));
vi.mock('./ListTab', () => ({ ListTab: () => createElement('div') }));
vi.mock('./VideoTab', () => ({ VideoTab: () => createElement('div') }));
vi.mock('./ActorTab', () => ({ ActorTab: () => createElement('div') }));
vi.mock('./OtherTab', () => ({ OtherTab: () => createElement('div') }));

import { EnhancementSettingsPage } from './EnhancementSettingsPage';

let root: Root | null = null;
let container: HTMLElement;

async function flush(times = 4) {
  for (let i = 0; i < times; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  window.location.hash = '#tab-settings/enhancement-settings/orchestrator';
  container = document.createElement('div');
  container.className = 'enhancement-settings-react';
  container.id = 'enhancement-settings';
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  window.location.hash = '';
});

describe('调度中心返回按钮（显式导航契约）', () => {
  it('深链直达 orchestrator 时渲染调度中心视图与返回按钮', async () => {
    act(() => {
      root!.render(createElement(EnhancementSettingsPage));
    });
    await flush();
    expect(document.getElementById('orch-view-probe')).not.toBeNull();
    const back = document.getElementById('backFromOrchestratorBtn');
    expect(back).not.toBeNull();
    expect(back!.textContent).toContain('返回增强设置');
  });

  it('点击返回切回 cards 视图并回写功能锚点（history.length 不变，不依赖 back）', async () => {
    act(() => {
      root!.render(createElement(EnhancementSettingsPage));
    });
    await flush();
    const back = document.getElementById('backFromOrchestratorBtn');
    expect(back).not.toBeNull();
    const lenBefore = window.history.length;
    const replaceSpy = vi.spyOn(window.history, 'replaceState');
    act(() => {
      back!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    await flush();
    // 视图切回 cards：调度壳消失，功能舞台出现
    expect(document.getElementById('orch-view-probe')).toBeNull();
    expect(document.querySelector('[data-enh-v4="stage"]')).not.toBeNull();
    // URL 显式导航：锚点离开 orchestrator，落到 enh-<slug> 功能锚
    expect(window.location.hash).not.toContain('orchestrator');
    expect(window.location.hash).toContain('enhancement-settings/enh-');
    // 未调用 history.back/go（显式导航语义）：replaceState 长度不变
    expect(window.history.length).toBe(lenBefore);
    expect(replaceSpy).toHaveBeenCalled();
    replaceSpy.mockRestore();
  });
});
