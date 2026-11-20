/**
 * @file aiSettingsPageLoadGate.dom.test.tsx
 * @description AISettingsPage 加载门控修复回归：骨架先渲染、配置读取 3s 超时降级、模型列表 15s 展示级超时不 gate 表单
 * @module tests/dom
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  loadAiSettingsFromService: vi.fn(),
  loadAiModelsCached: vi.fn(),
  refreshAiModels: vi.fn(),
}));

vi.mock('../../apps/extension/src/apps/dashboard/pages/settings/ai/aiSettingsActions', async () => {
  const { DEFAULT_AI_SETTINGS_FORM } = await import(
    '../../apps/extension/src/apps/dashboard/pages/settings/ai/aiSettingsModel'
  );
  return {
    loadAiSettingsFromService: h.loadAiSettingsFromService,
    loadAiModelsCached: h.loadAiModelsCached,
    refreshAiModels: h.refreshAiModels,
    persistAiForm: vi.fn(async () => {}),
    persistConversationParams: vi.fn(async () => {}),
    persistSelectedModel: vi.fn(async () => {}),
    exportAiSettingsFile: vi.fn(async () => {}),
    pickImportAiSettingsFile: vi.fn(async () => null),
    resetAiSettings: vi.fn(async () => DEFAULT_AI_SETTINGS_FORM),
    sendAiTestMessage: vi.fn(async () => ({ success: true, response: 'ok' })),
    testAiConnection: vi.fn(async () => ({ success: true, models: [] })),
    toast: vi.fn(async () => {}),
  };
});

import { AISettingsPage } from '../../apps/extension/src/apps/dashboard/pages/settings/ai/AISettingsPage';
import {
  DEFAULT_AI_SETTINGS_FORM,
} from '../../apps/extension/src/apps/dashboard/pages/settings/ai/aiSettingsModel';

const HANG = () => new Promise<never>(() => {});
const formWith = (over: Record<string, unknown> = {}) => ({ ...DEFAULT_AI_SETTINGS_FORM, ...over });
const MODEL_LIST = [{ id: 'm-one', name: 'Model One' }] as never;

let host: HTMLDivElement;
let root: Root;

function mountPage() {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
}

async function renderPage() {
  await act(async () => {
    root.render(createElement(AISettingsPage));
  });
}

async function advance(ms: number) {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  h.loadAiSettingsFromService.mockReset();
  h.loadAiModelsCached.mockReset();
  h.refreshAiModels.mockReset();
  h.refreshAiModels.mockResolvedValue([]);
});

afterEach(() => {
  if (root) flushSync(() => root.unmount());
  host?.remove();
  vi.useRealTimers();
});

describe('AISettingsPage 加载门控（骨架先渲染 + 超时降级）', () => {
  it('T1 配置读取永不 settle：表单骨架立即渲染，3s 后出现超时降级提示与重试按钮', async () => {
    h.loadAiSettingsFromService.mockImplementation(HANG);
    mountPage();
    await renderPage();

    // 结构修复核心断言：不等初始化，骨架先行
    expect(host.querySelector('#ai-settings')).not.toBeNull();
    expect(host.textContent).not.toContain('本地配置读取超时');

    await advance(3100);
    expect(host.textContent).toContain('本地配置读取超时，可重试');
    expect(host.querySelector('#retrySettingsLoad')).not.toBeNull();
  });

  it('T2 模型列表永不 settle：表单不被 gate；15s 后模型区独立降级；迟到结果自然回填', async () => {
    h.loadAiSettingsFromService.mockResolvedValue(formWith({ selectedModel: 'm-one' }));
    let resolveModels: (v: unknown) => void = () => {};
    h.loadAiModelsCached.mockImplementation(
      () => new Promise((r) => { resolveModels = r; }),
    );
    mountPage();
    await renderPage();
    await advance(100);

    // 表单结构不被模型加载 gate（修复前此处仍是整页「加载中…」）
    expect(host.querySelector('#ai-settings')).not.toBeNull();
    expect(host.textContent).not.toContain('模型列表读取超时');

    await advance(15100);
    expect(host.textContent).toContain('模型列表读取超时，可重试');
    expect(host.querySelector('#retryModelsLoad')).not.toBeNull();

    // 后台 promise 不取消：到了自然回填
    await act(async () => { resolveModels(MODEL_LIST); });
    await advance(50);
    expect(host.textContent).not.toContain('模型列表读取超时');
    expect(host.textContent).not.toContain('模型列表加载失败');
    expect(host.innerHTML).toContain('m-one');
  });

  it('T3 正常路径：表单水合、无任何降级提示（零回归）', async () => {
    h.loadAiSettingsFromService.mockResolvedValue(formWith({ enabled: true, selectedModel: 'm-one' }));
    h.loadAiModelsCached.mockResolvedValue(MODEL_LIST);
    mountPage();
    await renderPage();
    await advance(200);

    expect(host.querySelector('#ai-settings')).not.toBeNull();
    expect(host.textContent).not.toContain('读取超时');
    expect(host.textContent).not.toContain('加载中…');
    expect(host.innerHTML).toContain('m-one');
  });

  it('T4 超时后点重试：重新加载成功则提示消失、值水合', async () => {
    h.loadAiSettingsFromService
      .mockImplementationOnce(HANG)
      .mockImplementationOnce(async () => formWith({ apiUrl: 'http://api.example/v1' }));
    mountPage();
    await renderPage();
    await advance(3100);
    expect(host.textContent).toContain('本地配置读取超时，可重试');

    const retry = host.querySelector('#retrySettingsLoad') as HTMLElement;
    await act(async () => { retry.click(); });
    await advance(100);

    expect(host.textContent).not.toContain('本地配置读取超时');
    const apiUrlInput = host.querySelector('#aiApiUrl') as HTMLInputElement | null;
    if (apiUrlInput) expect(apiUrlInput.value).toBe('http://api.example/v1');
    else expect(host.textContent).toContain('http://api.example/v1');
  });
});
