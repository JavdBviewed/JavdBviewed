import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../media/mediaWatchEvidence', () => ({
  revokeWatchEvidence: vi.fn(async () => {}),
  reportWatchProgress: vi.fn(async () => ({
    source: 'emby',
    percent: 50,
    watched: false,
    lastPlayedAt: 1000,
  })),
}));

vi.mock('../../mediaCleanup/mediaCleanupStorage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../mediaCleanup/mediaCleanupStorage')>();
  return {
    ...actual,
    enqueueCompletedPlayback: vi.fn(async () => ({ added: true, state: {} })),
  };
});

import {
  getEntryServerIndexKey,
  getServerIndexKey,
  handleEmbyLibraryCheckCodes,
  handleEmbyLibraryGetItemDetail,
  handleEmbyLibraryListFolders,
  handleEmbyLibraryReportProgress,
  handleEmbyLibraryResolveStream,
  handleEmbyLibrarySetPlayed,
  handleEmbyLibrarySync,
  handleEmbyUserLogin,
} from './handlers';
import { reportWatchProgress, revokeWatchEvidence } from '../../media/mediaWatchEvidence';
import { enqueueCompletedPlayback } from '../../mediaCleanup/mediaCleanupStorage';
import type { EmbyLibraryState, EmbyMediaServer } from '../types';

type FetchImpl = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
type FetchMock = ReturnType<typeof vi.fn<FetchImpl>>;

const server: EmbyMediaServer = {
  id: 'main',
  type: 'emby',
  name: 'Main',
  url: 'http://media.local:8096/',
  apiKey: 'api-secret',
  enabled: true,
};

function createFetchMock(impl: FetchImpl): FetchMock {
  return vi.fn<FetchImpl>(impl);
}

function createDeps(fetchImpl: typeof fetch, storedState: EmbyLibraryState = { entries: {}, updatedAt: 0 }) {
  return {
    getSettings: vi.fn(async () => ({
      emby: {
        mediaServers: [server],
        libraryStatus: {
          enabled: true,
          showOnList: true,
          showOnDetail: true,
        },
      },
    })),
    getState: vi.fn(async () => storedState),
    saveState: vi.fn(async () => {}),
    saveSettings: vi.fn(async () => {}),
    fetchImpl,
    now: vi.fn(() => 1000),
  };
}

