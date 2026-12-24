/**
 * @file logger.test.ts
 * @description 旧 logAsync 入口测试：统一委托给日志中心队列
 * @module dashboard
 */
import { describe, expect, it, vi } from 'vitest';

const logCenterMock = vi.hoisted(() => ({ recordLogCenter: vi.fn() }));

vi.mock('../platform/logging/logCenter', () => logCenterMock);

import { logAsync } from './logger';

describe('dashboard logAsync', () => {
  it('delegates to recordLogCenter and resolves', async () => {
    await expect(logAsync('WARN', '同步中断', { step: 2 })).resolves.toBeUndefined();
    expect(logCenterMock.recordLogCenter).toHaveBeenCalledWith('WARN', '同步中断', { step: 2 });
  });
});