/**
 * @file aiServiceReadyGuard.test.ts
 * @description aiService.ready() 防御性超时：getSettings 永不 settle 时 settingsReady 也必须落定（默认值降级），正常路径不受影响
 * @module features/ai
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../utils/storage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../utils/storage')>();
  return {
    ...actual,
    getSettings: vi.fn(() => new Promise(() => {})), // 永不 settle（理论 hang 路径）
    saveSettings: vi.fn(async () => {}),
  };
});

import { getSettings } from '../../utils/storage';

const GUARD_MS = 5000;

describe('aiService.ready() 超时防御', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('getSettings 永不 settle：ready() 在防御超时后落定并降级默认值', async () => {
    const { aiService } = await import('./aiService');

    let settled = false;
    void aiService.ready().then(() => { settled = true; });

    await vi.advanceTimersByTimeAsync(GUARD_MS - 1000);
    expect(settled).toBe(false); // 防御窗口内不提前落定

    await vi.advanceTimersByTimeAsync(2000);
    expect(settled).toBe(true); // 超时兜底：不再永久挂起

    const s = aiService.getSettings();
    expect(s.enabled).toBe(false); // 默认值降级（DEFAULT_AI_SETTINGS）
    expect(s.timeout).toBe(600);   // 600s 请求超时语义保持不动
  });

  it('getSettings 正常返回：ready() 立即落定且水合存储值（向后兼容）', async () => {
    (getSettings as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => ({
      ai: { enabled: true, apiUrl: 'http://x/v1', selectedModel: 'm1', timeout: 30 },
    }));

    const { aiService } = await import('./aiService');
    let settled = false;
    void aiService.ready().then(() => { settled = true; });

    await vi.advanceTimersByTimeAsync(10);
    expect(settled).toBe(true);
    expect(aiService.getSettings().selectedModel).toBe('m1');
  });
});