describe('emby library background handlers', () => {
  it('reads Jellyfin 12 items through /Items with a userId query', async () => {
    const sendResponse = vi.fn();
    const jfServer: EmbyMediaServer = { ...server, type: 'jellyfin', accessToken: 'user-token', userId: 'user-1' };
    const fetchImpl = createFetchMock(async () => new Response(JSON.stringify({ Items: [] }), { status: 200 }));
    const deps = { ...createDeps(fetchImpl), getSettings: vi.fn(async () => ({ emby: { mediaServers: [jfServer], libraryStatus: { enabled: true } } })) };
    await handleEmbyLibrarySync({ manual: true }, sendResponse, deps);
    const url = new URL(String(fetchImpl.mock.calls[0][0]));
    expect(url.pathname).toBe('/Items');
    expect(url.searchParams.get('UserId')).toBe('user-1');
    expect(url.searchParams.get('Fields')?.split(',')).toEqual(['Path']);
  });

  it('lists Jellyfin media folders with a login token when no API key is configured', async () => {
    const sendResponse = vi.fn();
    const jfServer: EmbyMediaServer = { ...server, type: 'jellyfin', apiKey: '', accessToken: 'user-token', userId: 'user-1' };
    const fetchImpl = createFetchMock(async () => new Response(JSON.stringify({ Items: [{ Id: 'library-1', Name: 'Movies' }] }), { status: 200 }));
    const deps = { ...createDeps(fetchImpl), getSettings: vi.fn(async () => ({ emby: { mediaServers: [jfServer] } })) };
    await handleEmbyLibraryListFolders({ serverId: 'main' }, sendResponse, deps);
    expect(fetchImpl).toHaveBeenCalled();
    expect(new URL(String(fetchImpl.mock.calls[0][0])).pathname).toBe('/Users/user-1/Views');
    expect(new URL(String(fetchImpl.mock.calls[0][0])).searchParams.has('api_key')).toBe(false);
    expect(fetchImpl.mock.calls[0][1]?.headers).toMatchObject({ Authorization: expect.stringContaining('Token="user-token"') });
  });

  it.each([true, false])('marks Jellyfin 12 played=%s with the user session endpoint', async (played) => {
    const sendResponse = vi.fn();
    const jfServer: EmbyMediaServer = { ...server, type: 'jellyfin', accessToken: 'user-token', userId: 'user-1' };
    const fetchImpl = createFetchMock(async () => new Response('{}', { status: 200 }));
    const deps = { ...createDeps(fetchImpl), getSettings: vi.fn(async () => ({ emby: { mediaServers: [jfServer] } })) };
    await handleEmbyLibrarySetPlayed({ itemId: 'movie-1', serverUrl: server.url, played }, sendResponse, deps);
    const url = new URL(String(fetchImpl.mock.calls[0][0]));
    expect(url.pathname).toBe('/UserPlayedItems/movie-1');
    expect(url.searchParams.get('userId')).toBe('user-1');
    expect(fetchImpl.mock.calls[0][1]?.method).toBe(played ? 'POST' : 'DELETE');
    expect(sendResponse).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
  });

  it('writes Jellyfin 12 user data through its API key endpoint', async () => {
    const sendResponse = vi.fn();
    const jfServer: EmbyMediaServer = { ...server, type: 'jellyfin', userId: 'user-1' };
    const fetchImpl = createFetchMock(async () => new Response('{}', { status: 200 }));
    const deps = { ...createDeps(fetchImpl), getSettings: vi.fn(async () => ({ emby: { mediaServers: [jfServer] } })) };
    await handleEmbyLibrarySetPlayed({ itemId: 'movie-1', serverUrl: server.url, played: true }, sendResponse, deps);
    const url = new URL(String(fetchImpl.mock.calls[0][0]));
    expect(url.pathname).toBe('/UserItems/movie-1/UserData');
    expect(url.searchParams.get('userId')).toBe('user-1');
    expect(url.searchParams.get('api_key')).toBe('api-secret');
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('syncs enabled servers and saves a redacted library state', async () => {
    const sendResponse = vi.fn();
    const fetchImpl = createFetchMock(async () => new Response(JSON.stringify({
      Items: [
        {
          Id: 'item-1',
          Name: 'ABC-101 Sample',
          Path: '/movies/ABC-101.mkv',
          ImageTags: { Primary: 'cover-tag' },
        },
      ],
    }), { status: 200 }));
    const deps = createDeps(fetchImpl);

    await handleEmbyLibrarySync({ manual: true }, sendResponse, deps);

    expect(fetchImpl).toHaveBeenCalledWith(
      'http://media.local:8096/Items?Recursive=true&IncludeItemTypes=Movie&Fields=Path%2CImageTags%2CPrimaryImageTag%2CBackdropImageTags%2CUserData%2CRunTimeTicks&Limit=500&StartIndex=0&api_key=api-secret',
      expect.objectContaining({ method: 'GET' }),
    );
    expect(deps.saveState).toHaveBeenCalledWith(expect.objectContaining({
      updatedAt: 1000,
      serverResults: [
        expect.objectContaining({ serverId: 'main', success: true, itemCount: 1 }),
      ],
    }));
    const savedState = deps.saveState.mock.calls[0][0] as EmbyLibraryState;
    expect(savedState.entries['ABC-101'][0]).toMatchObject({
      serverName: 'Main',
      serverUrl: 'http://media.local:8096',
      itemId: 'item-1',
    });
    expect(savedState.entries['ABC-101'][0].coverImageUrl).toContain(
      'http://media.local:8096/Items/item-1/Images/Primary?',
    );
    expect(savedState.entries['ABC-101'][0].coverImageUrl).toContain('api_key=api-secret');
    expect(savedState.entries['ABC-101'][0].coverImageUrl).toContain('tag=cover-tag');
    // api_key 会出现在封面 URL 中，但响应其它字段不应泄露
    expect(JSON.stringify(savedState.serverResults)).not.toContain('api-secret');
    expect(sendResponse).toHaveBeenCalledWith({
    canceled: false,
      success: true,
      synced: 1,
      failed: 0,
      serverResults: [
        expect.objectContaining({
          serverId: 'main',
          success: true,
          itemCount: 1,
          indexedCount: 1,
        }),
      ],
    });
  });

  describe('fetchAllMediaItems 分页（全量同步）', () => {
    function makeItems(prefix: string, from: number, count: number) {
      return Array.from({ length: count }, (_, i) => {
        const n = from + i;
        return {
          Id: `${prefix}-${n}`,
          Name: `MOV-${String(n).padStart(4, '0')} Sample`,
          Path: `/movies/MOV-${String(n).padStart(4, '0')}.mkv`,
        };
      });
    }

    it('按 500 条一页拉取并拼装完整结果', async () => {
      const sendResponse = vi.fn();
      const all = makeItems('pg', 1, 1201);
      const fetchImpl = createFetchMock(async (input: RequestInfo | URL) => {
        const url = new URL(String(input));
        const start = Number(url.searchParams.get('StartIndex') ?? '0');
        const limit = Number(url.searchParams.get('Limit') ?? '0');
        const slice = all.slice(start, start + limit);
        return new Response(JSON.stringify({
          Items: slice,
          TotalRecordCount: all.length,
        }), { status: 200 });
      });
      const deps = createDeps(fetchImpl);

      await handleEmbyLibrarySync({ manual: true }, sendResponse, deps);

      // 1201 条 → 500 + 500 + 201，共 3 次请求
      expect(fetchImpl).toHaveBeenCalledTimes(3);
      const startIndexes = fetchImpl.mock.calls
        .map(([url]) => new URL(String(url)).searchParams.get('StartIndex'));
      expect(startIndexes).toEqual(['0', '500', '1000']);
      for (const [url] of fetchImpl.mock.calls) {
        const u = new URL(String(url));
        expect(u.searchParams.get('Limit')).toBe('500');
        expect(u.searchParams.get('Fields')).not.toContain('PrimaryImageAspectRatio');
      }
      const savedState = deps.saveState.mock.calls[0][0] as EmbyLibraryState;
      // 代码可解析的条目全部入库
      expect(Object.keys(savedState.entries).length).toBe(1201);
      expect(savedState.entries['MOV-0001']).toBeDefined();
      expect(savedState.entries['MOV-1201']).toBeDefined();
    });

    it('小库（不足一页）只发一次请求', async () => {
      const sendResponse = vi.fn();
      const fetchImpl = createFetchMock(async () => new Response(JSON.stringify({
        Items: makeItems('sm', 1, 80),
        TotalRecordCount: 80,
      }), { status: 200 }));
      const deps = createDeps(fetchImpl);

      await handleEmbyLibrarySync({ manual: true }, sendResponse, deps);

      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(new URL(String(fetchImpl.mock.calls[0][0])).searchParams.get('StartIndex')).toBe('0');
    });

    it('跨页重复条目按 Id 去重', async () => {
      const sendResponse = vi.fn();
      const overlap = { Id: 'dup-1', Name: 'MOV-0500 Sample', Path: '/movies/MOV-0500.mkv' };
      const fetchImpl = createFetchMock(async (input: RequestInfo | URL) => {
        const start = Number(new URL(String(input)).searchParams.get('StartIndex') ?? '0');
        if (start === 0) {
          return new Response(JSON.stringify({
            Items: [...makeItems('pg', 1, 499), overlap],
            TotalRecordCount: 1000,
          }), { status: 200 });
        }
        return new Response(JSON.stringify({
          Items: [overlap, ...makeItems('pg', 501, 499)],
          TotalRecordCount: 1000,
        }), { status: 200 });
      });
      const deps = createDeps(fetchImpl);

      await handleEmbyLibrarySync({ manual: true }, sendResponse, deps);

      expect(fetchImpl).toHaveBeenCalledTimes(2);
      const savedState = deps.saveState.mock.calls[0][0] as EmbyLibraryState;
      expect(savedState.entries['MOV-0500']).toHaveLength(1);
      expect(Object.keys(savedState.entries).length).toBe(999);
    });

    it('中间页失败时整体失败，保留上一次的索引', async () => {
      const sendResponse = vi.fn();
      const previousState: EmbyLibraryState = {
        entries: {
          'OLD-100': [{
            serverType: 'emby',
            serverName: 'Main',
            serverUrl: 'http://media.local:8096',
            itemId: 'old-1',
            itemName: 'OLD-100',
            updatedAt: 100,
          }],
        },
        updatedAt: 100,
        serverResults: [],
      };
      const fetchImpl = createFetchMock(async (input: RequestInfo | URL) => {
        const start = Number(new URL(String(input)).searchParams.get('StartIndex') ?? '0');
        if (start === 0) {
          return new Response(JSON.stringify({
            Items: makeItems('pg', 1, 500),
            TotalRecordCount: 1200,
          }), { status: 200 });
        }
        return new Response('boom', { status: 500 });
      });
      const deps = createDeps(fetchImpl, previousState);

      await handleEmbyLibrarySync({ manual: true }, sendResponse, deps);

      expect(fetchImpl).toHaveBeenCalledTimes(2);
      const savedState = deps.saveState.mock.calls[0][0] as EmbyLibraryState;
      // 失败页之后的部分不能入库，旧条目必须保留
      expect(savedState.entries['OLD-100']).toBeDefined();
      expect(Object.keys(savedState.entries).length).toBe(1);
      expect(sendResponse).toHaveBeenCalledWith(expect.objectContaining({ success: false, synced: 0, failed: 1 }));
    });

    it('服务端总量异常时以空页终止，不死循环', async () => {
      const sendResponse = vi.fn();
      const fetchImpl = createFetchMock(async (input: RequestInfo | URL) => {
        const start = Number(new URL(String(input)).searchParams.get('StartIndex') ?? '0');
        if (start === 0) {
          return new Response(JSON.stringify({
            Items: makeItems('pg', 1, 500),
            TotalRecordCount: 999999,
          }), { status: 200 });
        }
        return new Response(JSON.stringify({ Items: [], TotalRecordCount: 0 }), { status: 200 });
      });
      const deps = createDeps(fetchImpl);

      await handleEmbyLibrarySync({ manual: true }, sendResponse, deps);

      expect(fetchImpl).toHaveBeenCalledTimes(2);
      const savedState = deps.saveState.mock.calls[0][0] as EmbyLibraryState;
      expect(Object.keys(savedState.entries).length).toBe(500);
    });
  });

  it('搜索路径（check codes）不分页，请求不带 Limit/StartIndex', async () => {
    const sendResponse = vi.fn();
    const fetchImpl = createFetchMock(async () => new Response(JSON.stringify({
      Items: [],
    }), { status: 200 }));
    const deps = createDeps(fetchImpl);

    await handleEmbyLibraryCheckCodes({ codes: ['abc-201'] }, sendResponse, deps);

    expect(fetchImpl.mock.calls.length).toBeGreaterThan(0);
    for (const [url] of fetchImpl.mock.calls) {
      const u = new URL(String(url));
      expect(u.searchParams.get('Limit')).toBeNull();
      expect(u.searchParams.get('StartIndex')).toBeNull();
      expect(u.searchParams.get('SearchTerm')).toBeTruthy();
    }
  });

  it('updates cleanup and deletion history after a successful server sync', async () => {
    const sendResponse = vi.fn();
    const fetchImpl = createFetchMock(async () => new Response(JSON.stringify({
      Items: [{
        Id: 'item-watched',
        Name: 'ABC-111',
        Path: '/movies/ABC-111.mkv',
        UserData: { Played: true, PlayedPercentage: 100 },
        RunTimeTicks: 100,
      }],
    }), { status: 200 }));
    const processCleanupSync = vi.fn(async () => ({
      enqueuedCount: 2,
      baselineCount: 5,
    }));
    const deps = { ...createDeps(fetchImpl), processCleanupSync };

    await handleEmbyLibrarySync({ manual: true }, sendResponse, deps);

    expect(processCleanupSync).toHaveBeenCalledWith(expect.objectContaining({
      successfulServerKeys: new Set(['emby:http://media.local:8096']),
      now: 1000,
    }));
    expect(sendResponse).toHaveBeenCalledWith(expect.objectContaining({
      newCleanupItems: 2,
      historicalWatchedCandidates: 5,
    }));
  });

  it('resolves the configured API-key username and saves user-scoped played state', async () => {
    const sendResponse = vi.fn();
    const usernameServer: EmbyMediaServer = {
      ...server,
      name: 'Emby-134',
      username: 'ryen',
      libraryIds: ['library-1'],
    };
    const fetchImpl = createFetchMock(async (input) => {
      const url = String(input);
      if (url.includes('/Users?')) {
        return new Response(JSON.stringify([{
          Id: 'user-ryen',
          Name: 'ryen',
          Policy: { IsDisabled: false },
        }]), { status: 200 });
      }
      if (url.includes('/Users/user-ryen/Items?')) {
        return new Response(JSON.stringify({
          Items: [{
            Id: 'item-mida-440',
            Name: 'MIDA-440',
            Path: '/movies/MIDA-440/MIDA-440.mkv',
            RunTimeTicks: 7_200_000_000,
            UserData: {
              Played: true,
              PlayCount: 1,
              PlaybackPositionTicks: 0,
              LastPlayedDate: '2026-07-13T15:07:37.0000000Z',
            },
          }],
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ Items: [] }), { status: 200 });
    });
    const deps = {
      ...createDeps(fetchImpl),
      getSettings: vi.fn(async () => ({
        emby: {
          mediaServers: [usernameServer],
          libraryStatus: { enabled: true, showOnList: true, showOnDetail: true },
        },
      })),
    };

    await handleEmbyLibrarySync({ manual: true }, sendResponse, deps);

    const savedState = deps.saveState.mock.calls[0][0] as EmbyLibraryState;
    expect(fetchImpl).toHaveBeenCalledWith(
      expect.stringContaining('/Users?'),
      expect.objectContaining({ method: 'GET' }),
    );
    expect(fetchImpl).toHaveBeenCalledWith(
      expect.stringContaining('/Users/user-ryen/Items?'),
      expect.objectContaining({ method: 'GET' }),
    );
    expect(savedState.entries['MIDA-440'][0].userData).toMatchObject({
      played: true,
      percent: 100,
    });
  });

  it('keeps previous successful entries when a server returns 401', async () => {
    const sendResponse = vi.fn();
    const fetchImpl = createFetchMock(async () => new Response('unauthorized', { status: 401 }));
    const previousState: EmbyLibraryState = {
      entries: {
        'ABC-102': [{
          serverType: 'emby',
          serverName: 'Main',
          serverUrl: 'http://media.local:8096',
          itemId: 'old-item',
          itemName: 'ABC-102',
          updatedAt: 500,
        }],
      },
      updatedAt: 500,
    };
    const deps = createDeps(fetchImpl, previousState);

    await handleEmbyLibrarySync({ manual: true }, sendResponse, deps);

    expect(deps.saveState).toHaveBeenCalledWith(expect.objectContaining({
      entries: previousState.entries,
      serverResults: [
        expect.objectContaining({ serverId: 'main', success: false, error: 'API Key 错误' }),
      ],
    }));
    expect(sendResponse).toHaveBeenCalledWith({
    canceled: false,
      success: false,
      synced: 0,
      failed: 1,
      error: 'API Key 错误',
      serverResults: [
        expect.objectContaining({ serverId: 'main', success: false, error: 'API Key 错误' }),
      ],
    });
  });

  it('returns per-server diagnostics for manual sync failures', async () => {
    const sendResponse = vi.fn();
    const fetchImpl = createFetchMock(async () => new Response('unauthorized', { status: 401 }));
    const deps = createDeps(fetchImpl);

    await handleEmbyLibrarySync({ manual: true }, sendResponse, deps);

    expect(sendResponse).toHaveBeenCalledWith({
    canceled: false,
      success: false,
      synced: 0,
      failed: 1,
      error: 'API Key 错误',
      serverResults: [
        expect.objectContaining({
          serverId: 'main',
          serverName: 'Main',
          serverType: 'emby',
          success: false,
          error: 'API Key 错误',
        }),
      ],
    });
  });

  it('fails fast with credential guidance when the server has no usable credentials (no request sent)', async () => {
    const sendResponse = vi.fn();
    const fetchImpl = createFetchMock(async () => new Response('{}', { status: 200 }));
    const deps = createDeps(fetchImpl);
    (deps.getSettings as any).mockImplementation(async () => ({
      emby: {
        mediaServers: [{
          id: 'acct-only',
          type: 'emby',
          name: 'AccountOnly',
          url: 'http://media.local:8096/',
          username: 'alice',
          password: 'secret',
          enabled: true,
        }],
        libraryStatus: { enabled: true, showOnList: true, showOnDetail: true },
      },
    }));

    await handleEmbyLibrarySync({ manual: true }, sendResponse, deps);

    // 守卫：无 accessToken 也无 API Key → 不发无鉴权请求
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(sendResponse).toHaveBeenCalledWith(expect.objectContaining({
      success: false,
      synced: 0,
      failed: 1,
      error: expect.stringContaining('未配置凭据'),
      serverResults: [
        expect.objectContaining({
          serverId: 'acct-only',
          success: false,
          error: expect.stringContaining('未配置凭据'),
        }),
      ],
    }));
  });

  it('preserves the last successful index timestamp when every server fails', async () => {
    const sendResponse = vi.fn();
    const fetchImpl = createFetchMock(async () => new Response('server error', { status: 500 }));
    const previousState: EmbyLibraryState = {
      entries: {
        'ABC-103': [{
          serverType: 'emby',
          serverName: 'Main',
          serverUrl: 'http://media.local:8096',
          itemId: 'old-item',
          itemName: 'ABC-103',
          updatedAt: 500,
        }],
      },
      updatedAt: 500,
    };
    const deps = createDeps(fetchImpl, previousState);

    await handleEmbyLibrarySync({ manual: true }, sendResponse, deps);

    expect(deps.saveState).toHaveBeenCalledWith(expect.objectContaining({
      entries: previousState.entries,
      updatedAt: 500,
      serverResults: [
        expect.objectContaining({ serverId: 'main', success: false, error: '连接失败 (500)' }),
      ],
    }));
    expect(sendResponse).toHaveBeenCalledWith({
    canceled: false,
      success: false,
      synced: 0,
      failed: 1,
      error: '连接失败 (500)',
      serverResults: [
        expect.objectContaining({ serverId: 'main', success: false, error: '连接失败 (500)' }),
      ],
    });
  });

  it('times out stalled media server requests and keeps the previous index', async () => {
    vi.useFakeTimers();
    try {
      const sendResponse = vi.fn();
      const fetchImpl = createFetchMock((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        });
      }));
      const previousState: EmbyLibraryState = {
        entries: {
          'ABC-104': [{
            serverType: 'emby',
            serverName: 'Main',
            serverUrl: 'http://media.local:8096',
            itemId: 'old-item',
            itemName: 'ABC-104',
            updatedAt: 500,
          }],
        },
        updatedAt: 500,
      };
      const deps = createDeps(fetchImpl, previousState);

      const syncPromise = handleEmbyLibrarySync({ manual: true }, sendResponse, deps);
      await vi.advanceTimersByTimeAsync(45000);
      await syncPromise;

      expect(deps.saveState).toHaveBeenCalledWith(expect.objectContaining({
        entries: previousState.entries,
        updatedAt: 500,
        serverResults: [
          expect.objectContaining({ success: false, error: '连接超时' }),
        ],
      }));
      expect(sendResponse).toHaveBeenCalledWith({
        canceled: false,
        success: false,
        synced: 0,
        failed: 1,
        error: '连接超时',
        serverResults: [
          expect.objectContaining({ serverId: 'main', success: false, error: '连接超时' }),
        ],
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('replaces previous entries for the same server URL after a server is renamed', async () => {
    const sendResponse = vi.fn();
    const fetchImpl = createFetchMock(async () => new Response(JSON.stringify({
      Items: [
        { Id: 'new-item', Name: 'ABC-105 Renamed Server Hit', Path: '/movies/ABC-105.mkv' },
      ],
    }), { status: 200 }));
    const previousState: EmbyLibraryState = {
      entries: {
        'ABC-105': [{
          serverType: 'emby',
          serverName: 'Old Name',
          serverUrl: 'http://media.local:8096',
          itemId: 'old-item',
          itemName: 'ABC-105',
          updatedAt: 500,
        }],
      },
      updatedAt: 500,
    };
    const deps = createDeps(fetchImpl, previousState);

    await handleEmbyLibrarySync({ manual: true }, sendResponse, deps);

    const savedState = deps.saveState.mock.calls[0][0] as EmbyLibraryState;
    expect(savedState.entries['ABC-105']).toHaveLength(1);
    expect(savedState.entries['ABC-105'][0]).toMatchObject({
      serverName: 'Main',
      itemId: 'new-item',
    });
  });

  it('checks duplicate codes once with search variants and filters noisy server results', async () => {
    const sendResponse = vi.fn();
    const fetchImpl = createFetchMock(async (input: RequestInfo | URL) => {
      const searchTerm = new URL(String(input)).searchParams.get('SearchTerm');
      const itemsByTerm: Record<string, unknown[]> = {
        'ABC-201': [
          { Id: 'item-201', Name: 'ABC-201 Search Hit', Path: '/movies/ABC-201.mkv' },
          { Id: 'noise-999', Name: 'ABC-999 Noisy Hit', Path: '/movies/ABC-999.mkv' },
        ],
        ABC201: [
          { Id: 'item-201', Name: 'ABC-201 Search Hit', Path: '/movies/ABC-201.mkv' },
          { Id: 'item-201-compact', Name: 'ABC201 Compact Hit', Path: '/movies/ABC201.mkv' },
        ],
      };

      return new Response(JSON.stringify({
        Items: itemsByTerm[searchTerm || ''] || [],
      }), { status: 200 });
    });
    const deps = createDeps(fetchImpl);

    await handleEmbyLibraryCheckCodes({ codes: ['abc-201', 'ABC_201'] }, sendResponse, deps);

    expect(fetchImpl).toHaveBeenCalledTimes(6);
    expect(fetchImpl.mock.calls.map(([url]) => new URL(String(url)).searchParams.get('SearchTerm'))).toEqual([
      'ABC-201',
      'ABC201',
      'ABC_201',
      'abc-201',
      'abc201',
      'abc_201',
    ]);
    expect(deps.saveState).toHaveBeenCalledWith(expect.objectContaining({
      entries: expect.objectContaining({
        'ABC-201': [
          expect.objectContaining({ itemId: 'item-201' }),
          expect.objectContaining({ itemId: 'item-201-compact' }),
        ],
      }),
    }));
    const savedState = deps.saveState.mock.calls[0][0] as EmbyLibraryState;
    expect(savedState.entries['ABC-201'].map((entry) => entry.itemId)).toEqual([
      'item-201',
      'item-201-compact',
    ]);
    expect(sendResponse).toHaveBeenCalledWith(expect.objectContaining({
      success: true,
      checked: 1,
      matches: {
        'ABC-201': [
          expect.objectContaining({ itemId: 'item-201' }),
          expect.objectContaining({ itemId: 'item-201-compact' }),
        ],
      },
    }));
  });


  it('syncs only the selected media server when serverId is provided', async () => {
    const sendResponse = vi.fn();
    const secondaryServer: EmbyMediaServer = {
      ...server,
      id: 'second',
      type: 'jellyfin',
      name: 'Second JF',
      url: 'http://jf.local:8096/',
      apiKey: 'jf-secret',
    };
    const fetchImpl = createFetchMock(async (input) => {
      const url = String(input);
      if (url.startsWith('http://jf.local:8096/')) {
        return new Response(JSON.stringify({
          Items: [{ Id: 'jf-item-1', Name: 'JF-001 Selected', Path: '/m/JF-001.mkv' }],
        }), { status: 200 });
      }
      throw new Error(`unexpected server fetched: ${url}`);
    });
    const previousState: EmbyLibraryState = {
      entries: {
        'ABC-101': [{
          serverType: 'emby',
          serverName: 'Main',
          serverUrl: 'http://media.local:8096',
          itemId: 'main-old',
          itemName: 'ABC-101',
          updatedAt: 500,
        }],
        'JF-OLD': [{
          serverType: 'jellyfin',
          serverName: 'Second JF',
          serverUrl: 'http://jf.local:8096',
          itemId: 'jf-old',
          itemName: 'JF-OLD',
          updatedAt: 500,
        }],
      },
      updatedAt: 500,
    };
    const deps = {
      ...createDeps(fetchImpl, previousState),
      getSettings: vi.fn(async () => ({
        emby: {
          mediaServers: [server, secondaryServer],
          libraryStatus: { enabled: true, showOnList: true, showOnDetail: true },
        },
      })),
    };

    await handleEmbyLibrarySync({ manual: true, serverId: 'second' }, sendResponse, deps);

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(String(fetchImpl.mock.calls[0][0])).toContain('http://jf.local:8096/Items?');
    const savedState = deps.saveState.mock.calls[0][0] as EmbyLibraryState;
    expect(savedState.entries['ABC-101']).toEqual(previousState.entries['ABC-101']);
    expect(savedState.entries['JF-OLD']).toBeUndefined();
    expect(savedState.entries['JF-001'][0]).toMatchObject({
      serverType: 'jellyfin',
      serverName: 'Second JF',
      itemId: 'jf-item-1',
    });
    expect(sendResponse).toHaveBeenCalledWith(expect.objectContaining({
      success: true,
      synced: 1,
      failed: 0,
      serverResults: [expect.objectContaining({ serverId: 'second', success: true })],
    }));
  });

  it('scopes movie fetch to selected library ParentIds when configured', async () => {
    const sendResponse = vi.fn();
    const fetchImpl = createFetchMock(async (input) => {
      const url = String(input);
      if (url.includes('ParentId=lib-movies')) {
        return new Response(JSON.stringify({
          Items: [{ Id: 'm1', Name: 'MOV-1', Path: '/m/MOV-1.mkv' }],
        }), { status: 200 });
      }
      if (url.includes('ParentId=')) {
        return new Response(JSON.stringify({ Items: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({
        Items: [
          { Id: 'm1', Name: 'MOV-1', Path: '/m/MOV-1.mkv' },
          { Id: 't1', Name: 'TV-1', Path: '/t/TV-1.mkv' },
        ],
      }), { status: 200 });
    });
    const scopedServer: EmbyMediaServer = {
      ...server,
      libraryIds: ['lib-movies'],
    };
    const deps = {
      ...createDeps(fetchImpl),
      getSettings: vi.fn(async () => ({
        emby: {
          mediaServers: [scopedServer],
          libraryStatus: { enabled: true, showOnList: true, showOnDetail: true },
        },
      })),
    };

    await handleEmbyLibrarySync({ manual: true }, sendResponse, deps);

    const calledUrls = fetchImpl.mock.calls.map((c) => String(c[0]));
    expect(calledUrls.some((u) => u.includes('ParentId=lib-movies'))).toBe(true);
    expect(deps.saveState).toHaveBeenCalled();
    const saved = deps.saveState.mock.calls[0][0] as EmbyLibraryState;
    expect(Object.keys(saved.entries)).toContain('MOV-1');
  });

  it('rejects played writes without a configured media user', async () => {
    const sendResponse = vi.fn();
    const fetchImpl = createFetchMock(async () => new Response('{}', { status: 200 }));
    const previousState: EmbyLibraryState = {
      entries: {
        'ABC-300': [{
          serverType: 'emby',
          serverName: 'Main',
          serverUrl: 'http://media.local:8096',
          itemId: 'item-300',
          itemName: 'ABC-300',
          userData: {
            played: false,
            positionTicks: 10,
            runtimeTicks: 100,
            percent: 10,
            lastPlayedAt: 0,
          },
          updatedAt: 500,
        }],
      },
      updatedAt: 500,
    };
    const deps = createDeps(fetchImpl, previousState);

    await handleEmbyLibrarySetPlayed(
      {
        itemId: 'item-300',
        serverUrl: 'http://media.local:8096/',
        played: true,
      },
      sendResponse,
      deps,
    );

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(deps.saveState).not.toHaveBeenCalled();
    expect(reportWatchProgress).not.toHaveBeenCalled();
    expect(sendResponse).toHaveBeenCalledWith({
      success: false,
      error: '请在资料库来源中配置用户名或登录用户账号后再写回观看状态',
    });
    // 负锁（10-15 更名）：错误串旧词「媒体库来源」不得残留
    expect(String(sendResponse.mock.calls[0]?.[0]?.error)).not.toContain('媒体库');
  });

  it('writes played flag via user session PlayedItems', async () => {
    const sendResponse = vi.fn();
    const fetchImpl = createFetchMock(async () => new Response('{}', { status: 200 }));
    const previousState: EmbyLibraryState = {
      entries: {
        'ABC-301': [{
          serverType: 'emby',
          serverName: 'Main',
          serverUrl: 'http://media.local:8096',
          itemId: 'item-301',
          itemName: 'ABC-301',
          updatedAt: 500,
        }],
      },
      updatedAt: 500,
    };
    const sessionServer: EmbyMediaServer = {
      ...server,
      accessToken: 'user-token',
      userId: 'user-1',
    };
    const deps = {
      ...createDeps(fetchImpl, previousState),
      getSettings: vi.fn(async () => ({
        emby: {
          mediaServers: [sessionServer],
          libraryStatus: { enabled: true, showOnList: true, showOnDetail: true },
        },
      })),
    };

    await handleEmbyLibrarySetPlayed(
      {
        itemId: 'item-301',
        serverUrl: 'http://media.local:8096/',
        played: true,
      },
      sendResponse,
      deps,
    );

    expect(fetchImpl).toHaveBeenCalledWith(
      'http://media.local:8096/Users/user-1/PlayedItems/item-301',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ 'X-Emby-Token': 'user-token' }),
      }),
    );
    expect(sendResponse).toHaveBeenCalledWith(expect.objectContaining({
      success: true,
      usedUserSession: true,
      localIndexUpdated: true,
    }));
  });

  it('resolves and persists the configured username before writing played state', async () => {
    const sendResponse = vi.fn();
    const usernameServer: EmbyMediaServer = { ...server, username: 'ryen' };
    const settings = {
      emby: {
        mediaServers: [usernameServer],
        libraryStatus: { enabled: true, showOnList: true, showOnDetail: true },
      },
    };
    const fetchImpl = createFetchMock(async (input) => {
      const url = String(input);
      if (url.includes('/Users?')) {
        return new Response(JSON.stringify([{ Id: 'user-ryen', Name: 'ryen' }]), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });
    const deps = {
      ...createDeps(fetchImpl),
      getSettings: vi.fn(async () => settings),
    };

    await handleEmbyLibrarySetPlayed({
      itemId: 'item-user-scope',
      serverUrl: server.url,
      played: true,
    }, sendResponse, deps);

    expect(fetchImpl).toHaveBeenCalledWith(
      expect.stringContaining('/Users/user-ryen/Items/item-user-scope/UserData?api_key='),
      expect.objectContaining({ method: 'POST' }),
    );
    expect(deps.saveSettings).toHaveBeenCalledWith(expect.objectContaining({
      emby: expect.objectContaining({
        mediaServers: [expect.objectContaining({ id: 'main', userId: 'user-ryen' })],
      }),
    }));
    expect(sendResponse).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
  });

  it('resolves the configured username before reporting playback progress', async () => {
    const sendResponse = vi.fn();
    const usernameServer: EmbyMediaServer = { ...server, username: 'ryen' };
    const fetchImpl = createFetchMock(async (input) => {
      const url = String(input);
      if (url.includes('/Users?')) {
        return new Response(JSON.stringify([{ Id: 'user-ryen', Name: 'ryen' }]), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });
    const deps = {
      ...createDeps(fetchImpl),
      getSettings: vi.fn(async () => ({ emby: { mediaServers: [usernameServer] } })),
    };

    await handleEmbyLibraryReportProgress({
      itemId: 'item-progress-scope',
      serverUrl: server.url,
      positionSeconds: 30,
      durationSeconds: 100,
    }, sendResponse, deps);

    expect(fetchImpl).toHaveBeenCalledWith(
      expect.stringContaining('/Users/user-ryen/Items/item-progress-scope/UserData?api_key='),
      expect.objectContaining({ method: 'POST' }),
    );
    expect(deps.saveSettings).toHaveBeenCalled();
  });

  it('resolves the configured username before loading item detail', async () => {
    const sendResponse = vi.fn();
    const usernameServer: EmbyMediaServer = { ...server, username: 'ryen' };
    const fetchImpl = createFetchMock(async (input) => {
      const url = String(input);
      if (url.includes('/Users?')) {
        return new Response(JSON.stringify([{ Id: 'user-ryen', Name: 'ryen' }]), { status: 200 });
      }
      if (url.includes('/Users/user-ryen/Items/item-detail-scope?')) {
        return new Response(JSON.stringify({ Id: 'item-detail-scope', Name: 'ABC-500' }), { status: 200 });
      }
      return new Response(JSON.stringify({ Items: [] }), { status: 200 });
    });
    const deps = {
      ...createDeps(fetchImpl),
      getSettings: vi.fn(async () => ({ emby: { mediaServers: [usernameServer] } })),
    };

    await handleEmbyLibraryGetItemDetail({
      itemId: 'item-detail-scope',
      serverUrl: server.url,
    }, sendResponse, deps);

    expect(fetchImpl).toHaveBeenCalledWith(
      expect.stringContaining('/Users/user-ryen/Items/item-detail-scope?'),
      expect.objectContaining({ method: 'GET' }),
    );
    expect(sendResponse).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
  });

  it('resolves the configured username before requesting playback info', async () => {
    const sendResponse = vi.fn();
    const usernameServer: EmbyMediaServer = { ...server, username: 'ryen' };
    const fetchImpl = createFetchMock(async (input) => {
      const url = String(input);
      if (url.includes('/Users?')) {
        return new Response(JSON.stringify([{ Id: 'user-ryen', Name: 'ryen' }]), { status: 200 });
      }
      if (url.includes('/PlaybackInfo?')) {
        return new Response(JSON.stringify({
          PlaySessionId: 'play-session',
          MediaSources: [{ Id: 'source-1', Container: 'mp4', SupportsDirectPlay: true }],
        }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });
    const deps = {
      ...createDeps(fetchImpl),
      getSettings: vi.fn(async () => ({ emby: { mediaServers: [usernameServer] } })),
    };

    await handleEmbyLibraryResolveStream({
      itemId: 'item-stream-scope',
      serverUrl: server.url,
    }, sendResponse, deps);

    expect(fetchImpl).toHaveBeenCalledWith(
      expect.stringContaining('/Items/item-stream-scope/PlaybackInfo?UserId=user-ryen'),
      expect.objectContaining({ method: 'GET' }),
    );
    expect(deps.saveSettings).toHaveBeenCalled();
    expect(sendResponse).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
  });

  it('caches Emby playback progress as local watch evidence after report progress', async () => {
    const sendResponse = vi.fn();
    const fetchImpl = createFetchMock(async () => new Response('{}', { status: 200 }));
    const previousState: EmbyLibraryState = {
      entries: {
        'ABC-400': [{
          serverType: 'emby',
          serverName: 'Main',
          serverUrl: 'http://media.local:8096',
          itemId: 'item-400',
          itemName: 'ABC-400 测试影片',
          updatedAt: 500,
        }],
      },
      updatedAt: 500,
    };
    const deps = createDeps(fetchImpl, previousState);

    await handleEmbyLibraryReportProgress(
      {
        itemId: 'item-400',
        serverUrl: 'http://media.local:8096/',
        positionSeconds: 600,
        durationSeconds: 1200,
      },
      sendResponse,
      deps,
    );

    expect(deps.saveState).toHaveBeenCalledWith(expect.objectContaining({
      entries: expect.objectContaining({
        'ABC-400': [
          expect.objectContaining({
            itemId: 'item-400',
            userData: expect.objectContaining({ percent: 50 }),
          }),
        ],
      }),
    }));
    expect(reportWatchProgress).toHaveBeenCalledWith(expect.objectContaining({
      code: 'ABC-400',
      source: 'emby',
      sourceItemId: 'item-400',
      positionSec: 600,
      durationSec: 1200,
      percent: 50,
      forceWatched: false,
      fileName: 'ABC-400 测试影片',
    }));
    expect(sendResponse).toHaveBeenCalledWith(expect.objectContaining({
      success: true,
      localIndexUpdated: true,
    }));
  });

  it('preserves Jellyfin source when caching local watch evidence', async () => {
    const sendResponse = vi.fn();
    const fetchImpl = createFetchMock(async () => new Response('{}', { status: 200 }));
    const jellyfinServer: EmbyMediaServer = {
      ...server,
      id: 'jf-main',
      type: 'jellyfin',
      name: 'JF',
    };
    const previousState: EmbyLibraryState = {
      entries: {
        'JF-401': [{
          serverType: 'jellyfin',
          serverName: 'JF',
          serverUrl: 'http://media.local:8096',
          itemId: 'jf-item-401',
          itemName: 'JF-401',
          updatedAt: 500,
        }],
      },
      updatedAt: 500,
    };
    const deps = {
      ...createDeps(fetchImpl, previousState),
      getSettings: vi.fn(async () => ({
        emby: {
          mediaServers: [jellyfinServer],
          libraryStatus: { enabled: true, showOnList: true, showOnDetail: true },
        },
      })),
    };

    await handleEmbyLibraryReportProgress(
      {
        itemId: 'jf-item-401',
        serverUrl: 'http://media.local:8096/',
        positionSeconds: 30,
        durationSeconds: 100,
      },
      sendResponse,
      deps,
    );

    expect(reportWatchProgress).toHaveBeenCalledWith(expect.objectContaining({
      code: 'JF-401',
      source: 'jellyfin',
      sourceItemId: 'jf-item-401',
      percent: 30,
    }));
  });

  it('logs in user via AuthenticateByName', async () => {
    const sendResponse = vi.fn();
    const fetchImpl = createFetchMock(async () => new Response(JSON.stringify({
      AccessToken: 'tok',
      User: { Id: 'u1', Name: 'alice' },
      ServerId: 's1',
    }), { status: 200 }));
    const deps = createDeps(fetchImpl);

    await handleEmbyUserLogin(
      {
        serverUrl: 'http://media.local:8096/',
        username: 'alice',
        password: 'pw',
      },
      sendResponse,
      deps,
    );

    expect(fetchImpl).toHaveBeenCalledWith(
      'http://media.local:8096/Users/AuthenticateByName',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(sendResponse).toHaveBeenCalledWith(expect.objectContaining({
      success: true,
      accessToken: 'tok',
      userId: 'u1',
      userName: 'alice',
    }));
  });

  it('keeps the full sync timestamp when realtime checks update entries', async () => {
    const sendResponse = vi.fn();
    const fetchImpl = createFetchMock(async () => new Response(JSON.stringify({
      Items: [
        { Id: 'item-202', Name: 'ABC-202 Search Hit', Path: '/movies/ABC-202.mkv' },
      ],
    }), { status: 200 }));
    const previousState: EmbyLibraryState = {
      entries: {},
      updatedAt: 500,
    };
    const deps = createDeps(fetchImpl, previousState);

    await handleEmbyLibraryCheckCodes({ codes: ['ABC-202'] }, sendResponse, deps);

    expect(deps.saveState).toHaveBeenCalledWith(expect.objectContaining({
      entries: expect.objectContaining({
        'ABC-202': [
          expect.objectContaining({ itemId: 'item-202', updatedAt: 1000 }),
        ],
      }),
      updatedAt: 500,
    }));
  });

  it('prunes entries of servers removed from settings during a full sync', async () => {
    const sendResponse = vi.fn();
    const fetchImpl = createFetchMock(async () => new Response(JSON.stringify({
      Items: [{ Id: 'new-item', Name: 'ABC-401', Path: '/movies/ABC-401.mkv' }],
    }), { status: 200 }));
    const previousState: EmbyLibraryState = {
      entries: {
        'ABC-400': [{
          serverType: 'emby',
          serverName: 'Old Server',
          serverUrl: 'http://192.168.1.66:8096',
          itemId: 'old-item',
          itemName: 'ABC-400',
          updatedAt: 500,
        }],
      },
      updatedAt: 500,
    };
    const deps = createDeps(fetchImpl, previousState);

    await handleEmbyLibrarySync({ manual: true }, sendResponse, deps);

    const savedState = deps.saveState.mock.calls[0][0] as EmbyLibraryState;
    expect(savedState.entries['ABC-400']).toBeUndefined();
    expect(savedState.entries['ABC-401'][0]).toMatchObject({
      serverName: 'Main',
      itemId: 'new-item',
    });
  });

  it('prunes stale url entries (case/trailing-slash variants) when the same server is re-indexed', async () => {
    const sendResponse = vi.fn();
    const fetchImpl = createFetchMock(async () => new Response(JSON.stringify({
      Items: [{ Id: 'new-item', Name: 'ABC-402', Path: '/movies/ABC-402.mkv' }],
    }), { status: 200 }));
    const previousState: EmbyLibraryState = {
      entries: {
        'ABC-402': [{
          serverType: 'emby',
          serverName: 'Main',
          serverUrl: 'http://media.local:8096',
          itemId: 'old-item',
          itemName: 'ABC-402',
          updatedAt: 500,
        }],
      },
      updatedAt: 500,
    };
    const deps = {
      ...createDeps(fetchImpl, previousState),
      getSettings: vi.fn(async () => ({
        emby: {
          mediaServers: [{ ...server, url: 'HTTP://MEDIA.LOCAL:8096/' }],
          libraryStatus: { enabled: true, showOnList: true, showOnDetail: true },
        },
      })),
    };

    await handleEmbyLibrarySync({ manual: true }, sendResponse, deps);

    const savedState = deps.saveState.mock.calls[0][0] as EmbyLibraryState;
    // 旧 key 大小写/尾斜杠变体与新配置归一化一致 → 只保留新条目
    expect(savedState.entries['ABC-402']).toHaveLength(1);
    expect(savedState.entries['ABC-402'][0].itemId).toBe('new-item');
  });

  it('clears emby entries when the library feature is disabled and a full manual sync runs', async () => {
    const sendResponse = vi.fn();
    const fetchImpl = createFetchMock(async () => new Response(JSON.stringify({
      Items: [{ Id: 'new-item', Name: 'ABC-404', Path: '/movies/ABC-404.mkv' }],
    }), { status: 200 }));
    const previousState: EmbyLibraryState = {
      entries: {
        'ABC-404': [{
          serverType: 'emby',
          serverName: 'Main',
          serverUrl: 'http://media.local:8096',
          itemId: 'old-item',
          itemName: 'ABC-404',
          updatedAt: 500,
        }],
      },
      updatedAt: 500,
    };
    const deps = {
      ...createDeps(fetchImpl, previousState),
      getSettings: vi.fn(async () => ({
        emby: {
          mediaServers: [server],
          libraryStatus: { enabled: false, showOnList: true, showOnDetail: true },
          libraryEnabled: false,
        },
      })),
    };

    await handleEmbyLibrarySync({ manual: true }, sendResponse, deps);

    const savedState = deps.saveState.mock.calls[0][0] as EmbyLibraryState;
    expect(savedState.entries['ABC-404']).toBeUndefined();
    expect(savedState.serverResults).toEqual([
      expect.objectContaining({ serverId: 'main', success: true }),
    ]);
  });

  it('does not wipe entries for a configured server when the realtime alarm sync is disabled', async () => {
    const sendResponse = vi.fn();
    const fetchImpl = createFetchMock(async () => new Response('unauthorized', { status: 401 }));
    const previousState: EmbyLibraryState = {
      entries: {
        'ABC-405': [{
          serverType: 'emby',
          serverName: 'Main',
          serverUrl: 'http://media.local:8096',
          itemId: 'old-item',
          itemName: 'ABC-405',
          updatedAt: 500,
        }],
      },
      updatedAt: 500,
    };
    const deps = {
      ...createDeps(fetchImpl, previousState),
      getSettings: vi.fn(async () => ({
        emby: {
          mediaServers: [server],
          libraryStatus: { enabled: false, showOnList: true, showOnDetail: true },
          libraryEnabled: false,
        },
      })),
    };

    await handleEmbyLibrarySync({ manual: false }, sendResponse, deps);

    // 定时/实时同步（manual !== true）+ 入库开关关闭 → 不清空、不写回、不更新清理账本，
    // 返回 skipped（整轮对持久化无影响），但仍回传各服务器诊断。
    expect(deps.saveState).not.toHaveBeenCalled();
    expect(sendResponse).toHaveBeenCalledWith(expect.objectContaining({
      success: true,
      synced: 0,
      skipped: true,
    }));
  });

  it('marks-as-watched writeback request carries abort signal (timeout guard wiring)', async () => {
    const sendResponse = vi.fn();
    const signals: Array<AbortSignal | undefined> = [];
    const fetchImpl = createFetchMock(async (_url, init) => {
      signals.push(init?.signal);
      return new Response('{}', { status: 200 });
    });
    const previousState: EmbyLibraryState = {
      entries: {
        'ABC-301': [{
          serverType: 'emby',
          serverName: 'Main',
          serverUrl: 'http://media.local:8096',
          itemId: 'item-301',
          itemName: 'ABC-301',
          updatedAt: 500,
        }],
      },
      updatedAt: 500,
    };
    const sessionServer: EmbyMediaServer = {
      ...server,
      accessToken: 'user-token',
      userId: 'user-1',
    };
    const deps = {
      ...createDeps(fetchImpl, previousState),
      getSettings: vi.fn(async () => ({
        emby: {
          mediaServers: [sessionServer],
          libraryStatus: { enabled: true, showOnList: true, showOnDetail: true },
        },
      })),
    };

    await handleEmbyLibrarySetPlayed(
      {
        itemId: 'item-301',
        serverUrl: 'http://media.local:8096/',
        played: true,
      },
      sendResponse,
      deps,
    );

    expect(signals.length).toBeGreaterThan(0);
    expect(signals.every((s) => s instanceof AbortSignal)).toBe(true);
    expect(sendResponse).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
  });

  // ─────────────────────────────────────────────────────────────────────────────
  // AC4 卡「标记已看」→ 补清理入队（10-22）
  // 勘误口径：卡按钮路径证据写入已存在（saveExternalWatchEvidenceForEntry），
  // 真实缺口=证据 watched 时缺 enqueueCompletedPlayback。此处镜像 REPORT 路径
  // （miscMessageRouter MEDIA_WATCH_EVIDENCE_REPORT）语义：入队失败吞错、
  // 不反向伪装写回失败；未尝试入队（played=false / 证据非 watched）→ 响应不传 cleanupAdded。
  // ─────────────────────────────────────────────────────────────────────────────
  describe('AC4 卡标记已看补清理入队（10-22）', () => {
    const ac4State: EmbyLibraryState = {
      entries: {
        'ABC-301': [{
          serverType: 'emby',
          serverName: 'Main',
          serverUrl: 'http://media.local:8096',
          itemId: 'item-301',
          itemName: 'ABC-301 Sample',
          path: '/movies/ABC-301.mkv',
          userData: {
            played: false,
            positionTicks: 0,
            runtimeTicks: 36_000_000_000, // 3600s
            percent: 10,
            lastPlayedAt: 0,
          },
          updatedAt: 500,
        }],
      },
      updatedAt: 500,
    };

    function makeAc4Deps(fetchImpl: FetchImpl, stored: EmbyLibraryState) {
      const sessionServer: EmbyMediaServer = { ...server, accessToken: 'user-token', userId: 'user-1' };
      return {
        ...createDeps(fetchImpl, stored),
        getSettings: vi.fn(async () => ({
          emby: {
            mediaServers: [sessionServer],
            libraryStatus: { enabled: true, showOnList: true, showOnDetail: true },
          },
        })),
      };
    }

    it('标记已看：证据 watched → 补清理入队（参数镜像 REPORT 路径）', async () => {
      vi.mocked(reportWatchProgress).mockResolvedValueOnce({
        source: 'emby',
        percent: 100,
        watched: true,
        lastPlayedAt: 1234,
      });
      const sendResponse = vi.fn();
      const fetchImpl = createFetchMock(async () => new Response('{}', { status: 200 }));
      const deps = makeAc4Deps(fetchImpl, ac4State);

      await handleEmbyLibrarySetPlayed(
        { itemId: 'item-301', serverUrl: 'http://media.local:8096/', played: true },
        sendResponse,
        deps,
      );

      expect(reportWatchProgress).toHaveBeenCalledTimes(1);
      expect(enqueueCompletedPlayback).toHaveBeenCalledTimes(1);
      expect(enqueueCompletedPlayback).toHaveBeenCalledWith({
        code: 'ABC-301',
        title: 'ABC-301 Sample',
        source: 'emby',
        copyId: 'emby:http://media.local:8096:item-301',
        serverName: 'Main',
        serverUrl: 'http://media.local:8096',
        serverId: 'main',
        itemId: 'item-301',
        fileName: 'ABC-301 Sample',
        folderPath: '/movies/ABC-301.mkv',
        watchedAt: 1234,
      });
      expect(sendResponse).toHaveBeenCalledWith(expect.objectContaining({
        success: true,
        played: true,
        localIndexUpdated: true,
        cleanupAdded: true,
      }));
    });

    it('标记已看：证据非 watched → 不入队、响应不传 cleanupAdded（守卫）', async () => {
      const sendResponse = vi.fn();
      const fetchImpl = createFetchMock(async () => new Response('{}', { status: 200 }));
      const deps = makeAc4Deps(fetchImpl, ac4State);

      await handleEmbyLibrarySetPlayed(
        { itemId: 'item-301', serverUrl: 'http://media.local:8096/', played: true },
        sendResponse,
        deps,
      );

      expect(reportWatchProgress).toHaveBeenCalledTimes(1);
      expect(enqueueCompletedPlayback).not.toHaveBeenCalled();
      const resp = sendResponse.mock.calls[0]?.[0] as Record<string, unknown>;
      expect(resp.success).toBe(true);
      expect('cleanupAdded' in resp).toBe(false);
    });

    it('取消标记：持久化来源撤销、不入队并更新索引', async () => {
      const sendResponse = vi.fn();
      const fetchImpl = createFetchMock(async () => new Response('{}', { status: 200 }));
      const deps = makeAc4Deps(fetchImpl, ac4State);

      await handleEmbyLibrarySetPlayed(
        { itemId: 'item-301', serverUrl: 'http://media.local:8096/', played: false },
        sendResponse,
        deps,
      );

      expect(fetchImpl).toHaveBeenCalledWith(
        'http://media.local:8096/Users/user-1/PlayedItems/item-301',
        expect.objectContaining({ method: 'DELETE' }),
      );
      expect(reportWatchProgress).not.toHaveBeenCalled();
      expect(revokeWatchEvidence).toHaveBeenCalled();
      expect(enqueueCompletedPlayback).not.toHaveBeenCalled();
      expect(deps.saveState).toHaveBeenCalledTimes(1);
      const resp = sendResponse.mock.calls[0]?.[0] as Record<string, unknown>;
      expect(resp.success).toBe(true);
      expect(resp.localIndexUpdated).toBe(true);
      expect('cleanupAdded' in resp).toBe(false);
    });

    it('索引条目地址带大写、消息里是小写：这次写回仍认得自己那条，撤销用归一后的副本键', async () => {
      // 旧行为：sameItem 按大小写敏感比地址 → 认不出条目，updated 一直 false，
      // 既不更新索引摘要也不落撤销；且撤销写下的 copyId 与证据桶不同形，取消已看静默失效。
      const upperCaseState: EmbyLibraryState = {
        entries: {
          'ABC-301': [{ ...ac4State.entries['ABC-301'][0], serverUrl: 'http://MEDIA.local:8096' }],
        },
        updatedAt: 500,
      };
      const sendResponse = vi.fn();
      const fetchImpl = createFetchMock(async () => new Response('{}', { status: 200 }));
      const deps = makeAc4Deps(fetchImpl, upperCaseState);

      await handleEmbyLibrarySetPlayed(
        { itemId: 'item-301', serverUrl: 'http://media.local:8096/', played: false },
        sendResponse,
        deps,
      );

      expect(revokeWatchEvidence).toHaveBeenCalledWith(
        'ABC-301',
        'emby:http://media.local:8096:item-301',
        'emby',
        'item-301',
        expect.any(Number),
      );
      const resp = sendResponse.mock.calls[0]?.[0] as Record<string, unknown>;
      expect(resp.localIndexUpdated).toBe(true);
      // 展示用地址仍存条目里的原始大小写，只有身份键被归一
      const saved = vi.mocked(deps.saveState).mock.calls[0]?.[0] as EmbyLibraryState;
      expect(saved.entries['ABC-301'][0].serverUrl).toBe('http://MEDIA.local:8096');
    });

    it('标记已看：入队失败吞错，响应 cleanupAdded=false（不反向伪装写回失败）', async () => {
      vi.mocked(reportWatchProgress).mockResolvedValueOnce({
        source: 'emby',
        percent: 100,
        watched: true,
        lastPlayedAt: 1234,
      });
      vi.mocked(enqueueCompletedPlayback).mockRejectedValueOnce(new Error('boom'));
      const sendResponse = vi.fn();
      const fetchImpl = createFetchMock(async () => new Response('{}', { status: 200 }));
      const deps = makeAc4Deps(fetchImpl, ac4State);

      await handleEmbyLibrarySetPlayed(
        { itemId: 'item-301', serverUrl: 'http://media.local:8096/', played: true },
        sendResponse,
        deps,
      );

      expect(enqueueCompletedPlayback).toHaveBeenCalledTimes(1);
      expect(sendResponse).toHaveBeenCalledWith(expect.objectContaining({
        success: true,
        localIndexUpdated: true,
        cleanupAdded: false,
      }));
    });
  });

  // AC8 removedServerKeys 收集语义修正（10-22）：
  // 旧=「任一 entry 对账后消失 → 整服务器 key 入集」（投毒路径：仍启用且同步成功的
  // 服务器上任何一次真实外部删除都会把整服务器投毒进豁免集）；
  // 新=集合差（previous 快照全部条目的服务器 key − 当前配置启用服务器 key 集合），
  // 仅「服务器被移出配置 / 改地址」入集。豁免谓词（mediaCleanupSync）零改动。
  describe('AC8 外部删除豁免集合（10-22）', () => {
    const processCleanupSync = vi.fn(async () => ({ enqueuedCount: 0, baselineCount: 0 }));

    it('仍启用且同步成功的服务器：条目消失不投毒豁免集', async () => {
      const sendResponse = vi.fn();
      const fetchImpl = createFetchMock(async () => new Response(JSON.stringify({
        Items: [{ Id: 'item-new', Name: 'NEW-001', Path: '/movies/NEW-001.mkv' }],
      }), { status: 200 }));
      const previousState: EmbyLibraryState = {
        entries: {
          'ABC-111': [{
            serverType: 'emby',
            serverName: 'Main',
            serverUrl: 'http://media.local:8096',
            itemId: 'item-old-watched',
            itemName: 'ABC-111',
            userData: { played: true, positionTicks: 0, runtimeTicks: 100, percent: 100, lastPlayedAt: 100 },
            updatedAt: 500,
          }],
        },
        updatedAt: 500,
      };
      const deps = { ...createDeps(fetchImpl, previousState), processCleanupSync };

      await handleEmbyLibrarySync({ manual: true }, sendResponse, deps);

      expect(processCleanupSync).toHaveBeenCalledTimes(1);
      const arg = processCleanupSync.mock.calls[0]?.[0] as { removedServerKeys: ReadonlySet<string> };
      expect(arg.removedServerKeys).toEqual(new Set());
    });

    it('服务器移出配置：旧 key 入集（语义保持锁）', async () => {
      const sendResponse = vi.fn();
      const fetchImpl = createFetchMock(async () => new Response(JSON.stringify({ Items: [] }), { status: 200 }));
      const previousState: EmbyLibraryState = {
        entries: {
          'OLD-001': [{
            serverType: 'emby',
            serverName: 'Old',
            serverUrl: 'http://old.local:8096',
            itemId: 'item-old-1',
            itemName: 'OLD-001',
            userData: { played: true, positionTicks: 0, runtimeTicks: 100, percent: 100, lastPlayedAt: 100 },
            updatedAt: 500,
          }],
        },
        updatedAt: 500,
      };
      const deps = { ...createDeps(fetchImpl, previousState), processCleanupSync };

      await handleEmbyLibrarySync({ manual: true }, sendResponse, deps);

      expect(processCleanupSync).toHaveBeenCalledTimes(1);
      const arg = processCleanupSync.mock.calls[0]?.[0] as { removedServerKeys: ReadonlySet<string> };
      expect(arg.removedServerKeys).toEqual(new Set(['emby:http://old.local:8096']));
    });

    it('仍启用但本次失败的服务器：不入集（条目由对账保留）', async () => {
      const failServer: EmbyMediaServer = {
        id: 'fail',
        type: 'emby',
        name: 'Fail',
        url: 'http://fail.local:8096',
        apiKey: 'api-fail',
        enabled: true,
      };
      const sendResponse = vi.fn();
      const fetchImpl = createFetchMock(async (input) => {
        const url = String(input);
        if (url.startsWith('http://fail.local:8096')) throw new Error('fetch failed');
        return new Response(JSON.stringify({ Items: [] }), { status: 200 });
      });
      const previousState: EmbyLibraryState = {
        entries: {
          'FL-001': [{
            serverType: 'emby',
            serverName: 'Fail',
            serverUrl: 'http://fail.local:8096',
            itemId: 'item-fail-1',
            itemName: 'FL-001',
            userData: { played: true, positionTicks: 0, runtimeTicks: 100, percent: 100, lastPlayedAt: 100 },
            updatedAt: 500,
          }],
        },
        updatedAt: 500,
      };
      const deps = {
        ...createDeps(fetchImpl, previousState),
        getSettings: vi.fn(async () => ({
          emby: {
            mediaServers: [server, failServer],
            libraryStatus: { enabled: true, showOnList: true, showOnDetail: true },
          },
        })),
        processCleanupSync,
      };

      await handleEmbyLibrarySync({ manual: true }, sendResponse, deps);

      expect(processCleanupSync).toHaveBeenCalledTimes(1);
      const arg = processCleanupSync.mock.calls[0]?.[0] as { removedServerKeys: ReadonlySet<string> };
      expect(arg.removedServerKeys).toEqual(new Set());
    });

    it('getServerIndexKey/getEntryServerIndexKey 格式一致性（单测锁）', () => {
      expect(getServerIndexKey({ type: 'emby', url: 'http://media.local:8096/' }))
        .toBe(getEntryServerIndexKey({ serverType: 'emby', serverUrl: 'http://media.local:8096' }));
      expect(getServerIndexKey({ type: 'jellyfin', url: 'http://jf.local:8096/' }))
        .toBe(getEntryServerIndexKey({ serverType: 'jellyfin', serverUrl: 'http://jf.local:8096' }));
      expect(getServerIndexKey({ type: 'emby', url: 'http://media.local:8096/' }))
        .toBe('emby:http://media.local:8096');
    });
  });
});

describe('settings draft library discovery', () => {
  it.each(['emby', 'jellyfin'] as const)('uses unsaved %s user session without saved-server fallback', async (type) => {
    const fetchImpl = createFetchMock(async (input, init) => {
      expect(String(input)).toBe('http://draft.test/Users/draft-user/Views');
      expect(JSON.stringify(init?.headers)).toContain('draft-token');
      expect(JSON.stringify(init?.headers)).not.toContain('api-secret');
      return new Response(JSON.stringify({ Items: [{ Id: 'lib1', Name: '电影' }] }), { status: 200 });
    });
    const response = vi.fn();
    await handleEmbyLibraryListFolders({ serverDraft: { ...server, type, url: 'http://draft.test', apiKey: '', accessToken: 'draft-token', userId: 'draft-user' } }, response, createDeps(fetchImpl));
    expect(response).toHaveBeenCalledWith({ success: true, libraries: [{ id: 'lib1', name: '电影', collectionType: undefined }] });
  });
  it('returns error for denied library requests rather than a successful empty list', async () => {
    const fetchImpl = createFetchMock(async () => new Response('', { status: 403 }));
    const response = vi.fn();
    await handleEmbyLibraryListFolders({ serverDraft: server }, response, createDeps(fetchImpl));
    expect(response).toHaveBeenCalledWith(expect.objectContaining({ success: false, error: expect.stringContaining('403') }));
  });
  it('accepts an explicit valid empty response and rejects malformed successful responses', async () => {
    for (const [body, success] of [[{ Items: [] }, true], [{ message: 'bad shape' }, false]] as const) {
      const response = vi.fn();
      await handleEmbyLibraryListFolders({ serverDraft: server }, response, createDeps(createFetchMock(async () => new Response(JSON.stringify(body), { status: 200 }))));
      expect(response).toHaveBeenCalledWith(expect.objectContaining({ success, libraries: [] }));
    }
  });
});
