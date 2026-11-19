/**
 * @vitest-environment jsdom
 * @file OrchestratorPageView.test.tsx
 * @description 调度中心页面化 React 壳：挂载/卸载搬迁时序、三档视图、危险两步确认、导出诊断下拉
 * @module apps/dashboard/pages/settings/enhancement
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrchestratorPageView } from './OrchestratorPageView';

const bridge = vi.hoisted(() => ({
  enterOrchestratorInlineView: vi.fn(() => ({ ok: true })),
  exitOrchestratorInlineView: vi.fn(),
  applyOrchestratorSegMode: vi.fn(),
}));
const actions = vi.hoisted(() => ({
  openEnhancementOrchestrator: vi.fn(async () => {}),
  closeEnhancementOrchestratorView: vi.fn(async () => {}),
  refreshEnhancementOrchestratorNow: vi.fn(async () => {}),
  stopAllOrchestratorTasks: vi.fn(async () => {}),
  clearOrchestratorGlobalState: vi.fn(async () => {}),
  copyOrchestratorPhasesText: vi.fn(async () => {}),
  copyOrchestratorTimelineText: vi.fn(async () => {}),
  exportOrchestrationDiagnostics: vi.fn(async () => ({ ok: true })),
}));

vi.mock('./orchestratorViewBridge', () => bridge);
vi.mock('./enhancementSettingsActions', () => actions);

let root: Root | null = null;
let container: HTMLElement;

function mountView() {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(createElement(OrchestratorPageView));
  });
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  bridge.enterOrchestratorInlineView.mockReturnValue({ ok: true });
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  vi.useRealTimers();
});

describe('挂载时序', () => {
  it('进入视图：搬迁宿主 → 桥接启动 → 应用默认 DAG 分段', async () => {
    mountView();
    const host = container.querySelector('#orchestratorViewHost') as HTMLElement;
    expect(bridge.enterOrchestratorInlineView).toHaveBeenCalledWith(host);
    await flush();
    expect(actions.openEnhancementOrchestrator).toHaveBeenCalledTimes(1);
    expect(bridge.applyOrchestratorSegMode).toHaveBeenCalledWith('dag');
  });

  it('骨架缺失：展示错误文案，不启动桥接', async () => {
    bridge.enterOrchestratorInlineView.mockReturnValue({ ok: false, reason: 'modal-missing' });
    mountView();
    await flush();
    expect(actions.openEnhancementOrchestrator).not.toHaveBeenCalled();
    const err = container.querySelector('[data-enh-orch-error]');
    expect(err?.textContent).toContain('编排骨架容器');
  });

  it('退出视图：关弹窗桥接 + 搬回骨架', async () => {
    mountView();
    await flush();
    act(() => root?.unmount());
    root = null;
    expect(actions.closeEnhancementOrchestratorView).toHaveBeenCalledTimes(1);
    // 11-19 时序修：exit 由主 cleanup + 救援 effect 兜底各调一次（桥接幂等，设计为双保险）
    expect(bridge.exitOrchestratorInlineView).toHaveBeenCalledTimes(2);
  });
});

describe('视图分段与刷新', () => {
  it('切换三档写入真 select 通道（经 applyOrchestratorSegMode）', async () => {
    mountView();
    await flush();
    const globalBtn = container.querySelector('[data-enh-orch-seg="global"]') as HTMLButtonElement;
    act(() => globalBtn.click());
    expect(bridge.applyOrchestratorSegMode).toHaveBeenCalledWith('global');
    expect(globalBtn.getAttribute('aria-checked')).toBe('true');
    const timelineBtn = container.querySelector('[data-enh-orch-seg="timeline"]') as HTMLButtonElement;
    act(() => timelineBtn.click());
    expect(bridge.applyOrchestratorSegMode).toHaveBeenCalledWith('timeline');
  });

  it('手动刷新调用桥接即时刷新，tooltip 反映真实自动更新间隔（5 秒）', async () => {
    mountView();
    await flush();
    const refreshBtn = container.querySelector('[data-enh-orch-refresh]') as HTMLButtonElement;
    expect(refreshBtn.title).toContain('5 秒');
    act(() => refreshBtn.click());
    await flush();
    expect(actions.refreshEnhancementOrchestratorNow).toHaveBeenCalledTimes(1);
  });
});

describe('危险操作两步确认', () => {
  it('第一次点击不执行、进入确认态；第二次点击才调用；4 秒超时回退', async () => {
    mountView();
    await flush();
    const stopBtn = container.querySelector('[data-enh-orch-danger="stop-all"]') as HTMLButtonElement;
    act(() => stopBtn.click());
    expect(actions.stopAllOrchestratorTasks).not.toHaveBeenCalled();
    expect(stopBtn.getAttribute('data-enh-orch-armed')).toBe('1');
    expect(stopBtn.textContent).toContain('确认');

    act(() => {
      vi.advanceTimersByTime(4100);
    });
    await flush();
    expect(stopBtn.getAttribute('data-enh-orch-armed')).not.toBe('1');

    act(() => stopBtn.click());
    act(() => stopBtn.click());
    await flush();
    expect(actions.stopAllOrchestratorTasks).toHaveBeenCalledTimes(1);
  });

  it('清空全局同样两步确认后才调用', async () => {
    mountView();
    await flush();
    const clearBtn = container.querySelector('[data-enh-orch-danger="clear-global"]') as HTMLButtonElement;
    act(() => clearBtn.click());
    expect(actions.clearOrchestratorGlobalState).not.toHaveBeenCalled();
    act(() => clearBtn.click());
    await flush();
    expect(actions.clearOrchestratorGlobalState).toHaveBeenCalledTimes(1);
  });
});

describe('导出诊断下拉', () => {
  it('展开后三项：复制任务清单 / 复制时间线 / 导出诊断包', async () => {
    mountView();
    await flush();
    const toggle = container.querySelector('[data-enh-orch-export-toggle]') as HTMLButtonElement;
    expect(container.querySelector('[data-enh-orch-export-item]')).toBe(null);
    act(() => toggle.click());
    const items = container.querySelectorAll('[data-enh-orch-export-item]');
    expect(items.length).toBe(3);
    act(() => (items[0] as HTMLButtonElement).click());
    expect(actions.copyOrchestratorPhasesText).toHaveBeenCalledTimes(1);
    act(() => toggle.click());
    act(() => (container.querySelectorAll('[data-enh-orch-export-item]')[2] as HTMLButtonElement).click());
    await flush();
    expect(actions.exportOrchestrationDiagnostics).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-enh-orch-export-item]')).toBe(null);
  });

  it('禁止原生 confirm/alert/prompt 弹窗（两步确认替代）', async () => {
    mountView();
    await flush();
    expect(container.innerHTML).not.toContain('window.confirm');
  });
});
