/**
 * @file devReloadHandler.test.ts
 * @description service worker 侧远程重载通道测试 —— token 闸门、版本灰度、监听的挂与不挂
 * @module tests/extension
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
    handleDevReloadMessage,
    registerDevReloadChannel,
} from '../../apps/extension/src/features/devReload/background/devReloadHandler';
import type { DevReloadHandlerDeps } from '../../apps/extension/src/features/devReload/background/devReloadHandler';
import {
    DEV_RELOAD_LAST_STORAGE_KEY,
    DEV_RELOAD_RUNTIME_MESSAGE,
} from '../../apps/extension/src/shared/protocols/devReload';
import { getChromeStorageSnapshot } from '../setup/chrome';

const TOKEN = 'jdb-dev-reload';

/** 受控依赖：重载回调与落盘都进 spy，不依赖真实定时器 */
function createDeps(overrides: Partial<DevReloadHandlerDeps> = {}): DevReloadHandlerDeps & {
  reloadExtension: ReturnType<typeof vi.fn>;
  saveRecord: ReturnType<typeof vi.fn>;
  scheduleReload: ReturnType<typeof vi.fn>;
} {
  const reloadExtension = vi.fn();
  const saveRecord = vi.fn(async () => undefined);
  const scheduleReload = vi.fn((callback: () => void) => callback());
  return {
    token: TOKEN,
    getRunningVersion: () => '3.0.0',
    reloadExtension,
    saveRecord,
    scheduleReload,
    log: vi.fn(),
    ...overrides,
  } as DevReloadHandlerDeps & {
    reloadExtension: ReturnType<typeof vi.fn>;
    saveRecord: ReturnType<typeof vi.fn>;
    scheduleReload: ReturnType<typeof vi.fn>;
  };
}

const message = (overrides: Record<string, unknown> = {}) => ({
  type: DEV_RELOAD_RUNTIME_MESSAGE,
  token: TOKEN,
  ...overrides,
});

describe('handleDevReloadMessage', () => {
  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
  });

  it('token 不匹配时忽略，且不碰重载与落盘', async () => {
    const deps = createDeps();
    await expect(handleDevReloadMessage(message({ token: 'wrong' }), deps)).resolves.toEqual({
      success: false,
      error: '重载请求无效',
    });
    expect(deps.scheduleReload).not.toHaveBeenCalled();
    expect(deps.saveRecord).not.toHaveBeenCalled();
  });

  it('期望 token 为空时全拒（正式构建里即使漏了闸门也打不开）', async () => {
    const deps = createDeps({ token: '' });
    await expect(handleDevReloadMessage(message(), deps)).resolves.toEqual({
      success: false,
      error: '重载请求无效',
    });
    expect(deps.scheduleReload).not.toHaveBeenCalled();
  });

  it('消息类型不对时忽略（不会拿别的消息误触发重载）', async () => {
    const deps = createDeps();
    const result = await handleDevReloadMessage({ type: 'DB:VIEWED_GET', token: TOKEN }, deps);
    expect(result.success).toBe(false);
    expect(deps.scheduleReload).not.toHaveBeenCalled();
  });

  it('未指定版本时直接重载，并落盘一条记录', async () => {
    const deps = createDeps();
    const result = await handleDevReloadMessage(message(), deps);
    expect(result).toEqual({
      success: true,
      outcome: 'reload',
      reason: 'no-target',
      runningVersion: '3.0.0',
      targetVersion: undefined,
    });
    expect(deps.scheduleReload).toHaveBeenCalledTimes(1);
    expect(deps.reloadExtension).toHaveBeenCalledTimes(1);
    expect(deps.saveRecord).toHaveBeenCalledWith(expect.objectContaining({
      outcome: 'reload',
      reason: 'no-target',
      runningVersion: '3.0.0',
      requestedAt: expect.any(Number),
    }));
  });

  it('目标版本命中时重载，回执带双方版本', async () => {
    const deps = createDeps();
    const result = await handleDevReloadMessage(message({ targetVersion: '3.0.0' }), deps);
    expect(result).toMatchObject({ outcome: 'reload', reason: 'version-match', targetVersion: '3.0.0' });
    expect(deps.reloadExtension).toHaveBeenCalledTimes(1);
  });

  it('严格模式下目标版本不符则不重载，但记录与回执都要说清实际版本', async () => {
    const deps = createDeps();
    const result = await handleDevReloadMessage(message({ targetVersion: '2.1.6', strict: true }), deps);
    expect(result).toEqual({
      success: true,
      outcome: 'skip',
      reason: 'version-mismatch',
      runningVersion: '3.0.0',
      targetVersion: '2.1.6',
    });
    expect(deps.scheduleReload).not.toHaveBeenCalled();
    expect(deps.reloadExtension).not.toHaveBeenCalled();
    expect(deps.saveRecord).toHaveBeenCalledWith(expect.objectContaining({
      outcome: 'skip',
      reason: 'version-mismatch',
      targetVersion: '2.1.6',
    }));
  });

  it('非严格模式下版本不符照旧重载（灰度只做提示，不做硬拦）', async () => {
    const deps = createDeps();
    const result = await handleDevReloadMessage(message({ targetVersion: '2.1.6' }), deps);
    expect(result).toMatchObject({ outcome: 'reload', reason: 'version-mismatch' });
    expect(deps.reloadExtension).toHaveBeenCalledTimes(1);
  });

  it('落盘失败不影响重载判定', async () => {
    const deps = createDeps({ saveRecord: vi.fn(async () => { throw new Error('quota'); }) });
    const result = await handleDevReloadMessage(message(), deps);
    expect(result.success).toBe(true);
    expect(deps.reloadExtension).toHaveBeenCalledTimes(1);
  });
});

