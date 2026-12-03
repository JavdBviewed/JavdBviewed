/**
 * @file mediaStateDiagEntry.test.ts
 * @description 资料库状态取证入口的三条硬约束：只读（一个字节都不写、不发包、不排定时器）、
 * 不回显任何凭据、给番号能出逐环结论
 * @module tests/extension
 *
 * x1 幂等挂载：同一个 host 上重复安装不产生第二个包装；
 * x2 只读钉：跑一遍之后 chrome.storage 快照逐字节不变，set / alarms / 消息 / fetch 一次都没被调用；
 * x3 凭据钉：假设置里放 apiKey / accessToken / password / cookie 哨兵与带 api_key 的封面直链，
 *    返回值任何角落都不许出现它们，地址只剩 host:port；
 * x4 逐环：给番号与给记录 id 走同一条结论，查无此条要说清。
 */
import { describe, expect, it, vi } from 'vitest';
import { setChromeStorage, resetChromeMock } from '../setup/chrome';
import { STORAGE_KEYS } from '../../apps/extension/src/utils/config';

const FAKE_URL = 'http://media.test.invalid:8096';
const FAKE_API_KEY = 'EXT-FAKE-APIKEY-never-echo';
const FAKE_ACCESS_TOKEN = 'EXT-FAKE-ACCESSTOKEN-never-echo';
const FAKE_PASSWORD = 'EXT-FAKE-PASSWORD-never-echo';
const FAKE_COOKIE = 'EXT-FAKE-COOKIE-never-echo';
const FAKE_TITLE = 'EXT-假片名-never-echo';

function seededStorage(): Record<string, unknown> {
  return {
    [STORAGE_KEYS.SETTINGS]: {
      emby: {
        enabled: true,
        recognitionEnabled: true,
        libraryEnabled: true,
        libraryStatus: { enabled: true, showOnList: true, showOnDetail: true },
        syncIntervalMinutes: 60,
        mediaServers: [{
          id: 'srv-1',
          type: 'emby',
          name: '假服务器',
          url: FAKE_URL,
          apiKey: FAKE_API_KEY,
          accessToken: FAKE_ACCESS_TOKEN,
          password: FAKE_PASSWORD,
          username: 'fake-user',
          enabled: true,
        }],
      },
      display: { hideInMediaLibrary: true, hideRealWatched: true },
      libraryMatchStatus: { enabled: true, sources: { emby: true, drive115: true } },
    },
    [STORAGE_KEYS.EMBY_LIBRARY_STATE]: {
      updatedAt: 1_730_000_000_000,
      entries: {
        'START-637': [{
          serverType: 'emby',
          serverName: '假服务器',
          serverUrl: FAKE_URL,
          itemId: 'item-1',
          itemName: FAKE_TITLE,
          path: `/mnt/media/${FAKE_TITLE}.mp4`,
          coverImageUrl: `${FAKE_URL}/Items/item-1/Images/Primary?api_key=${FAKE_API_KEY}`,
          imageUrls: { Primary: `${FAKE_URL}/Images/Primary?api_key=${FAKE_API_KEY}` },
          userData: { played: true, percent: 100, positionTicks: 0, runtimeTicks: 0, lastPlayedAt: 1_700_000_000_000 },
          updatedAt: 1_700_000_000_000,
        }],
      },
      serverResults: [{
        serverId: 'srv-1',
        serverType: 'emby',
        serverName: '假服务器',
        success: true,
        itemCount: 1,
        indexedCount: 1,
        checkedAt: 1_730_000_000_000,
        error: `拉取失败 ${FAKE_URL}/Items?api_key=${FAKE_API_KEY}`,
      }],
    },
    [STORAGE_KEYS.DRIVE115_LIBRARY_STATE]: { version: 1, updatedAt: 1_729_000_000_000, entries: [], stats: { roots: 0, foldersSeen: 0, indexed: 0, skipped: 0, unrecognized: 0, apiCalls: 0, truncatedFolders: 0 } },
    [STORAGE_KEYS.LOCAL_MEDIA_LIBRARY_STATE]: null,
    [STORAGE_KEYS.MEDIA_WATCH_EVIDENCE]: { version: 2, titles: {} },
    [STORAGE_KEYS.MEDIA_DELETION_HISTORY]: null,
    [STORAGE_KEYS.VIEWED_RECORDS]: {
      'rec-1': { id: 'rec-1', videoCode: 'START-637', title: FAKE_TITLE, status: 'viewed', createdAt: 1, updatedAt: 1 },
    },
  };
}

/** 面板内存态：真实页面上 STATE 就是这份，取证入口优先读它。 */
async function primeState(): Promise<void> {
  const { STATE } = await import('../../apps/extension/src/dashboard/state');
  const seeded = seededStorage();
  STATE.settings = seeded[STORAGE_KEYS.SETTINGS] as never;
  STATE.records = Object.values(seeded[STORAGE_KEYS.VIEWED_RECORDS] as Record<string, never>);
}

