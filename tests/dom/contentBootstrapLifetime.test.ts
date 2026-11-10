/**
 * @file contentBootstrapLifetime.test.ts
 * @description 重复注入、异步设置与启动失败的所有权
 * @module tests/dom
 */
import { missavDetail } from '../fixtures/missav';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createContentBootstrap, type ContentBootstrapHost } from '../../apps/extension/src/apps/content/contentBootstrapLifetime';

const settings = { routes: { javdb: { primary: 'https://db.example', alternatives: [] } } };
function setup(loadSettings = async () => settings) {
  const host: ContentBootstrapHost = { location: { href: 'https://db.example/' } };
  const starts: string[] = [];
  const create = () => createContentBootstrap({
    host, document, loadSettings,
    startJavdb: async () => { starts.push('javdb'); document.body.dataset.started = 'javdb'; },
    startEmby: async () => { starts.push('emby'); document.body.dataset.started = 'emby'; },
    startSite: async () => { starts.push('site'); },
    reportFailure: vi.fn(),
  });
  return { host, starts, create };
}

describe('content bootstrap ownership', () => {
  beforeEach(() => { document.body.innerHTML = ''; delete document.body.dataset.started; delete document.documentElement.dataset.javdbExtensionInjected; });

  it('reserves the shared injection marker before settings resolve, including a second loader instance', async () => {
    let release: (value: typeof settings) => void = () => {};
    const load = vi.fn(() => new Promise<typeof settings>(resolve => { release = resolve; }));
    const { host, starts, create } = setup(load);
    const first = create(); const second = create();
    const a = first(); const b = first(); const c = second();
    expect(host.__javdbExtensionInjected).toBe(true);
    expect(a).toBe(b); expect(a).toBe(c);
    await Promise.resolve();
    expect(load).toHaveBeenCalledOnce();
    release(settings);
    await a;
    expect(starts).toEqual(['javdb']);
    expect(document.body.dataset.started).toBe('javdb');
  });

  it('leaves an unrelated page without business listeners or a successful injection marker', async () => {
    const { host, starts, create } = setup();
    host.location.href = 'https://unrelated.example/';
    expect((await create()()).kind).toBe('unsupported');
    expect(starts).toEqual([]);
    expect(host.__javdbExtensionInjected).toBeUndefined();
    expect(document.documentElement.dataset.javdbExtensionInjected).toBeUndefined();
  });

  it('can explicitly retry a failed settings read before any runtime started', async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error('unavailable')).mockResolvedValue(settings);
    const { host, starts, create } = setup(load);
    const run = create();
    expect((await run()).kind).toBe('failed');
    expect(host.__javdbExtensionInjected).toBeUndefined();
    expect(starts).toEqual([]);
    expect((await run()).kind).toBe('javdb');
    expect(starts).toEqual(['javdb']);
  });

  it('does not automatically rerun a partially started business runtime after failure', async () => {
    const host: ContentBootstrapHost = { location: { href: 'https://db.example/' } };
    let count = 0;
    const run = createContentBootstrap({ host, document, loadSettings: async () => settings,
      startJavdb: async () => { count++; throw new Error('partial setup'); }, startEmby: async () => {}, startSite: async () => {}, reportFailure: vi.fn() });
    expect((await run()).kind).toBe('failed');
    expect((await run()).kind).toBe('failed');
    expect(count).toBe(1);
  });

  it('does not run a stale URL selection after asynchronous settings finish', async () => {
    let release: (value: typeof settings) => void = () => {};
    const { host, starts, create } = setup(() => new Promise(resolve => { release = resolve; }));
    const pending = create()();
    await Promise.resolve();
    host.location.href = 'https://unrelated.example/';
    release(settings);
    expect((await pending).kind).toBe('unsupported');
    expect(starts).toEqual([]);
  });

  it('respects an existing legacy injection marker without rerunning old tasks', async () => {
    const { host, starts, create } = setup(); host.__javdbExtensionInjected = true;
    expect((await create()()).kind).toBe('already-running');
    expect(starts).toEqual([]);
  });
});

