/**
 * @vitest-environment jsdom
 * @vitest-environment-options { "url": "https://javdb570.com/advanced_search?handleTop=1&handleType=all&type_value=&page=1" }
 * @file topAuthTokenPrivacy.test.ts
 * @description Top250 token 隐私存储迁移：迁移写入 / 删除旧键 / 回读搬迁 / 未命中不阻断，
 *              另覆盖搬迁失败不阻断与 token 过期清理两条回归路径。
 * @module tests/dom
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../apps/extension/src/platform/network/clientFetch', () => ({
  bgFetchJSON: vi.fn(),
}));
vi.mock('../../apps/extension/src/features/reviewUnlock', () => ({
  ReviewBreakerService: { generateSignature: vi.fn(async () => 'sig'), signedHeaders: vi.fn(async () => ({ 'x-jd-device': 'dev', 'x-jd-ts': '1', 'x-jd-nonce': 'n', 'x-jd-sign': 'sig' })) },
}));

import { appendSuperRankingTop250Page } from '../../apps/extension/src/features/rankings/superRankingNav';
import { getPrivacyStorage } from '../../apps/extension/src/features/privacy';
import { bgFetchJSON } from '../../apps/extension/src/platform/network/clientFetch';

/** 旧站点 localStorage 键（兼容搬迁来源）。 */
const LEGACY_KEY = 'jb_appAuthorization';
/** 隐私存储敏感配置键（PrivacyStorage 加前缀后，chrome.storage.local 中为 privacy_config_top_auth_token）。 */
const TOP_AUTH_CONFIG = 'top_auth_token';
const PRIVACY_STORE_KEY = 'privacy_config_top_auth_token';

type ChromeStorageMockOptions = {
  /** 为 true 时 chrome.storage.local.set 对 privacy_config_* 键抛错，模拟隐私存储写入失败。 */
  failPrivacyWrite?: boolean;
};

/** 装有状态 chrome.storage.local mock，供断言迁移写入与清除的真实落点。 */
function installChromeStorageMock(options: ChromeStorageMockOptions = {}): Map<string, unknown> {
  const store = new Map<string, unknown>();
  const failPrivacyWrite = options.failPrivacyWrite ?? false;
  Object.defineProperty(globalThis, 'chrome', {
    value: {
      runtime: { id: 'test-runtime', lastError: null },
      storage: {
        local: {
          get: vi.fn((keys: string | string[], callback: (result: Record<string, unknown>) => void) => {
            const result: Record<string, unknown> = {};
            for (const key of Array.isArray(keys) ? keys : [keys]) {
              if (store.has(key)) result[key] = store.get(key);
            }
            callback(result);
          }),
          set: vi.fn((payload: Record<string, unknown>, callback?: () => void) => {
            const entries = Object.entries(payload);
            if (failPrivacyWrite && entries.some(([key]) => key.startsWith('privacy_config_'))) {
              throw new Error('simulated privacy write failure');
            }
            for (const [key, value] of entries) store.set(key, value);
            callback?.();
          }),
          remove: vi.fn((keys: string[], callback?: () => void) => {
            for (const key of keys) store.delete(key);
            callback?.();
          }),
        },
      },
    },
    configurable: true,
  });
  return store;
}

/** 设定 Top250 接口返回（bgFetchJSON 外层包裹 API body，API body 自身再带 success/data）。 */
function mockTopFetchBody(body: unknown): void {
  (bgFetchJSON as unknown as { mockResolvedValue: (value: unknown) => void }).mockResolvedValue({
    success: true,
    status: 200,
    data: body,
  });
}

/** 读取首次 bgFetchJSON 调用的请求头。 */
function firstFetchHeaders(): Record<string, string> {
  const first = vi.mocked(bgFetchJSON).mock.calls[0]?.[0] as { headers?: Record<string, string> } | undefined;
  return first?.headers ?? {};
}

