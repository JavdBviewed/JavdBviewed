/**
 * @file messageCenterBootstrap.test.ts
 * @description 消息中心 dashboard 挂载生命周期：不重复挂、页面卸载时销毁并摘监听
 * @module tests/dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mountMock } = vi.hoisted(() => ({
  mountMock: vi.fn(),
}));

vi.mock('../../apps/extension/src/features/messageCenter', () => ({
  mountMessageCenterBell: mountMock,
}));

import {
  disposeDashboardMessageCenter,
  mountDashboardMessageCenter,
} from '../../apps/extension/src/apps/dashboard/messageCenterBootstrap';

beforeEach(() => {
  mountMock.mockReset();
  disposeDashboardMessageCenter();
});

afterEach(() => {
  disposeDashboardMessageCenter();
});

describe('消息中心 dashboard 挂载生命周期', () => {
  it('重复调用只挂一次；卸载时销毁并移除监听', async () => {
    const destroy = vi.fn();
    mountMock.mockResolvedValue({ destroy, refresh: vi.fn(async () => {}) });

    try {
      const first = mountDashboardMessageCenter();
      const second = mountDashboardMessageCenter();
      await Promise.all([first, second]);
      await mountDashboardMessageCenter();

      expect(mountMock).toHaveBeenCalledTimes(1);

      window.dispatchEvent(new Event('pagehide'));
      expect(destroy).toHaveBeenCalledTimes(1);
      expect(mountMock).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener('pagehide', disposeDashboardMessageCenter);
    }
  });

  it('卸载后再挂载会重新创建，且旧监听不会重复触发', async () => {
    const destroyFirst = vi.fn();
    const destroySecond = vi.fn();
    mountMock
      .mockResolvedValueOnce({ destroy: destroyFirst, refresh: vi.fn(async () => {}) })
      .mockResolvedValueOnce({ destroy: destroySecond, refresh: vi.fn(async () => {}) });

    try {
      await mountDashboardMessageCenter();
      window.dispatchEvent(new Event('beforeunload'));
      expect(destroyFirst).toHaveBeenCalledTimes(1);

      await mountDashboardMessageCenter();
      expect(mountMock).toHaveBeenCalledTimes(2);

      window.dispatchEvent(new Event('pagehide'));
      expect(destroyFirst).toHaveBeenCalledTimes(1);
      expect(destroySecond).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener('beforeunload', disposeDashboardMessageCenter);
    }
  });
});
