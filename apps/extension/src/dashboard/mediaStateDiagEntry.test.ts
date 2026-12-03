/**
 * @file mediaStateDiagEntry.test.ts
 * @description 资料库状态回写取证入口：纯函数层——假索引假设置喂进去，逐环结论与失败分类要能站住，
 * 并且返回值里一个字节的凭据都不许有
 * @module apps/extension/src/dashboard
 */
import { describe, expect, it } from 'vitest';
import {
  __testing,
  buildMediaStateDiag,
  type MediaStateDiagResult,
  type MediaStateDiagSnapshot,
} from './mediaStateDiagEntry';
import type { EmbyLibraryIndex, EmbyLibraryIndexEntry } from '../features/embyLibrary/types';
import { computeEmbyHidingHit } from '../features/media/mediaStateModel';
import type { Drive115LibraryIndexState } from '../features/drive115/mediaLibrary/types';
import type { VideoRecord } from '../types';

const { explainWatchState, looksTruncated, safeServerKey, scrub, urlAuthority, MISS_REASON_LABELS } = __testing;

/** 假服务器：一律用 .invalid 保留域，绝不写真实地址。 */
const FAKE_URL = 'http://media.test.invalid:8096';
const FAKE_URL_OTHER_CASE = 'http://MEDIA.test.invalid:8096';
const FAKE_URL_WITH_PATH = 'http://media.test.invalid:8096/emby';
const FAKE_DISABLED_URL = 'http://off.test.invalid:8096';
const FAKE_API_KEY = 'FAKE-KEY-must-never-appear';
const FAKE_ACCESS_TOKEN = 'FAKE-TOKEN-must-never-appear';
const FAKE_PASSWORD = 'FAKE-PASSWORD-must-never-appear';
const FAKE_COOKIE = 'FAKE-COOKIE-must-never-appear';

function makeServer(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 's-1',
    type: 'emby',
    name: '家里那台',
    url: FAKE_URL,
    apiKey: FAKE_API_KEY,
    accessToken: FAKE_ACCESS_TOKEN,
    password: FAKE_PASSWORD,
    username: 'fake-user',
    enabled: true,
    ...overrides,
  };
}

function makeEntry(overrides: Partial<EmbyLibraryIndexEntry> = {}): EmbyLibraryIndexEntry {
  return {
    serverType: 'emby',
    serverName: '家里那台',
    serverUrl: FAKE_URL,
    itemId: 'item-1',
    itemName: '假片名-不要出现在诊断里',
    path: '/mnt/media/假片名-不要出现在诊断里.mp4',
    coverImageUrl: `${FAKE_URL}/Items/item-1/Images/Primary?api_key=${FAKE_API_KEY}`,
    updatedAt: 1_700_000_000_000,
    ...overrides,
  };
}

function makeIndex(entries: Record<string, EmbyLibraryIndexEntry[]>, updatedAt = 1_730_000_000_000): EmbyLibraryIndex {
  return { entries, updatedAt };
}

function makeRecord(overrides: Partial<VideoRecord> = {}): VideoRecord {
  return {
    id: 'rec-1',
    title: '假标题-不要出现在诊断里',
    status: 'viewed',
    createdAt: 1,
    updatedAt: 1,
    videoCode: 'START-637',
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<MediaStateDiagSnapshot> = {}): MediaStateDiagSnapshot {
  const servers = overrides.servers ?? [makeServer()];
  return {
    settings: {
      emby: {
        enabled: true,
        recognitionEnabled: true,
        libraryEnabled: true,
        libraryStatus: { enabled: true, showOnList: true, showOnDetail: true },
        mediaServers: servers,
        syncIntervalMinutes: 60,
      },
      libraryMatchStatus: { enabled: true, sources: { drive115: true, emby: true } },
      display: { hideInMediaLibrary: true, hideRealWatched: true },
    },
    servers,
    embyIndex: makeIndex({
      'START-637': [makeEntry({ userData: { played: true, percent: 100, positionTicks: 0, runtimeTicks: 0, lastPlayedAt: 1_700_000_000_000 } })],
    }),
    drive115State: null,
    localState: null,
    watchEvidence: { version: 2, titles: {} },
    records: [makeRecord()],
    recordsSource: 'fixture',
    nowMs: 1_730_600_000_000,
    ...overrides,
  };
}

/** 递归收集返回值里出现过的所有键名（凭据断言用）。 */
function collectKeys(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, out);
    return out;
  }
  if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out.push(key);
      collectKeys(item, out);
    }
  }
  return out;
}