describe('normal registered pages with delayed content', () => {
  const card = '<div class="grid"><div class="thumbnail"><a class="text-secondary" href="https://missav.ws/cn/abc-001">Synthetic title</a></div></div>';
  function delayed() {
    const host: ContentBootstrapHost = { location: { href: 'https://missav.ws/cn' } };
    const startSite = vi.fn(async () => {});
    const run = createContentBootstrap({ host, document, loadSettings: async () => ({}), startSite, startJavdb: vi.fn(), startEmby: vi.fn(), reportFailure: vi.fn() });
    return { host, startSite, run };
  }
  beforeEach(() => { document.body.innerHTML = ''; delete document.documentElement.dataset.javdbExtensionInjected; });
  it('retains single bootstrap ownership until a real card arrives without a second injection', async () => {
    const { host, startSite, run } = delayed(); const result = run(); const duplicate = run();
    expect(result).toBe(duplicate); await Promise.resolve(); await Promise.resolve();
    expect(startSite).not.toHaveBeenCalled(); expect(host.__javdbExtensionInjected).toBe(true);
    document.body.innerHTML = card; expect((await result).kind).toBe('site'); expect(startSite).toHaveBeenCalledOnce();
  });
  it('times out without marking an empty/challenge page successful, then allows explicit retry', async () => {
    vi.useFakeTimers();
    try {
      const { host, startSite, run } = delayed(); const result = run(); await vi.advanceTimersByTimeAsync(30001);
      expect((await result).kind).toBe('unsupported'); expect(startSite).not.toHaveBeenCalled();
      expect(host.__javdbExtensionInjected).toBeUndefined(); expect(document.documentElement.dataset.javdbExtensionInjected).toBeUndefined();
      document.body.innerHTML = card; expect((await run()).kind).toBe('site'); expect(startSite).toHaveBeenCalledOnce(); expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });
  it('stops on navigation even when the old delayed card appears later', async () => {
    vi.useFakeTimers();
    try {
      const { host, startSite, run } = delayed(); const result = run(); await vi.advanceTimersByTimeAsync(0);
      host.location.href = 'https://unrelated.example/'; await vi.advanceTimersByTimeAsync(500);
      expect((await result).kind).toBe('unsupported'); document.body.innerHTML = card; await vi.advanceTimersByTimeAsync(1);
      expect(startSite).not.toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });
  it('cleans observers and timers on page unload', async () => {
    vi.useFakeTimers();
    try {
      const { host, startSite, run } = delayed(); const result = run(); await vi.advanceTimersByTimeAsync(0);
      window.dispatchEvent(new Event('pagehide')); expect((await result).kind).toBe('unsupported');
      expect(host.__javdbExtensionInjected).toBeUndefined(); expect(startSite).not.toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });
});

it('does not mount a ready page if navigation wins the final bootstrap continuation', async () => {
  document.body.innerHTML = '<div class="thumbnail"><a class="text-secondary" href="https://missav.ws/cn/abc-001">Synthetic</a></div>';
  const host: ContentBootstrapHost = { location: { href: 'https://missav.ws/cn' } };
  const startSite = vi.fn(async () => {});
  const run = createContentBootstrap({ host, document, loadSettings: async () => ({}), startSite,
    startJavdb: vi.fn(), startEmby: vi.fn(), reportFailure: vi.fn() });
  const pending = run();
  await Promise.resolve();
  await Promise.resolve();
  host.location.href = 'https://unrelated.example/';
  expect((await pending).kind).toBe('unsupported');
  expect(startSite).not.toHaveBeenCalled();
  expect(host.__javdbExtensionInjected).toBeUndefined();
});


it('starts a delayed detail after only its required metadata attribute becomes available', async () => {
  document.head.innerHTML = '';
  document.body.innerHTML = missavDetail();
  document.querySelector('meta[property="og:type"]')!.setAttribute('content', '');
  const host: ContentBootstrapHost = { location: { href: 'https://missav.ws/dm75/cn/abc-001-uncensored-leak' } };
  const startSite = vi.fn(async () => {});
  const run = createContentBootstrap({ host, document, loadSettings: async () => ({}), startSite,
    startJavdb: vi.fn(), startEmby: vi.fn(), reportFailure: vi.fn() });
  vi.useFakeTimers();
  try {
    const pending = run();
    await vi.advanceTimersByTimeAsync(0);
    expect(startSite).not.toHaveBeenCalled();
    document.querySelector('meta[property="og:type"]')!.setAttribute('content', 'video.other');
    await vi.advanceTimersByTimeAsync(1);
    expect(startSite).toHaveBeenCalledOnce();
    expect((await pending).kind).toBe('site');
    expect(vi.getTimerCount()).toBe(0);
  } finally { window.dispatchEvent(new Event('pagehide')); vi.useRealTimers(); }
});
