/**
 * @file embyContentRuntime.test.ts
 * @description 独立 Emby 入口保留识别、设置更新和释放
 * @module tests/dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
import { STATE } from '../../apps/extension/src/features/contentState';
import { embyEnhancementManager } from '../../apps/extension/src/features/embyEnhancement/content';
import { startEmbyContent } from '../../apps/extension/src/apps/content/embyContent';
import { getSettings } from '../../apps/extension/src/utils/storage';
vi.mock('../../apps/extension/src/utils/storage', () => ({ getSettings: vi.fn() }));

type Listener = (message: unknown) => void;
let listener: Listener | undefined;
let cleanup: (() => void) | undefined;
function settings(enabled = true) {
  const value = structuredClone(DEFAULT_SETTINGS);
  value.emby = { ...value.emby, enabled, recognitionEnabled: enabled, matchUrls: ['*'], mediaServers: [],
    linkBehavior: 'javdb-search', showQuickSearchCode: false, showQuickSearchActor: false };
  return value;
}

describe('standalone Emby content runtime', () => {
  beforeEach(() => {
    document.body.innerHTML = '<div>ABC-001</div>';
    listener = undefined;
    vi.mocked(chrome.runtime.onMessage.addListener).mockImplementation((cb) => { listener = cb as Listener; });
    vi.mocked(getSettings).mockResolvedValue(settings());
  });
  afterEach(() => { cleanup?.(); cleanup = undefined; STATE.settings = null; STATE.records = {}; });

  it('recognizes codes without installing JavDB page enhancements', async () => {
    cleanup = await startEmbyContent(settings());
    expect(document.querySelector('.emby-video-link')?.textContent).toBe('ABC-001');
    expect(document.querySelector('[data-javdb-navbar-badge]')).toBeNull();
    expect(STATE.records).toEqual({});
  });

  it('cleans up when the page unloads during initial configuration', async () => {
    const starting = startEmbyContent(settings());
    window.dispatchEvent(new Event('beforeunload'));
    cleanup = await starting;
    expect(embyEnhancementManager.getStatus().initialized).toBe(false);
    document.body.innerHTML = '<div>XYZ-002</div>';
    await new Promise(done => setTimeout(done, 350));
    expect(document.querySelector('.emby-video-link')).toBeNull();
  });

  it('serializes a settings change received during initialization', async () => {
    const starting = startEmbyContent(settings());
    vi.mocked(getSettings).mockResolvedValue(settings(false));
    listener?.({ type: 'settings-updated' });
    cleanup = await starting;
    await vi.waitFor(() => expect(STATE.settings?.emby.recognitionEnabled).toBe(false));
    expect(embyEnhancementManager.getStatus().initialized).toBe(false);
  });

  it('updates settings before refreshing and disables new content recognition', async () => {
    cleanup = await startEmbyContent(settings());
    vi.mocked(getSettings).mockResolvedValue(settings(false));
    listener?.({ type: 'settings-updated' });
    await vi.waitFor(() => expect(STATE.settings?.emby.recognitionEnabled).toBe(false));
    document.body.innerHTML = '<div>XYZ-002</div>';
    await new Promise(resolve => setTimeout(resolve, 350));
    expect(document.querySelector('.emby-video-link')).toBeNull();
  });

  it('does not revive observers when a pending settings read resolves after disposal', async () => {
    cleanup = await startEmbyContent(settings());
    let resolve: (value: ReturnType<typeof settings>) => void = () => {};
    vi.mocked(getSettings).mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    listener?.({ type: 'settings-updated' });
    await Promise.resolve();
    cleanup(); cleanup = undefined;
    document.body.innerHTML = '<div>XYZ-002</div>';
    resolve(settings());
    await new Promise(done => setTimeout(done, 350));
    expect(document.querySelector('.emby-video-link')).toBeNull();
    expect(chrome.runtime.onMessage.removeListener).toHaveBeenCalled();
  });
});