/** 凭据泄漏检查：键名、值、序列化后三处都不许出现。 */
function expectNoSecrets(result: MediaStateDiagResult): void {
  const serialized = JSON.stringify(result);
  for (const secret of [FAKE_API_KEY, FAKE_ACCESS_TOKEN, FAKE_PASSWORD, FAKE_COOKIE]) {
    expect(serialized).not.toContain(secret);
  }
  const keys = collectKeys(result).map((key) => key.toLowerCase());
  for (const forbidden of ['apikey', 'api_key', 'accesstoken', 'access_token', 'password', 'cookie', 'token', 'authorization', 'credential', 'secret']) {
    expect(keys).not.toContain(forbidden);
  }
  // 带凭据的完整地址也不许出现（封面直链会把 api_key 拼在查询串里）
  expect(serialized).not.toContain('api_key=');
}

describe('资料库状态取证入口：设置与服务器那一段', () => {
  it('服务器一台都没有时，直接说清整条判定没有来源', () => {
    const result = buildMediaStateDiag(undefined, makeSnapshot({ servers: [], settings: { emby: { mediaServers: [] } } }));
    expect(result.settings.recognizedServerCount).toBe(0);
    expect(result.settings.servers).toEqual([]);
    expect(result.settings.finding).toContain('一台媒体服务器都没有');
    expect(result.verdict.reading).toContain('一台媒体服务器都没有');
    expectNoSecrets(result);
  });

  it('每台服务器给显示名、规范化键、启用态，以及是否被判定链认得', () => {
    const result = buildMediaStateDiag(undefined, makeSnapshot());
    const server = result.settings.servers[0];
    expect(server.displayName).toBe('家里那台');
    expect(server.hostPort).toBe('media.test.invalid:8096');
    expect(server.enabled).toBe(true);
    expect(server.hasCredential).toBe(true);
    expect(server.recognizedByMatcher).toBe(true);
    expect(server.hitKey).toBe('emby:media.test.invalid:8096');
    expect(server.entriesInIndex).toBe(1);
    expect(server.entriesMatched).toBe(1);
    expectNoSecrets(result);
  });

  it('地址加了路径前缀：这台仍进白名单，名单里同主机的条目却一条都对不上', () => {
    const result = buildMediaStateDiag(undefined, makeSnapshot({
      servers: [makeServer({ url: FAKE_URL_WITH_PATH })],
    }));
    const server = result.settings.servers[0];
    // 服务器键的归一只去尾斜杠：加了 /emby 前缀就是另一个键
    expect(server.hostPort).toBe('media.test.invalid:8096');
    expect(server.hasPath).toBe(true);
    expect(server.recognizedByMatcher).toBe(true);
    expect(server.contributesMatches).toBe(false);
    expect(server.entriesInIndex).toBe(0);
    expect(server.entriesOnSameHost).toBe(1);
    expect(server.entriesMatched).toBe(0);
    expect(server.pathMismatch).toBe(true);
    expect(server.caseOnlyMismatch).toBe(false);
    expect(server.keyCaseDiffers).toBe(true);
    expect(result.settings.finding).toContain('路径前缀不一样');
    expect(result.verdict.reading).toContain('路径前缀不一样');
    expect(result.verdict.action).toContain('路径前缀');
    expectNoSecrets(result);
  });

  it('地址只差大小写：两套归一已合成一套，条目照样算数（旧版这里是判定链不认的洞）', () => {
    const result = buildMediaStateDiag(undefined, makeSnapshot({
      servers: [makeServer({ url: FAKE_URL_OTHER_CASE })],
    }));
    const server = result.settings.servers[0];
    // 事实照旧报出来：配置里的写法与归一后的不同
    expect(server.urlCaseDiffers).toBe(true);
    // 但判定链与对账用的是同一个键，条目不再因此作废
    expect(server.entriesInIndex).toBe(1);
    expect(server.entriesMatched).toBe(1);
    expect(server.recognizedByMatcher).toBe(true);
    expect(server.caseOnlyMismatch).toBe(false);
    expect(server.pathMismatch).toBe(false);
    expect(result.verdict.reading).not.toContain('大小写不一样');
    expectNoSecrets(result);
  });

  it('被停用或没凭据的那台：recognizedByMatcher 直接是 false', () => {
    const result = buildMediaStateDiag(undefined, makeSnapshot({
      servers: [makeServer({ url: FAKE_DISABLED_URL, enabled: false })],
    }));
    expect(result.settings.servers[0].recognizedByMatcher).toBe(false);
    expect(result.settings.recognizedServerCount).toBe(0);
    expectNoSecrets(result);
  });

  it('停用与没凭据是两种不同的说法', () => {
    const disabled = buildMediaStateDiag(undefined, makeSnapshot({ servers: [makeServer({ enabled: false })] }));
    expect(disabled.settings.servers[0].excludedBecause).toContain('被停用');
    const noCredential = buildMediaStateDiag(undefined, makeSnapshot({
      servers: [makeServer({ apiKey: '', accessToken: '', username: '', password: '' })],
    }));
    expect(noCredential.settings.servers[0].excludedBecause).toContain('没填任何凭据');
    expectNoSecrets(disabled);
    expectNoSecrets(noCredential);
  });

  it('开关段同时给当前值与默认值，并说明关着的后果', () => {
    const result = buildMediaStateDiag(undefined, makeSnapshot({
      settings: { emby: { libraryEnabled: false, mediaServers: [makeServer()] }, display: {}, libraryMatchStatus: {} },
    }));
    const byPath = new Map(result.settings.switches.map((row) => [row.path, row]));
    expect(byPath.get('emby.libraryEnabled')?.current).toBe(false);
    expect(byPath.get('emby.libraryEnabled')?.defaultValue).toBe(false);
    expect(byPath.get('display.hideRealWatched')?.current).toBe('missing');
    expect(byPath.get('libraryMatchStatus.enabled')?.defaultValue).toBe(false);
    // 番号库那两枚牌子不吃任何开关：这条要说清楚，免得让人去翻开关
    expect(result.settings.switches.every((row) => row.gatesRecordsChip === false)).toBe(true);
    expectNoSecrets(result);
  });
});

