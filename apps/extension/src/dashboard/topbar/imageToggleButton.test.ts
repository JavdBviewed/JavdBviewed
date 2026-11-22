/**
 * @vitest-environment jsdom
 * @file imageToggleButton.test.ts
 * @description legacy topbar 图片开关绑定：初始态渲染、点击翻转写库、订阅刷新、幂等绑定。
 * @module dashboard/topbar
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const KEY = 'dashboard_image_display_v1';

function stubChrome(initialEnabled = true) {
  const store: Record<string, unknown> = { [KEY]: { enabled: initialEnabled } };
  const onChanged: Array<(changes: Record<string, { newValue?: unknown }>, area: string) => void> = [];
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: vi.fn(async (k: string) => ({ [k]: store[k] })),
        set: vi.fn(async (items: Record<string, unknown>) => Object.assign(store, items)),
      },
      onChanged: { addListener: vi.fn((cb: (typeof onChanged)[number]) => onChanged.push(cb)) },
    },
  });
  return { store, onChanged };
}

async function importFresh() {
  vi.resetModules();
  const gate = await import('../../apps/dashboard/imageDisplay');
  const btn = await import('./imageToggleButton');
  return { gate, btn };
}

function mountButton() {
  document.body.innerHTML = `
    <button id="topbar-image-toggle-btn" class="topbar-image-toggle-btn" type="button">
      <i class="fas fa-eye" aria-hidden="true"></i>
    </button>`;
  return document.getElementById('topbar-image-toggle-btn') as HTMLButtonElement;
}

describe('bindTopbarImageToggleButton（legacy 轨）', () => {
  beforeEach(() => {
    document.documentElement.removeAttribute('data-dashboard-images');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  it('按钮不存在时 no-op 不抛错', async () => {
    stubChrome();
    const { gate, btn } = await importFresh();
    await gate.initImageDisplay();
    document.body.innerHTML = '';
    expect(() => btn.bindTopbarImageToggleButton()).not.toThrow();
  });

  it('闸开时初始渲染 fa-eye + aria-pressed=false，点击后翻转为 fa-eye-slash/pressed 并写 storage', async () => {
    const ctx = stubChrome(true);
    const { gate, btn } = await importFresh();
    await gate.initImageDisplay();
    const el = mountButton();
    btn.bindTopbarImageToggleButton();

    expect(el.querySelector('i')!.className).toBe('fas fa-eye');
    expect(el.getAttribute('title')).toBe('隐藏图片');
    expect(el.getAttribute('aria-pressed')).toBe('false');

    el.click();
    await vi.waitFor(() => {
      expect(ctx.store[KEY]).toEqual({ enabled: false });
    });
    expect(el.querySelector('i')!.className).toBe('fas fa-eye-slash');
    expect(el.getAttribute('title')).toBe('显示图片');
    expect(el.getAttribute('aria-pressed')).toBe('true');
  });

  it('storage.onChanged（他页写入）同步刷新本按钮状态', async () => {
    const ctx = stubChrome(true);
    const { gate, btn } = await importFresh();
    await gate.initImageDisplay();
    const el = mountButton();
    btn.bindTopbarImageToggleButton();

    for (const cb of ctx.onChanged) {
      cb({ [KEY]: { newValue: { enabled: false } } }, 'local');
    }
    expect(el.getAttribute('aria-pressed')).toBe('true');
    expect(el.querySelector('i')!.className).toBe('fas fa-eye-slash');
  });

  it('重复绑定幂等：一次点击只写一次', async () => {
    stubChrome(true);
    const { gate, btn } = await importFresh();
    await gate.initImageDisplay();
    const el = mountButton();
    btn.bindTopbarImageToggleButton();
    btn.bindTopbarImageToggleButton();

    el.click();
    await vi.waitFor(() => {
      expect(gate.isDashboardImagesEnabled()).toBe(false);
    });
    expect(chrome.storage.local.set).toHaveBeenCalledTimes(1);
  });
});
