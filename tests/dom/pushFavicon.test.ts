/**
 * @file pushFavicon.test.ts
 * @description 推送磁力链接的标签图标临时态：处理中橙、失败红、成功后回到记录状态，并发按计数收敛
 * @module tests/dom
 */
import { describe, expect, it, vi } from 'vitest';

async function loadModules() {
  vi.resetModules();
  const helper = await import('../../apps/extension/src/features/videoStatus/pushFavicon');
  const store = await import('../../apps/extension/src/features/videoStatus/statusFaviconOverlay');
  return { ...helper, ...store };
}

describe('推送图标临时态', () => {
  it('开始推送贴橙色，成功后回到记录状态', async () => {
    const { beginMagnetPushFavicon, endMagnetPushFavicon, getStatusFaviconOverlay } = await loadModules();
    beginMagnetPushFavicon();
    expect(getStatusFaviconOverlay()).toBe('pushPending');
    endMagnetPushFavicon(true);
    expect(getStatusFaviconOverlay()).toBeNull();
  });

  it('推送失败贴红色，重新开始重试回到橙色', async () => {
    const { beginMagnetPushFavicon, endMagnetPushFavicon, getStatusFaviconOverlay } = await loadModules();
    beginMagnetPushFavicon();
    endMagnetPushFavicon(false);
    expect(getStatusFaviconOverlay()).toBe('pushFailed');
    beginMagnetPushFavicon();
    expect(getStatusFaviconOverlay()).toBe('pushPending');
    endMagnetPushFavicon(true);
    expect(getStatusFaviconOverlay()).toBeNull();
  });

  it('并发推送时不因其中一条结束而提前变色，且任一条失败最终保留红标', async () => {
    const { beginMagnetPushFavicon, endMagnetPushFavicon, getStatusFaviconOverlay } = await loadModules();
    beginMagnetPushFavicon();
    beginMagnetPushFavicon();
    endMagnetPushFavicon(true);
    expect(getStatusFaviconOverlay()).toBe('pushPending');
    endMagnetPushFavicon(false);
    expect(getStatusFaviconOverlay()).toBe('pushFailed');
  });

  it('复用失败任务直接贴红，复用成功清掉红标', async () => {
    const { failMagnetPushFavicon, clearMagnetPushFavicon, getStatusFaviconOverlay } = await loadModules();
    failMagnetPushFavicon();
    expect(getStatusFaviconOverlay()).toBe('pushFailed');
    clearMagnetPushFavicon();
    expect(getStatusFaviconOverlay()).toBeNull();
  });

  it('其他推送仍在进行时，复用成功不清掉橙色', async () => {
    const { beginMagnetPushFavicon, clearMagnetPushFavicon, endMagnetPushFavicon, getStatusFaviconOverlay } = await loadModules();
    beginMagnetPushFavicon();
    clearMagnetPushFavicon();
    expect(getStatusFaviconOverlay()).toBe('pushPending');
    endMagnetPushFavicon(true);
    expect(getStatusFaviconOverlay()).toBeNull();
  });
});