describe('资料库状态取证入口：名单那一段的条数与新鲜度', () => {
  it('给出条数、带播放状态条数、已看条数，以及最后同步时刻（Unix 毫秒）', () => {
    const snapshot = makeSnapshot({
      embyIndex: makeIndex({
        'AAA-111': [makeEntry({ userData: { played: true, percent: 100, positionTicks: 0, runtimeTicks: 0, lastPlayedAt: 1_700_000_000_000 } })],
        'BBB-222': [makeEntry({ itemId: 'item-2', userData: { played: false, percent: 40, positionTicks: 400, runtimeTicks: 1000, lastPlayedAt: 1_700_000_000_000 } })],
        'CCC-333': [makeEntry({ itemId: 'item-3' })],
      }, 1_730_000_000_000),
      records: [makeRecord()],
    });
    const result = buildMediaStateDiag(undefined, snapshot);
    const emby = result.index.sources.find((row) => row.source === 'emby');
    expect(emby?.entryCount).toBe(3);
    expect(emby?.codeCount).toBe(3);
    expect(emby?.withPlaybackCount).toBe(2);
    expect(emby?.watchedCount).toBe(1);
    expect(emby?.lastSyncAt).toBe(1_730_000_000_000);
    expect(emby?.ageMs).toBe(600_000_000);
    expect(emby?.recognizedCount).toBe(3);
    expectNoSecrets(result);
  });

  it('番号写法不对的条数单独给出，样例只给番号字符串', () => {
    const snapshot = makeSnapshot({
      embyIndex: makeIndex({
        'GOOD-1': [makeEntry()],
        'BAD_2': [makeEntry({ itemId: 'i2' })],
        'NOPREF-': [makeEntry({ itemId: 'i3' })],
        X: [makeEntry({ itemId: 'i4' })],
      }),
    });
    const emby = buildMediaStateDiag(undefined, snapshot).index.sources.find((row) => row.source === 'emby');
    expect(emby?.emptyCodeCount).toBeGreaterThan(0);
    expect(emby?.notCanonicalCodeCount).toBeGreaterThan(0);
    expect(emby?.truncatedCodeCount).toBeGreaterThan(0);
    expect(emby?.sampleCodes.length).toBeLessThanOrEqual(3);
    // 样例里绝不能混进片名或路径
    expect(emby?.sampleCodes.some((code) => code.includes('假片名'))).toBe(false);
    expect(looksTruncated('NOPREF-')).toBe(true);
    expect(looksTruncated('GOOD-1')).toBe(false);
    expectNoSecrets(buildMediaStateDiag(undefined, snapshot));
  });

  it('没有名单时说得直白，不含糊', () => {
    const result = buildMediaStateDiag(undefined, makeSnapshot({ embyIndex: null }));
    const emby = result.index.sources.find((row) => row.source === 'emby');
    expect(emby?.present).toBe(false);
    expect(emby?.lastSyncAt).toBeNull();
    expect(result.index.finding).toContain('本机没有 Emby/Jellyfin 名单');
    expect(result.verdict.reading).toContain('本机没有资料库名单');
    expectNoSecrets(result);
  });
});

