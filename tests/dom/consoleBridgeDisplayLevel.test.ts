// @vitest-environment jsdom
/**
 * @file consoleBridgeDisplayLevel.test.ts
 * @description 内容域 console 代理的展示阈值必须是 DEBUG：shouldPrint 不通过时原生 console 也不会被调用
 * @module tests/dom
 */
import { describe, expect, it, vi } from 'vitest';

const install = vi.hoisted(() => vi.fn());
vi.mock('../../apps/extension/src/platform/logging/consoleProxy', () => ({
  installConsoleProxy: install,
}));
vi.mock('../../apps/extension/src/platform/tasks', () => ({
  getActiveManagedTaskIds: () => [],
  installTaskHeartbeatReporter: () => () => {},
  installTaskVisibilityReporter: () => () => {},
}));
vi.mock('../../apps/extension/src/utils/storage', () => ({
  getSettings: vi.fn(async () => ({ logging: {} })),
}));

describe('installContentConsoleSettingsBridge', () => {
  it('以 DEBUG 作为展示阈值安装代理', async () => {
    const { installContentConsoleSettingsBridge } = await import('../../apps/extension/src/apps/content/consoleSettingsBridge');
    installContentConsoleSettingsBridge();
    expect(install).toHaveBeenCalledTimes(1);
    expect(install.mock.calls[0][0]).toMatchObject({ level: 'DEBUG' });
  });
});
