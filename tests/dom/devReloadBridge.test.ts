/**
 * @file devReloadBridge.test.ts
 * @description 内容脚本侧远程重载桥测试 —— 页面 postMessage 的 token 闸门与回执
 * @module tests/dom
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { installDevReloadBridge } from '../../apps/extension/src/features/devReload/content/devReloadBridge';
import type {
  DevReloadBridgeWindow,
} from '../../apps/extension/src/features/devReload/content/devReloadBridge';
import type { DevReloadResponse } from '../../apps/extension/src/shared/protocols/devReload';
import {
  DEV_RELOAD_PAGE_MESSAGE,
  DEV_RELOAD_PAGE_RESULT,
  DEV_RELOAD_RUNTIME_MESSAGE,
} from '../../apps/extension/src/shared/protocols/devReload';
import type { RuntimeMessage } from '../../apps/extension/src/platform/browser/runtimeMessages';

const TOKEN = 'jdb-dev-reload';
const ORIGIN = 'https://javdb.com';

/** 受控窗口：自己派发 message 事件、自己收 postMessage 回执 */
function createBridgeWindow() {
  const listeners = new Set<(event: MessageEvent) => void>();
  const posted: Array<{ message: unknown; targetOrigin: string }> = [];
  const bridgeWindow: DevReloadBridgeWindow = {
    addEventListener: (_type, listener) => { listeners.add(listener); },
    removeEventListener: (_type, listener) => { listeners.delete(listener); },
    postMessage: (message, targetOrigin) => { posted.push({ message, targetOrigin }); },
  };
  return {
    bridgeWindow,
    posted,
    listenerCount: () => listeners.size,
    dispatch(data: unknown, options: { origin?: string; source?: unknown } = {}) {
      const event = {
        source: options.source === undefined ? bridgeWindow : options.source,
        origin: options.origin ?? ORIGIN,
        data,
      } as unknown as MessageEvent;
      for (const listener of listeners) listener(event);
    },
  };
}

const pagePayload = (overrides: Record<string, unknown> = {}) => ({
  type: DEV_RELOAD_PAGE_MESSAGE,
  token: TOKEN,
  ...overrides,
});

describe('installDevReloadBridge', () => {
  let harness: ReturnType<typeof createBridgeWindow>;
  let send: ReturnType<typeof vi.fn<(message: RuntimeMessage) => Promise<DevReloadResponse>>>;

  beforeEach(() => {
    harness = createBridgeWindow();
    send = vi.fn(async (): Promise<DevReloadResponse> => ({
      success: true,
      outcome: 'reload',
      reason: 'no-target',
      runningVersion: '3.0.0',
    }));
  });

  const install = () => installDevReloadBridge({
    token: TOKEN,
    send,
    window: harness.bridgeWindow,
    origin: ORIGIN,
  });

  it('token 正确时转发给后台，并把回执 postMessage 回页面', async () => {
    install();
    harness.dispatch(pagePayload({ targetVersion: '3.0.0', strict: true }));

    expect(send).toHaveBeenCalledWith({
      type: DEV_RELOAD_RUNTIME_MESSAGE,
      token: TOKEN,
      strict: true,
      targetVersion: '3.0.0',
    });
    await vi.waitFor(() => expect(harness.posted).toHaveLength(1));
    expect(harness.posted[0]).toEqual({
      message: {
        type: DEV_RELOAD_PAGE_RESULT,
        success: true,
        outcome: 'reload',
        reason: 'no-target',
        runningVersion: '3.0.0',
      },
      targetOrigin: ORIGIN,
    });
  });

  it('token 不符时静默忽略：不转发、不回执', async () => {
    install();
    harness.dispatch(pagePayload({ token: 'guessed-token' }));
    await Promise.resolve();

    expect(send).not.toHaveBeenCalled();
    expect(harness.posted).toHaveLength(0);
  });

  it('未启用（token 为空）时连监听都不挂', () => {
    installDevReloadBridge({ token: '', send, window: harness.bridgeWindow, origin: ORIGIN });
    expect(harness.listenerCount()).toBe(0);
    harness.dispatch(pagePayload({ token: '' }));
    expect(send).not.toHaveBeenCalled();
  });

  it('别的消息类型、非对象 payload 一律忽略', async () => {
    install();
    harness.dispatch({ type: 'JAVDB_DEV_RELOAD_OTHER', token: TOKEN });
    harness.dispatch({ type: 'JB_DEV_RELOAD', token: TOKEN });
    harness.dispatch('JAVDB_DEV_RELOAD');
    harness.dispatch(null);
    await Promise.resolve();

    expect(send).not.toHaveBeenCalled();
  });

  it('来源窗口或来源 origin 不对时忽略（只接本页自己发的消息）', async () => {
    install();
    harness.dispatch(pagePayload(), { source: { fake: 'other-frame' } });
    harness.dispatch(pagePayload(), { origin: 'https://evil.example' });
    await Promise.resolve();

    expect(send).not.toHaveBeenCalled();
  });

  it('后台不可达时把失败回执给页面，而不是抛给页面', async () => {
    send.mockRejectedValueOnce(new Error('Receiving end does not exist'));
    install();
    harness.dispatch(pagePayload());

    await vi.waitFor(() => expect(harness.posted).toHaveLength(1));
    expect(harness.posted[0].message).toMatchObject({
      type: DEV_RELOAD_PAGE_RESULT,
      success: false,
    });
  });

  it('解绑后不再响应页面消息', async () => {
    const dispose = install();
    dispose();
    expect(harness.listenerCount()).toBe(0);
    harness.dispatch(pagePayload());
    await Promise.resolve();
    expect(send).not.toHaveBeenCalled();
  });
});