describe('资料库状态取证入口：逐环结论', () => {
  it('全通的一条：说清显示哪枚牌子，并列出每一环的读数', () => {
    const result = buildMediaStateDiag('START-637', makeSnapshot());
    const join = result.join;
    expect(join).not.toBeNull();
    expect(join?.recordFound).toBe(true);
    expect(join?.resolvedBy).toBe('videoCode');
    expect(join?.stoppedAtRing).toBeNull();
    expect(join?.rings).toHaveLength(9);
    expect(join?.rings.every((ring) => ring.passed)).toBe(true);
    expect(join?.display.chip).toBe('真实已看');
    expect(join?.display.hint).toContain('资料库同步判定');
    expect(join?.display.showsAs).toContain('真实已看');
    expect(join?.final).toEqual({ inLibrary: true, realWatched: true, pinned: null });
    expectNoSecrets(result);
  });

  it('进度没到线的一条：断在第 6 环，理由是大白话', () => {
    const snapshot = makeSnapshot({
      embyIndex: makeIndex({
        'START-637': [makeEntry({ userData: { played: false, percent: 40, positionTicks: 400, runtimeTicks: 1000, lastPlayedAt: 1_700_000_000_000 } })],
      }),
    });
    const join = buildMediaStateDiag('START-637', snapshot).join;
    expect(join?.stoppedAtRing).toBe(6);
    expect(join?.rings[5].finding).toContain('没到 90% 这条线');
    expect(join?.matches[0].watchState).toBe('in_progress');
    expect(join?.matches[0].userData?.percent).toBe(40);
    expect(join?.display.chip).toBe('已入库');
    expect(join?.final.realWatched).toBe(false);
  });

  it('条目完全没有播放摘要：说清是资料库那头没给记录，不是本机丢了', () => {
    const snapshot = makeSnapshot({ embyIndex: makeIndex({ 'START-637': [makeEntry()] }) });
    const join = buildMediaStateDiag('START-637', snapshot).join;
    expect(join?.stoppedAtRing).toBe(6);
    expect(join?.matches[0].userData).toBeNull();
    expect(join?.matches[0].because).toContain('没给这条任何播放记录');
    expect(join?.display.chip).toBe('已入库');
  });

  it('取消已看挡着的一条：第 7 环单独说过不去，并点出这是哪一次取消', () => {
    const snapshot = makeSnapshot({
      embyIndex: makeIndex({
        'START-637': [makeEntry({ userData: { played: true, percent: 100, positionTicks: 0, runtimeTicks: 0, lastPlayedAt: 0 } })],
      }),
      watchEvidence: {
        version: 2,
        titles: {
          'START-637': {
            copies: {
              [`emby:${FAKE_URL}:item-1`]: {
                source: 'emby',
                sourceItemId: 'item-1',
                copyId: `emby:${FAKE_URL}:item-1`,
                watched: false,
                percent: 0,
                positionSec: 0,
                lastPlayedAt: 1_600_000_000_000,
                revokedAt: 1_720_000_000_000,
              },
            },
          },
        },
      },
    });
    const result = buildMediaStateDiag('START-637', snapshot);
    const join = result.join;
    // 断点就在第 7 环：条目到已看线，却被那次「取消已看」一直挡着
    expect(join?.stoppedAtRing).toBe(7);
    expect(join?.rings.filter((row) => !row.passed).map((row) => row.ring)).toEqual([7]);
    expect(join?.evidence.blockedByRevocation).toBe(true);
    expect(join?.evidence.revokedAt).toBe(1_720_000_000_000);
    expect(join?.evidence.finding).toContain('取消已看');
    expect(join?.rings[6].finding).toContain('取消已看');
    expect(join?.display.chip).toBe('已入库');
    expect(result.verdict.reading).toContain('第 7 环');
    expectNoSecrets(result);
  });

  it('被人工钉住关掉的一条：final 按钉住给，并说钉住优先', () => {
    const snapshot = makeSnapshot({
      records: [makeRecord({ mediaStateOverrides: { realWatched: false } })],
    });
    const result = buildMediaStateDiag('START-637', snapshot);
    const join = result.join;
    expect(join?.final.pinned).toEqual({ realWatched: false });
    expect(join?.final.realWatched).toBe(false);
    expect(join?.final.inLibrary).toBe(true);
    expect(join?.display.chip).toBe('已入库');
    expect(join?.rings[8].passed).toBe(false);
    expect(join?.rings[8].finding).toContain('钉住');
    expectNoSecrets(result);
  });

  it('候选顺序遮蔽的一条：第 8 环单独说没被用上的那个候选本来能判成已看', () => {
    const snapshot = makeSnapshot({
      embyIndex: makeIndex({
        'AAA-111': [makeEntry()],
        'ZZZ-999': [makeEntry({ itemId: 'item-z', userData: { played: true, percent: 100, positionTicks: 0, runtimeTicks: 0, lastPlayedAt: 1_700_000_000_000 } })],
      }),
      records: [makeRecord({ id: 'ZZZ-999', videoCode: 'AAA-111' })],
    });
    const join = buildMediaStateDiag('AAA-111', snapshot).join;
    expect(join?.candidates.map((row) => row.used)).toEqual([true, false]);
    expect(join?.rings[7].passed).toBe(false);
    expect(join?.rings[7].finding).toContain('本来能判成已看');
    expect(join?.final.realWatched).toBe(false);
  });

  it('只在 115 网盘里对上的那条：说清入库有了但已看不由它给', () => {
    const snapshot = makeSnapshot({
      embyIndex: makeIndex({}),
      drive115State: {
        version: 1,
        updatedAt: 1_729_000_000_000,
        entries: [{ key: 'k-1', code: 'START-637', title: '假标题', folderCid: 'f', rootCid: 'r', videoFileId: 'v', pickCode: '', fileName: 'fake.mp4', fileSize: 1, updatedAt: 1 }],
        stats: { roots: 1, foldersSeen: 1, indexed: 1, skipped: 0, unrecognized: 0, apiCalls: 1, truncatedFolders: 0 },
      },
      records: [makeRecord()],
    });
    const result = buildMediaStateDiag('START-637', snapshot);
    const join = result.join;
    expect(join?.final.inLibrary).toBe(true);
    expect(join?.final.realWatched).toBe(false);
    expect(join?.rings[4].passed).toBe(true);
    expect(join?.rings[5].passed).toBe(false);
    expect(join?.rings[5].finding).toContain('只说明「有这部片」');
    expect(join?.display.chip).toBe('已入库');
    expectNoSecrets(result);
  });

  it('名单空了但本机存过播放证据：已看仍要判出来（历史不会随条目一起丢）', () => {
    const snapshot = makeSnapshot({
      embyIndex: null,
      watchEvidence: {
        version: 2,
        titles: {
          'START-637': {
            copies: {
              'drive115:fake-copy': { source: 'drive115', sourceItemId: 'file-1', copyId: 'drive115:fake-copy', watched: true, percent: 100, lastPlayedAt: 1_720_000_000_000 },
            },
          },
        },
      },
    });
    const result = buildMediaStateDiag('START-637', snapshot);
    const join = result.join;
    expect(join?.final.realWatched).toBe(true);
    expect(join?.display.chip).toBe('真实已看');
    expect(join?.rings.find((row) => row.ring === 3)?.passed).toBe(false);
    expect(join?.stoppedAtRing).toBe(3);
    expect(join?.evidence.watchedKeysHit).toEqual(['START-637']);
    // 已看来自本机存过的播放记录，牌子仍在，但要说清名单里已经没有这条了
    expect(join?.display.showsAs).toContain('没能更进一步');
    expect(result.verdict.reading).toContain('真实已看');
    expectNoSecrets(result);
  });

  it('给记录 id 与给番号走的同一条结论', () => {
    const snapshot = makeSnapshot({ records: [makeRecord({ id: 'v-9527', videoCode: 'START-637' })] });
    const byId = buildMediaStateDiag('v-9527', snapshot);
    const byCode = buildMediaStateDiag('START-637', snapshot);
    expect(byId.input.kind).toBe('recordId');
    expect(byId.join?.resolvedBy).toBe('recordId');
    expect(byId.join?.record).toEqual(byCode.join?.record);
    expect(byId.join?.final).toEqual(byCode.join?.final);
    expectNoSecrets(byId);
  });

  it('钉住没关、番号带下划线：两条路径同判已看（旧的双口径差值已被同一把钥匙消掉）', () => {
    // 旧行为：站点那条路径（computeEmbyHidingHit）先归一再比，番号库牌子那条只把候选原样大写
    // 去比已看清单 → 「已入库」有、「真实已看」丢，两个页面互相打脸。
    // 现在两维共用 videoCodeLookupKeys，同一条记录必须两维同时出牌、两条路径同一个结论。
    const snapshot = makeSnapshot({
      embyIndex: makeIndex({
        'START-637': [makeEntry({ userData: { played: true, percent: 100, positionTicks: 0, runtimeTicks: 0, lastPlayedAt: 1_700_000_000_000 } })],
      }),
      records: [makeRecord({ id: 'rec-underline', videoCode: 'START_637' })],
    });
    const result = buildMediaStateDiag('START_637', snapshot);
    const join = result.join;
    expect(join?.candidates[0].normalized).toBe('START-637');
    expect(join?.candidates[0].hit.inLibrary).toBe(true);
    expect(join?.candidates[0].hit.realWatched).toBe(true);
    expect(join?.final.inLibrary).toBe(true);
    expect(join?.final.realWatched).toBe(true);
    expect(join?.display.chip).toBe('真实已看');
    expect(join?.rings[4].passed).toBe(true);
    expect(join?.rings[6].passed).toBe(true);
    expect(join?.stoppedAtRing).toBeNull();
    expect(join?.evidence.watchedKeysHit).toEqual(['START-637']);
    // 站点那条路径与牌子必须同判：这里不再允许出现"一条判到、一条判不到"的差值
    expect(computeEmbyHidingHit(snapshot.embyIndex, 'START_637', snapshot.servers)).toEqual({ inLibrary: true, realWatched: true });
    expect(join?.final.realWatched).toBe(true);
    expectNoSecrets(result);
  });

  it('地址只改大小写：条目既被对账留着、判定链也认，两维同时出牌', () => {
    // 旧行为：读侧按大小写敏感比地址 → 对账白名单保住了条目，判定链却一条都不认，界面全空。
    const snapshot = makeSnapshot({
      servers: [makeServer({ url: FAKE_URL_OTHER_CASE })],
      embyIndex: makeIndex({
        'START-637': [makeEntry({ userData: { played: true, percent: 100, positionTicks: 0, runtimeTicks: 0, lastPlayedAt: 1_700_000_000_000 } })],
      }),
    });
    const result = buildMediaStateDiag('START-637', snapshot);
    const join = result.join;
    expect(join?.final).toEqual({ inLibrary: true, realWatched: true, pinned: null });
    expect(join?.stoppedAtRing).toBeNull();
    expect(join?.display.chip).toBe('真实已看');
    expect(join?.rings[4].passed).toBe(true);
    expect(join?.rings[4].finding).toContain('对上了 1 条');
    expect(join?.rings[6].passed).toBe(true);
    expectNoSecrets(result);
  });

  it('查无此条要说清，不静默给空对象', () => {
    const noRecord = buildMediaStateDiag('NOPE-404', makeSnapshot());
    expect(noRecord.input.kind).toBe('unknown');
    expect(noRecord.join?.recordFound).toBe(false);
    expect(noRecord.join?.note).toContain('查不到');
    expect(noRecord.join?.note).toContain('NOPE-404');
    expect(noRecord.join?.rings.length).toBe(9);
    expect(noRecord.verdict.reading).toContain('查不到');
    expectNoSecrets(noRecord);

    // 名单里有、番号库里却没这条记录：要说清是哪儿缺，不能只说"没数据"
    const onlyInIndex = buildMediaStateDiag('LIB-ONLY-7', makeSnapshot({
      embyIndex: makeIndex({ 'LIB-ONLY-7': [makeEntry({ itemId: 'i-lib' })] }),
    }));
    expect(onlyInIndex.join?.recordFound).toBe(false);
    expect(onlyInIndex.join?.note).toContain('名单里有它');
    expect(onlyInIndex.join?.note).toContain('牌子只挂在番号库记录上');
    expectNoSecrets(onlyInIndex);
  });

  it('每个来源都带计数口径说明；已看证据里孤儿番号单独点出来', () => {
    const snapshot = makeSnapshot({
      embyIndex: makeIndex({ 'START-637': [makeEntry()] }),
      watchEvidence: {
        version: 2,
        titles: {
          'GONE-001': {
            copies: {
              'emby:fake:old-item': { source: 'emby', sourceItemId: 'old-item', copyId: 'emby:fake:old-item', watched: true, percent: 100, lastPlayedAt: 1_720_000_000_000 },
            },
          },
        },
      },
    });
    const result = buildMediaStateDiag(undefined, snapshot);
    // 每个来源都要说清自己的计数是按什么算的（115 与本地文件本来就没有播放状态）
    expect(result.index.sources.every((row) => row.countingNote.length > 4)).toBe(true);
    const evidence = result.index.sources.find((row) => row.source === 'watchEvidence');
    expect(evidence?.notCanonicalCodeCount).toBe(1);
    expect(evidence?.sampleCodes).toEqual(['GONE-001']);
    expect(result.index.finding).toContain('名单里却已经没有这部片');
    expectNoSecrets(result);
  });

  it('省略 input 时不出 join，但总体各段齐全', () => {
    const result = buildMediaStateDiag(undefined, makeSnapshot());
    expect(result.input.kind).toBe('overall');
    expect(result.join).toBeNull();
    expect(result.settings.switches.length).toBeGreaterThan(0);
    expect(result.index.sources.map((row) => row.source)).toEqual(['emby', 'drive115', 'localMedia', 'watchEvidence']);
    expectNoSecrets(result);
  });
});