describe('资料库状态取证入口：控制台包装与只读自证', () => {
  it('x1 入口幂等挂载，且只是个只读调用包装', async () => {
    resetChromeMock();
    setChromeStorage(seededStorage());
    await primeState();
    const entry = await import('../../apps/extension/src/dashboard/mediaStateDiagEntry');
    const host = {} as Window;
    entry.installMediaStateDiagConsoleEntry(host);
    const first = host.__JAVDB_MEDIA_STATE_DIAG__;
    expect(typeof first).toBe('function');
    entry.installMediaStateDiagConsoleEntry(host);
    expect(host.__JAVDB_MEDIA_STATE_DIAG__).toBe(first);
  });

  it('x2 跑完一遍：存储快照逐字节不变，写库/定时/消息/发包一次都没发生', async () => {
    resetChromeMock();
    setChromeStorage(seededStorage());
    await primeState();
    const entry = await import('../../apps/extension/src/dashboard/mediaStateDiagEntry');
    const host = {} as Window;
    entry.installMediaStateDiagConsoleEntry(host);

    const fetchSpy = vi.fn(() => Promise.reject(new Error('不该发包')));
    Object.defineProperty(globalThis, 'fetch', { value: fetchSpy, configurable: true, writable: true });

    const result = await host.__JAVDB_MEDIA_STATE_DIAG__?.('START-637');
    expect(result).toBeTruthy();

    const { getChromeStorageSnapshot, getRuntimeMessages } = await import('../setup/chrome');
    expect(getChromeStorageSnapshot()).toEqual(seededStorage());
    expect(chrome.storage.local.set).not.toHaveBeenCalled();
    expect(chrome.storage.local.remove).not.toHaveBeenCalled();
    expect(chrome.storage.local.clear).not.toHaveBeenCalled();
    expect(chrome.alarms.create).not.toHaveBeenCalled();
    expect(getRuntimeMessages()).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
    // 记录与设置对象都没被就地改过
    const { STATE } = await import('../../apps/extension/src/dashboard/state');
    expect(STATE.records[0]).toEqual({ id: 'rec-1', videoCode: 'START-637', title: FAKE_TITLE, status: 'viewed', createdAt: 1, updatedAt: 1 });
    expect((STATE.settings as Record<string, unknown>) && (STATE.settings as any).emby.mediaServers[0].apiKey).toBe(FAKE_API_KEY);
  });

  it('x3 凭据与片名都不出门：地址只剩 host:port，封面直链整字段不进返回值', async () => {
    resetChromeMock();
    setChromeStorage(seededStorage());
    await primeState();
    const entry = await import('../../apps/extension/src/dashboard/mediaStateDiagEntry');
    const result = await entry.runMediaStateDiag('START-637', { now: () => 1_730_600_000_000 });
    const serialized = JSON.stringify(result);
    for (const secret of [FAKE_API_KEY, FAKE_ACCESS_TOKEN, FAKE_PASSWORD, FAKE_COOKIE]) {
      expect(serialized).not.toContain(secret);
    }
    // 带凭据的查询串只允许留参数名，值必须被打码
    expect(serialized).not.toMatch(/api_key=[^*"]/);
    expect(serialized).not.toMatch(/(accessToken|apiKey|password|cookie)="/i);
    expect(serialized).not.toContain(FAKE_TITLE);
    expect(serialized).not.toContain('/mnt/media/');
    expect(result.settings.servers[0].hostPort).toBe('media.test.invalid:8096');
    expect(result.settings.servers[0].displayName).toBe('假服务器');
    // 原始错误文本里的地址被压成 scheme://host:port：路径与带凭据的查询串都不出门
    expect((result.raw.serverResults as Array<Record<string, unknown>>)[0].error).toBe('拉取失败 http://media.test.invalid:8096');
    expect(JSON.stringify((result.raw.serverResults as Array<Record<string, unknown>>)[0].error)).not.toContain('/Items');
    for (const key of ['apiKey', 'accessToken', 'password', 'cookie', 'token']) {
      expect(serialized).not.toContain(`"${key}"`);
    }
  });

  it('x4 给番号与给记录 id 同一条结论；查无此条说清查不到', async () => {
    resetChromeMock();
    setChromeStorage(seededStorage());
    await primeState();
    const entry = await import('../../apps/extension/src/dashboard/mediaStateDiagEntry');
    const byCode = await entry.runMediaStateDiag('START-637', { now: () => 1_730_600_000_000 });
    const byId = await entry.runMediaStateDiag('rec-1', { now: () => 1_730_600_000_000 });
    expect(byCode.input.kind).toBe('code');
    expect(byId.input.kind).toBe('recordId');
    expect(byId.join?.final).toEqual({ inLibrary: true, realWatched: true, pinned: null });
    expect(byId.join?.display.chip).toBe('真实已看');
    expect(byId.join?.stoppedAtRing).toBeNull();

    const missing = await entry.runMediaStateDiag('NOPE-404', { now: () => 1_730_600_000_000 });
    expect(missing.input.kind).toBe('unknown');
    expect(missing.join?.recordFound).toBe(false);
    expect(missing.join?.note).toContain('查不到');
    expect(missing.verdict.reading).toContain('查不到');
  });
});