describe('Top250 token 隐私存储迁移', () => {
  beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML =
      '<div id="jdb-super-ranking-page"><div class="jdb-super-ranking-grid"></div><div class="jdb-super-ranking-pagination"></div></div>';
  });

  it('迁移写入：旧站点键 token 读取后加密写入隐私存储', async () => {
    const store = installChromeStorageMock();
    localStorage.setItem(LEGACY_KEY, 'legacy-token');
    mockTopFetchBody({ success: 1, data: { movies: [{ id: '1', number: 'S-001' }] } });

    const result = await appendSuperRankingTop250Page(1);

    expect(result.appended).toBe(1);
    expect(firstFetchHeaders().authorization).toBe('Bearer legacy-token');
    expect(store.has(PRIVACY_STORE_KEY)).toBe(true);
    expect(await getPrivacyStorage().loadSensitiveConfig<string>(TOP_AUTH_CONFIG)).toBe('legacy-token');
  });

  it('删除旧键：迁移成功后旧站点 localStorage 键被删除', async () => {
    installChromeStorageMock();
    localStorage.setItem(LEGACY_KEY, 'legacy-token');
    mockTopFetchBody({ success: 1, data: { movies: [{ id: '1', number: 'S-001' }] } });

    await appendSuperRankingTop250Page(1);

    expect(localStorage.getItem(LEGACY_KEY)).toBeNull();
  });

  it('回读搬迁：隐私存储命中时直接使用，不依赖也不重建旧键', async () => {
    installChromeStorageMock();
    // 模拟上一次迁移后的状态：token 已在隐私存储中。
    await getPrivacyStorage().saveSensitiveConfig(TOP_AUTH_CONFIG, 'privacy-token');
    mockTopFetchBody({ success: 1, data: { movies: [{ id: '1', number: 'S-001' }] } });

    await appendSuperRankingTop250Page(1);

    expect(firstFetchHeaders().authorization).toBe('Bearer privacy-token');
    expect(localStorage.getItem(LEGACY_KEY)).toBeNull();
  });

  it('未命中不阻断：两侧均无 token 时展示登录面板且不请求', async () => {
    installChromeStorageMock();

    const result = await appendSuperRankingTop250Page(1);

    expect(result.appended).toBe(0);
    expect(vi.mocked(bgFetchJSON)).not.toHaveBeenCalled();
    expect(document.querySelector('#jdb-super-ranking-login-user')).not.toBeNull();
  });

  it('搬迁失败不阻断：隐私存储写入失败时仍用旧键 token 并保留旧键', async () => {
    installChromeStorageMock({ failPrivacyWrite: true });
    localStorage.setItem(LEGACY_KEY, 'legacy-token');
    mockTopFetchBody({ success: 1, data: { movies: [{ id: '1', number: 'S-001' }] } });

    const result = await appendSuperRankingTop250Page(1);

    expect(result.appended).toBe(1);
    expect(firstFetchHeaders().authorization).toBe('Bearer legacy-token');
    // 搬迁失败保留旧键，供下次读取重试。
    expect(localStorage.getItem(LEGACY_KEY)).toBe('legacy-token');
  });

  it('token 过期：JWTVerificationError 清除隐私存储条目并回登录面板', async () => {
    installChromeStorageMock();
    await getPrivacyStorage().saveSensitiveConfig(TOP_AUTH_CONFIG, 'expired-token');
    mockTopFetchBody({ action: 'JWTVerificationError', message: '登录已过期' });

    const result = await appendSuperRankingTop250Page(1);

    expect(result.appended).toBe(0);
    expect(firstFetchHeaders().authorization).toBe('Bearer expired-token');
    expect(document.querySelector('#jdb-super-ranking-login-user')).not.toBeNull();
    expect(document.querySelector('.jdb-super-ranking-login-error')?.textContent).toContain('过期');
    // 过期后隐私存储条目被清空，再次翻页不复用失效 token。
    expect(await getPrivacyStorage().loadSensitiveConfig<string>(TOP_AUTH_CONFIG)).toBeNull();
    await appendSuperRankingTop250Page(1);
    expect(vi.mocked(bgFetchJSON)).toHaveBeenCalledTimes(1);
  });
});