describe('资料库状态取证入口：失败样本分类', () => {
  it('五类失败各自分对，并给出全量计数', () => {
    const snapshot = makeSnapshot({
      embyIndex: makeIndex({
        // 1) 归一后为空
        '!!': [makeEntry({ itemId: 'i-noise' })],
        // 2) 归一后番号库里对不上任何记录
        'MISS-404': [makeEntry({ itemId: 'i-miss' })],
        // 3) 对上了记录，但条目记在不被认得的服务器上
        'OFF-001': [makeEntry({ itemId: 'i-off', serverUrl: FAKE_DISABLED_URL })],
        // 4) 对上了、服务器也认，但播放状态不是已看
        'SLOW-002': [makeEntry({ itemId: 'i-slow', userData: { played: false, percent: 30, positionTicks: 300, runtimeTicks: 1000, lastPlayedAt: 1_700_000_000_000 } })],
        // 5) 派生是已看，却被钉住关掉
        'PIN-003': [makeEntry({ itemId: 'i-pin', userData: { played: true, percent: 100, positionTicks: 0, runtimeTicks: 0, lastPlayedAt: 1_700_000_000_000 } })],
        // 6) 名单里存成下划线写法：记录里是横线，判定链按归一后的值查，落空
        'UNDER_004': [makeEntry({ itemId: 'i-under', userData: { played: true, percent: 100, positionTicks: 0, runtimeTicks: 0, lastPlayedAt: 1_700_000_000_000 } })],
      }),
      records: [
        makeRecord({ id: 'r-off', videoCode: 'OFF-001' }),
        makeRecord({ id: 'r-slow', videoCode: 'SLOW-002' }),
        makeRecord({ id: 'r-pin', videoCode: 'PIN-003', mediaStateOverrides: { realWatched: false } }),
        makeRecord({ id: 'r-under', videoCode: 'UNDER-004' }),
      ],
      servers: [makeServer()],
    });
    const result = buildMediaStateDiag(undefined, snapshot);
    const totals = result.sampleMisses.totals;
    expect(totals.codeUnnormalizable).toBeGreaterThanOrEqual(1);
    expect(totals.codeNotInRecords).toBeGreaterThanOrEqual(1);
    expect(totals.serverNotEnabled).toBeGreaterThanOrEqual(1);
    expect(totals.watchStateNotWatched).toBe(1);
    expect(totals.pinnedOff).toBe(1);
    expect(result.sampleMisses.items.length).toBeLessThanOrEqual(10);

    const byCode = new Map(result.sampleMisses.items.map((item) => [item.code, item]));
    expect(byCode.get('SLOW-002')?.reason).toBe('watchStateNotWatched');
    expect(byCode.get('OFF-001')?.reason).toBe('serverNotEnabled');
    expect(byCode.get('PIN-003')?.reason).toBe('pinnedOff');
    expect(byCode.get('MISS-404')?.reason).toBe('codeNotInRecords');
    expect(byCode.get('!!')?.reason).toBe('codeUnnormalizable');
    // 下划线那条：分类归到"归一后对不上"，理由要点出存的写法与归一后的值
    expect(byCode.get('UNDER_004')?.reason).toBe('codeNotInRecords');
    expect(byCode.get('UNDER_004')?.normalizedCode).toBe('UNDER-004');
    expect(byCode.get('UNDER_004')?.detail).toContain('归一后是 UNDER-004');
    // 每类都要说得出判定依据，不能只给个标签
    for (const item of result.sampleMisses.items) {
      expect(item.detail.length).toBeGreaterThan(4);
      expect(item.reasonLabel).toBe(MISS_REASON_LABELS[item.reason]);
      expect(item.itemName ?? '').toBe('');
    }
    expect(result.sampleMisses.finding).toContain('最集中在这一类');
    expectNoSecrets(result);
  });

  it('样本条目里不回显片名、路径与带凭据的封面地址', () => {
    const snapshot = makeSnapshot({
      embyIndex: makeIndex({
        'MISS-404': [makeEntry({ itemId: 'i-miss' })],
      }),
      records: [],
    });
    const result = buildMediaStateDiag(undefined, snapshot);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('假片名');
    expect(serialized).not.toContain('假标题');
    expect(serialized).not.toContain('/mnt/media/');
    expectNoSecrets(result);
  });

  it('一切正常时不硬凑失败样本', () => {
    const result = buildMediaStateDiag(undefined, makeSnapshot());
    expect(Object.values(result.sampleMisses.totals).reduce((a, b) => a + b, 0)).toBe(0);
    expect(result.sampleMisses.items).toEqual([]);
    expect(result.sampleMisses.finding).toContain('看不出主要失败模式');
  });
});

