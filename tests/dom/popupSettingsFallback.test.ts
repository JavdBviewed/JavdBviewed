/**
 * popup 缺 listEnhancement 时的兜底必须走单一默认源。
 * 2026-11-25 取证：旧实现内联了五份过时副本（硬编码 enableScrollPaging: false，
 * 且缺 sorting / categoryFilter / listDisplayControl / 演员水印等新键），其中四处之后
 * 紧跟 saveSettings —— 会把过时形状写盘固化，绕过 utils/config 的默认值。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';

const { storage } = vi.hoisted(() => ({
  storage: {
    getSettings: vi.fn(async () => ({ display: {} })),
    saveSettings: vi.fn(async () => {}),
  },
}));

vi.mock('../../apps/extension/src/utils/storage', () => storage);

const IDS = [
  'dashboard-button', 'theme-switcher-btn', 'helpBtn', 'image-search-button',
  'toggleWatchedContainer', 'toggleViewedContainer', 'toggleVRContainer',
  'toggleWantContainer', 'toggleHideInMediaLibraryContainer',
  'toggleHideRealWatchedContainer', 'toggleHideBlacklistedActorsContainer',
  'toggleHideNonFavoritedActorsContainer', 'toggleHideSubscribedActorsContainer',
  'volumeSlider', 'volumeValue', 'muteBtn', 'columnCountInput',
  'containerWidthSlider', 'containerWidthValue', 'resetListDisplayBtn',
];

async function bootPopup() {
  document.body.innerHTML = IDS.map((id) =>
    id === 'volumeSlider' || id === 'containerWidthSlider'
      ? `<input id="${id}" type="range" />`
      : id === 'muteBtn'
        ? `<button id="${id}"></button>`
        : `<div id="${id}"></div>`,
  ).join('');
  vi.stubGlobal('chrome', {
    storage: { local: { get: vi.fn(async () => ({})) }, onChanged: { addListener: vi.fn() } },
    tabs: {
      query: vi.fn((_q: unknown, cb: (t: unknown[]) => void) => cb([{ id: 42, url: 'https://javdb.com/v/ABC' }])),
      sendMessage: vi.fn(),
    },
  });
  await import('../../apps/extension/src/apps/popup/bootstrap');
  document.dispatchEvent(new Event('DOMContentLoaded'));
}

describe('popup 缺字段时的 listEnhancement 兜底', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
    vi.resetModules();
    storage.getSettings.mockClear();
    storage.saveSettings.mockClear();
  });

  it('兜底取自单一默认源，且不再自带过时的滚动翻页取值', async () => {
    await bootPopup();
    const slider = document.querySelector<HTMLInputElement>('#volumeSlider');
    await vi.waitFor(() => expect(slider?.value).toBe('20'));
    storage.saveSettings.mockClear();

    slider!.value = '65';
    slider!.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.waitFor(() => expect(storage.saveSettings).toHaveBeenCalled(), { timeout: 3000 });

    const saved = storage.saveSettings.mock.calls.at(-1)?.[0] as {
      listEnhancement: Record<string, unknown>;
    };
    const canonical = DEFAULT_SETTINGS.listEnhancement as Record<string, unknown>;

    // 旧内联副本缺的键必须补齐（单一默认源的形状）
    for (const key of ['sorting', 'categoryFilter', 'listDisplayControl', 'enableActorWatermark']) {
      expect(saved.listEnhancement).toHaveProperty(key);
    }
    // 除被滑杆改掉的音量外，兜底结果与 config 默认逐项相等
    expect({ ...saved.listEnhancement, previewVolume: canonical.previewVolume }).toEqual(canonical);
    // 显式钉住：兜底不得再自行写死 enableScrollPaging 的取值
    expect(saved.listEnhancement.enableScrollPaging).toBe(canonical.enableScrollPaging);
  });
});