describe('registerDevReloadChannel', () => {
  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
  });

  it('token 为空时不注册监听器（正式构建里没有这个入口）', () => {
    const dispose = registerDevReloadChannel({ token: '' });
    expect(chrome.runtime.onMessage.addListener).not.toHaveBeenCalled();
    expect(() => dispose()).not.toThrow();
  });

  it('token 非空时注册，收到合法请求后重载并落盘到 chrome.storage.local', async () => {
    registerDevReloadChannel({ token: TOKEN });
    expect(chrome.runtime.onMessage.addListener).toHaveBeenCalledTimes(1);

    const listener = vi.mocked(chrome.runtime.onMessage.addListener).mock.calls[0][0] as (
      message: unknown,
      sender: chrome.runtime.MessageSender,
      sendResponse: (response?: unknown) => void,
    ) => boolean | void;
    const sendResponse = vi.fn();
    const asyncRuntime = listener(message(), { id: chrome.runtime.id } as chrome.runtime.MessageSender, sendResponse);

    expect(asyncRuntime).toBe(true);
    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalled());
    expect(sendResponse).toHaveBeenCalledWith(expect.objectContaining({ success: true, outcome: 'reload' }));
    expect(getChromeStorageSnapshot()[DEV_RELOAD_LAST_STORAGE_KEY]).toMatchObject({ outcome: 'reload' });

    // 默认依赖用 150ms 延时把回执与重载错开；假定时器下显式推进。
    await vi.advanceTimersByTimeAsync(200);
    expect(chrome.runtime.reload).toHaveBeenCalledTimes(1);
  });

  it('外来 sender.id 的请求被拒，不重载', async () => {
    registerDevReloadChannel({ token: TOKEN });
    const listener = vi.mocked(chrome.runtime.onMessage.addListener).mock.calls[0][0] as (
      message: unknown,
      sender: chrome.runtime.MessageSender,
      sendResponse: (response?: unknown) => void,
    ) => boolean | void;
    const sendResponse = vi.fn();
    listener(message(), { id: 'someone-else' } as chrome.runtime.MessageSender, sendResponse);

    expect(sendResponse).toHaveBeenCalledWith({ success: false, error: '重载请求无效' });
    await vi.advanceTimersByTimeAsync(200);
    expect(chrome.runtime.reload).not.toHaveBeenCalled();
  });

  it('解绑后不再响应', () => {
    const dispose = registerDevReloadChannel({ token: TOKEN });
    dispose();
    expect(chrome.runtime.onMessage.removeListener).toHaveBeenCalledTimes(1);
  });
});