describe('资料库状态取证入口：脱敏工具自身', () => {
  it('scrub 丢掉凭据键并抹掉查询串', () => {
    const scrubbed = scrub({
      apiKey: FAKE_API_KEY,
      accessToken: FAKE_ACCESS_TOKEN,
      password: FAKE_PASSWORD,
      cookie: FAKE_COOKIE,
      keep: 'ok',
      nested: [{ coverImageUrl: `${FAKE_URL}/Images/Primary?api_key=${FAKE_API_KEY}` }],
    }, 0) as Record<string, unknown>;
    expect(scrubbed.apiKey).toBeUndefined();
    expect(scrubbed.accessToken).toBeUndefined();
    expect(scrubbed.password).toBeUndefined();
    expect(scrubbed.cookie).toBeUndefined();
    expect(scrubbed.keep).toBe('ok');
    expect(JSON.stringify(scrubbed)).not.toContain(FAKE_API_KEY);
  });

  it('地址只留 host:port，路径与查询串一律丢掉', () => {
    expect(urlAuthority(`${FAKE_URL}/emby/Library?api_key=${FAKE_API_KEY}`).hostPort).toBe('media.test.invalid:8096');
    expect(urlAuthority('http://user:pw@media2.test.invalid:8097/x').hostPort).toBe('media2.test.invalid:8097');
    expect(urlAuthority('not a url at all').unreadable).toBe(true);
    expect(urlAuthority('').hostPort).toBe('');
    expect(safeServerKey('jellyfin', FAKE_URL)).toBe('jellyfin:media.test.invalid:8096');
  });

  it('explainWatchState 四种形态各说各的', () => {
    expect(explainWatchState(undefined)).toContain('没给这条任何播放记录');
    expect(explainWatchState({ played: true, percent: 0, positionTicks: 0, runtimeTicks: 0, lastPlayedAt: 0 })).toContain('标成了已看');
    expect(explainWatchState({ played: false, percent: 95, positionTicks: 0, runtimeTicks: 0, lastPlayedAt: 0 })).toContain('到了 90%');
    expect(explainWatchState({ played: false, percent: 50, positionTicks: 500, runtimeTicks: 1000, lastPlayedAt: 0 })).toContain('没到 90%');
    expect(explainWatchState({ played: false, percent: 0, positionTicks: 0, runtimeTicks: 0, lastPlayedAt: 0 })).toContain('进度是 0');
  });
});

describe('资料库状态取证入口：raw 与 limits 说实话', () => {
  it('raw 带上关键读数，同时列明拿不到的部分', () => {
    const result = buildMediaStateDiag('START-637', makeSnapshot());
    expect(result.raw.embyIndexUpdatedAt).toBe(1_730_000_000_000);
    expect(result.raw.hitMapSize).toBe(1);
    expect(result.raw.recordCount).toBe(1);
    expect(result.raw.storageKeysRead).toContain('emby_library_state');
    expect(result.limits.length).toBeGreaterThanOrEqual(4);
    expect(result.limits.join('')).toContain('lastPlayedAt');
    expectNoSecrets(result);
  });
});
