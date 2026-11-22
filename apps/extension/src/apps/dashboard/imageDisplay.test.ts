/**
 * @vitest-environment jsdom
 * @file imageDisplay.test.ts
 * @description 控制面板图片显示闸：默认开启、init 播种、写库联动、onChanged 桥接、订阅去重、
 *   DOM 属性回写与 data-dash-remote-src 补挂（设备本地开关，不进云同步）。
 * @module apps/dashboard
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const KEY = 'dashboard_image_display_v1';

type LocalPatch = Record<string, unknown>;

function makeChromeStub(initial: LocalPatch = {}) {
  const store: LocalPatch = { ...initial };
  const onChangedListeners: Array<(changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, area: string) => void> = [];
  const setCalls: Array<Record<string, unknown>> = [];
  const chrome = {
    storage: {
      local: {
        get: vi.fn(async (keys: string | string[]) => {
          const list = Array.isArray(keys) ? keys : [keys];
          const out: LocalPatch = {};
          for (const k of list) if (k in store) out[k] = store[k];
          return out;
        }),
        set: vi.fn(async (items: Record<string, unknown>) => {
          setCalls.push(items);
          Object.assign(store, items);
        }),
      },
      onChanged: {
        addListener: vi.fn((cb: (typeof onChangedListeners)[number]) => onChangedListeners.push(cb)),
      },
    },
  };
  return {
    chrome,
    setCalls,
    emitChanged: (newValue: unknown, oldValue?: unknown) => {
      for (const cb of onChangedListeners) cb({ [KEY]: { oldValue, newValue } }, 'local');
    },
    emitOtherArea: () => {
      for (const cb of onChangedListeners) cb({ [KEY]: { newValue: { enabled: false } } }, 'session');
    },
  };
}

async function importModule() {
  vi.resetModules();
  return import('./imageDisplay');
}

describe('imageDisplay（控制面板图片显示闸）', () => {
  let stub: ReturnType<typeof makeChromeStub>;

  beforeEach(() => {
    stub = makeChromeStub();
    vi.stubGlobal('chrome', stub.chrome);
    document.documentElement.removeAttribute('data-dashboard-images');
    document.body.innerHTML = '';
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('未初始化时默认开启（保持既有行为）', async () => {
    const mod = await importModule();
    expect(mod.isDashboardImagesEnabled()).toBe(true);
  });

  it('init 从 chrome.storage.local 播种：存储缺失/非法值按开启处理', async () => {
    const mod = await importModule();
    await mod.initImageDisplay();
    expect(mod.isDashboardImagesEnabled()).toBe(true);
    expect(stub.chrome.storage.local.get).toHaveBeenCalledWith(KEY);
  });

  it('init 读取 {enabled:false} 后闸为关', async () => {
    stub = makeChromeStub({ [KEY]: { enabled: false } });
    vi.stubGlobal('chrome', stub.chrome);
    const mod = await importModule();
    await mod.initImageDisplay();
    expect(mod.isDashboardImagesEnabled()).toBe(false);
  });

  it('setImageDisplayEnabled 写 storage.local 并即时通知订阅者', async () => {
    const mod = await importModule();
    await mod.initImageDisplay();
    const seen: boolean[] = [];
    const unsubscribe = mod.subscribeDashboardImagesEnabled((v) => seen.push(v));

    await mod.setImageDisplayEnabled(false);
    expect(mod.isDashboardImagesEnabled()).toBe(false);
    expect(seen).toEqual([false]);
    expect(stub.setCalls).toEqual([{ [KEY]: { enabled: false } }]);

    await mod.setImageDisplayEnabled(true);
    expect(seen).toEqual([false, true]);
    unsubscribe();
    await mod.setImageDisplayEnabled(false);
    expect(seen).toEqual([false, true]);
  });

  it('onChanged 桥接跨页面同步；同值去重不重复通知', async () => {
    const mod = await importModule();
    await mod.initImageDisplay();
    const seen: boolean[] = [];
    mod.subscribeDashboardImagesEnabled((v) => seen.push(v));

    stub.emitChanged({ enabled: false });
    expect(mod.isDashboardImagesEnabled()).toBe(false);
    expect(seen).toEqual([false]);

    stub.emitChanged({ enabled: false });
    expect(seen).toEqual([false]);

    stub.emitOtherArea();
    expect(seen).toEqual([false]);
  });

  it('bindImageDisplayDom 回写根属性并在重新开启时补挂待载图', async () => {
    const mod = await importModule();
    await mod.initImageDisplay();
    const unbind = mod.bindImageDisplayDom();
    expect(document.documentElement.getAttribute('data-dashboard-images')).toBe('on');

    // 闸关：属性 off，src 不补挂
    await mod.setImageDisplayEnabled(false);
    const img = document.createElement('img');
    img.setAttribute('data-dash-remote-src', 'https://cdn.example/cover.jpg');
    img.className = 'video-cover-img';
    const parent = document.createElement('div');
    parent.className = 'video-cover skeleton';
    parent.appendChild(img);
    document.body.appendChild(parent);
    expect(document.documentElement.getAttribute('data-dashboard-images')).toBe('off');
    expect(img.getAttribute('src')).toBeNull();

    // 闸开：属性回 on，待载 marker 补挂为 src，并清理 data-src
    img.setAttribute('data-src', 'https://cdn.example/cover.jpg');
    await mod.setImageDisplayEnabled(true);
    expect(document.documentElement.getAttribute('data-dashboard-images')).toBe('on');
    expect(img.getAttribute('src')).toBe('https://cdn.example/cover.jpg');

    img.dispatchEvent(new Event('load'));
    expect(img.classList.contains('loaded')).toBe(true);
    expect(parent.classList.contains('skeleton')).toBe(false);
    expect(img.hasAttribute('data-src')).toBe(false);

    unbind();
  });

  it('无 chrome 环境（node/单测）init 不抛错且保持默认开启', async () => {
    vi.unstubAllGlobals();
    const mod = await importModule();
    await expect(mod.initImageDisplay()).resolves.toBeUndefined();
    expect(mod.isDashboardImagesEnabled()).toBe(true);
    await expect(mod.setImageDisplayEnabled(false)).resolves.toBeUndefined();
    expect(mod.isDashboardImagesEnabled()).toBe(false);
  });
});
