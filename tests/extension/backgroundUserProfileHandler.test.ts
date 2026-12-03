/**
 * @file backgroundUserProfileHandler.test.ts
 * @description background user profile message handler 测试
 * @module tests/extension
 */
import { describe, expect, it, vi } from 'vitest';
import {
  fetchUserProfileFromJavDB,
} from '../../apps/extension/src/apps/background/userProfileMessageHandler';
import { DOCUMENT_ONLY_ACCEPT } from '../../apps/extension/src/platform/network/documentRequestHeaders';

describe('background user profile message handler', () => {
  it('parses JavDB profile counts and profile fields from profile html', async () => {
    const html = `
      <a href="/users/profile">amixture</a>
      <a href="/users/want_watch_videos">想看 (97)</a>
      <a href="/users/watched_videos">看过 (4,166)</a>
      <span class="label">电邮地址:</span> user@example.com
      <span class="label">用户类型:</span> VIP
    `;
    const requestScheduler = {
      enqueue: vi.fn(async () => ({
        ok: true,
        status: 200,
        url: 'https://javdb.com/users/profile',
        text: async () => html,
      })),
    };
    const setValue = vi.fn();

    const profile = await fetchUserProfileFromJavDB({
      getValue: vi.fn(async () => ({ email: 'old@example.com' })),
      setValue,
      requestScheduler: requestScheduler as any,
      getJavDBRoute: vi.fn(async () => 'https://javdb.com'),
      now: () => 123456,
    });

    expect(profile).toEqual({
      email: 'user@example.com',
      username: 'amixture',
      userType: 'VIP',
      isLoggedIn: true,
      lastUpdated: 123456,
      serverStats: {
        wantCount: 97,
        watchedCount: 4166,
        lastSyncTime: 123456,
      },
    });
    expect(setValue).toHaveBeenCalledWith(expect.any(String), profile);
    expect(requestScheduler.enqueue).toHaveBeenCalledWith(
      'https://javdb.com/users/profile',
      expect.objectContaining({
        headers: expect.objectContaining({
          Accept: DOCUMENT_ONLY_ACCEPT,
        }),
      }),
    );
  });

  it('uses the configured JavDB route for profile requests and referer', async () => {
    const html = `
      <a href="/users/profile">amixture</a>
      <span class="label">电邮地址:</span> user@example.com
    `;
    const requestScheduler = {
      enqueue: vi.fn(async (url: string, options: RequestInit) => ({
        ok: true,
        status: 200,
        url,
        text: async () => html,
        requestOptions: options,
      })),
    };

    await fetchUserProfileFromJavDB({
      getValue: vi.fn(async () => null),
      setValue: vi.fn(),
      requestScheduler: requestScheduler as any,
      getJavDBRoute: vi.fn(async () => 'https://javdb570.com/'),
      now: () => 123456,
    });

    expect(requestScheduler.enqueue).toHaveBeenCalledWith(
      'https://javdb570.com/users/profile',
      expect.objectContaining({
        headers: expect.objectContaining({
          Referer: 'https://javdb570.com/',
        }),
      }),
    );
    expect(requestScheduler.enqueue).toHaveBeenCalledTimes(2);
  });

  it('throws when the profile page is not logged in', async () => {
    const requestScheduler = {
      enqueue: vi.fn(async () => ({
        ok: true,
        status: 200,
        url: 'https://javdb.com/login',
        text: async () => '<form>login</form>',
      })),
    };

    await expect(fetchUserProfileFromJavDB({
      getValue: vi.fn(async () => null),
      setValue: vi.fn(),
      requestScheduler: requestScheduler as any,
      now: () => 123456,
    })).rejects.toThrow('未登录 JavDB（请求被带到登录页）');
  });

  // 12-03 实勘原文：未带登录态请求 /users/profile 拿到的就是这个 86 字节
  const AUTH_GATE_BODY = 'window.openAuthModal ? window.openAuthModal(\'signin\') : window.location.href="/login";';

  it('账号页回的是一句"去登录"的脚本：不算读到账号页，也不许当成 0 想看 0 看过', async () => {
    const requestScheduler = {
      enqueue: vi.fn(async () => ({
        ok: true,
        status: 200,
        url: 'https://javdb.com/users/profile',
        text: async () => AUTH_GATE_BODY,
      })),
    };
    await expect(fetchUserProfileFromJavDB({
      getValue: vi.fn(async () => null),
      setValue: vi.fn(),
      requestScheduler: requestScheduler as any,
      fetchFromJavDBTab: vi.fn(async () => null),
      getJavDBRoute: vi.fn(async () => 'https://javdb.com'),
      now: () => 1,
    })).rejects.toThrow('未登录 JavDB（账号页要求先登录）');
  });

  it('页面里既没有账号页证据也没有登录提示：说没认出，不装作成功', async () => {
    const requestScheduler = {
      enqueue: vi.fn(async () => ({
        ok: true,
        status: 200,
        url: 'https://javdb.com/users/profile',
        text: async () => '<html><body>' + 'x'.repeat(2000) + '</body></html>',
      })),
    };
    await expect(fetchUserProfileFromJavDB({
      getValue: vi.fn(async () => null),
      setValue: vi.fn(),
      requestScheduler: requestScheduler as any,
      fetchFromJavDBTab: vi.fn(async () => null),
      getJavDBRoute: vi.fn(async () => 'https://javdb.com'),
      now: () => 1,
    })).rejects.toThrow('没认出登录状态');
  });

  it('线路不通、被拦、页面改版各有各的说法，不都算"未登录"', async () => {
    const notSent = {
      enqueue: vi.fn(async () => { throw new Error('net down'); }),
    };
    await expect(fetchUserProfileFromJavDB({
      getValue: vi.fn(async () => null),
      setValue: vi.fn(),
      requestScheduler: notSent as any,
      fetchFromJavDBTab: vi.fn(async () => null),
      now: () => 1,
    })).rejects.toThrow('请求没发出去：线路或网络不通');

    const blocked = {
      enqueue: vi.fn(async () => ({ ok: false, status: 403, url: 'https://javdb.com/users/profile', text: async () => '' })),
    };
    await expect(fetchUserProfileFromJavDB({
      getValue: vi.fn(async () => null),
      setValue: vi.fn(),
      requestScheduler: blocked as any,
      fetchFromJavDBTab: vi.fn(async () => null),
      now: () => 1,
    })).rejects.toThrow('账号页返回 HTTP 403');

    const blank = {
      enqueue: vi.fn(async () => ({ ok: true, status: 200, url: 'https://javdb.com/users/profile', text: async () => '' })),
    };
    await expect(fetchUserProfileFromJavDB({
      getValue: vi.fn(async () => null),
      setValue: vi.fn(),
      requestScheduler: blank as any,
      fetchFromJavDBTab: vi.fn(async () => null),
      now: () => 1,
    })).rejects.toThrow('账号页返回了空内容');
  });

  it('falls back to a JavDB page request when the background request is blocked', async () => {
    const html = `
      <a href="/users/profile">amixture</a>
      <a href="/users/want_watch_videos">想看 (2)</a>
      <span class="label">电邮地址:</span> user@example.com
    `;
    const requestScheduler = {
      enqueue: vi.fn(async () => ({
        ok: false,
        status: 403,
        url: 'https://javdb.com/users/profile',
        text: async () => 'Forbidden',
      })),
    };
    const fetchFromJavDBTab = vi.fn(async () => ({
      ok: true,
      status: 200,
      finalUrl: 'https://javdb.com/users/profile',
      html,
    }));

    const profile = await fetchUserProfileFromJavDB({
      getValue: vi.fn(async () => null),
      setValue: vi.fn(),
      requestScheduler: requestScheduler as any,
      getJavDBRoute: vi.fn(async () => 'https://javdb.com'),
      fetchFromJavDBTab,
      now: () => 123456,
    });

    expect(profile.email).toBe('user@example.com');
    expect(profile.serverStats.wantCount).toBe(2);
    expect(fetchFromJavDBTab).toHaveBeenCalledWith('https://javdb.com/users/profile');
  });
});
