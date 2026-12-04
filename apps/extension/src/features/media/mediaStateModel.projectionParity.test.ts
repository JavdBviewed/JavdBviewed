/**
 * @file mediaStateModel.projectionParity.test.ts
 * @description 派生集合按快照复用的**逐键 parity** 钉（12-04 纯性能改动）：
 * 同一份假数据下，「改动前那份算法」（本文件里按 base 提交逐行抄出来的 legacyBuild）与
 * 「改动后自算一份」/「改动后传入预算好的派生集合」三种走法，输出的键序、键集、两维结论、
 * 钉住标记必须一字不差。翻页复用只允许省时间，不允许改判定。
 * @module features/media
 */
import { describe, expect, it } from 'vitest';
import {
  buildMediaStateHitMap,
  computeEmbyHidingHit,
  getMediaStateRecordKey,
  hasDrive115Hit,
  normalizeMediaStateOverrides,
  prepareMediaStateProjections,
  type BuildMediaStateHitMapInput,
  type MediaStateHit,
} from './mediaStateModel';
import { buildCatalogPresenceKeys, matchesCatalogPresence, matchesWatchedCode, projectWatchedKeys } from './watchProjection';
import { buildLocalMediaCodeSet, hasLocalMediaHit, type LocalMediaLibraryIndex } from '../localMediaLibrary';
import type { EmbyLibraryIndex, EmbyLibraryIndexEntry } from '../embyLibrary/types';
import { normalizeDrive115LibraryState, type Drive115LibraryIndexState } from '../drive115/mediaLibrary';
import type { VideoRecord } from '../../types';

/** Unix 毫秒：索引/条目观察时间基准 */
const BASE_TS = 1764720000000;

/** 与 perfchip 同一做法：全假域名假番号，不连真实站点、不连真实 Emby。 */
const FAKE_URL = 'https://emby.invalid.test';

/** 确定性伪随机（固定种子 → 每次跑同一份数据，parity 才可复现）。 */
function makeRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
}

const pad = (value: number, width: number): string => String(value).padStart(width, '0');

/**
 * 改动前那份实现的逐行抄本（只用 base 提交就已存在的导出）。
 * 任何一条判定路径与仓库现在的写法有出入，下面的 parity 断言就会红——这正是本文件的目的。
 */
function legacyBuildMediaStateHitMap(input: BuildMediaStateHitMapInput): Map<string, MediaStateHit> {
  const map = new Map<string, MediaStateHit>();
  const records = Array.isArray(input.records) ? input.records : [];

  const watched = projectWatchedKeys(input.embyIndex, input.servers, input.watchEvidence);
  const localCodes = buildLocalMediaCodeSet(input.localState);
  const catalogPresence = buildCatalogPresenceKeys(input.embyIndex, input.servers);
  for (const record of records) {
    if (!record || typeof record !== 'object') continue;
    const candidates = [...new Set([record.videoCode, record.id]
      .map((value) => String(value ?? '').trim())
      .filter(Boolean))];

    let hit: MediaStateHit | null = null;
    for (const code of candidates) {
      const embyHit = computeEmbyHidingHit(input.embyIndex, code, input.servers);
      const candidateHit: MediaStateHit = {
        inLibrary: matchesCatalogPresence(catalogPresence, code) || embyHit.inLibrary
          || hasDrive115Hit(input.drive115State, code)
          || hasLocalMediaHit(localCodes, code),
        realWatched: matchesWatchedCode(watched, code),
      };
      if (!candidateHit.inLibrary && !candidateHit.realWatched) continue;
      hit = candidateHit;
      break;
    }

    const pinned = normalizeMediaStateOverrides(record.mediaStateOverrides);
    const finalHit: MediaStateHit = {
      inLibrary: pinned?.inLibrary ?? Boolean(hit?.inLibrary),
      realWatched: pinned?.realWatched ?? Boolean(hit?.realWatched),
    };
    if (!finalHit.inLibrary && !finalHit.realWatched) continue;
    if (pinned) finalHit.pinned = pinned;

    const key = getMediaStateRecordKey(record);
    if (key) map.set(key, finalHit);
  }

  return map;
}

/** 三种走法的逐键对照：键序 + 键集 + 每键两维 + 每键钉住标记。 */
function expectSameHitMap(a: Map<string, MediaStateHit>, b: Map<string, MediaStateHit>): void {
  expect([...b.keys()]).toEqual([...a.keys()]);
  expect(b.size).toBe(a.size);
  for (const [key, hit] of a) {
    const other = b.get(key);
    expect(other, `缺键 ${key}`).toBeDefined();
    expect(other?.inLibrary, `${key}.inLibrary`).toBe(hit.inLibrary);
    expect(other?.realWatched, `${key}.realWatched`).toBe(hit.realWatched);
    expect(other?.pinned ?? null).toEqual(hit.pinned ?? null);
  }
}

/** 造一份规模可控的索引：entries 与 catalog 同步增长（真索引两者都整份扫）。 */
function makeIndex(entryCount: number): EmbyLibraryIndex {
  const rnd = makeRandom(20261204);
  const entries: Record<string, EmbyLibraryIndexEntry[]> = {};
  const catalog: EmbyLibraryIndex['catalog'] = {};
  for (let i = 1; i <= entryCount; i += 1) {
    const code = `PAR-${pad(i, 5)}`;
    const played = i % 5 < 3;
    const entry: EmbyLibraryIndexEntry = {
      serverType: i % 7 === 0 ? 'jellyfin' : 'emby',
      serverName: '假库',
      serverUrl: FAKE_URL,
      itemId: `item-${pad(i, 6)}`,
      itemName: code,
      path: `/media/${code}.mp4`,
      userData: {
        played,
        positionTicks: played ? 40000000000 : 0,
        runtimeTicks: 40000000000,
        percent: played ? 100 : Math.floor(rnd() * 40),
        lastPlayedAt: played ? BASE_TS + i : 0,
      },
      updatedAt: BASE_TS,
    };
    entries[code] = [entry];
    catalog[`media:${pad(i, 64)}`] = { ...entry, code };
  }
  return { entries, catalog, updatedAt: BASE_TS };
}

/** 造记录：一半番号与索引对得上，一半对不上；掺入只认 id、脏值、钉住三种行。 */
function makeRecords(count: number): VideoRecord[] {
  const rnd = makeRandom(777);
  const out: VideoRecord[] = [];
  for (let i = 1; i <= count; i += 1) {
    const inIndex = i % 2 === 0;
    const code = inIndex ? `PAR-${pad(((i * 13) % 2400) + 1, 5)}` : `NOMATCH-${pad(i, 5)}`;
    const shaped = i % 11 === 0 ? code.replace('-', '_') : (i % 13 === 0 ? code.replace('-', '') : code);
    const record: VideoRecord = {
      id: i % 17 === 0 ? `onlyid-${i}` : shaped,
      videoCode: i % 17 === 0 ? undefined : shaped,
      title: `假标题 ${shaped}`,
      status: 'viewed',
      createdAt: 1,
      updatedAt: 2,
    };
    if (i % 23 === 0) record.mediaStateOverrides = { inLibrary: true, realWatched: false };
    if (i % 29 === 0) record.mediaStateOverrides = { realWatched: true };
    // 脏值行：判定入口自己会丢掉非 boolean 维度，这里要能把它塞进去才测得到那条路
    if (i % 31 === 0) record.mediaStateOverrides = { inLibrary: '脏值' as unknown as boolean, realWatched: 1 as unknown as boolean };
    if (i % 37 === 0) record.mediaStateOverrides = null as unknown as VideoRecord['mediaStateOverrides'];
    if (i % 41 === 0) record.videoCode = '  ';
    if (i % 43 === 0 && rnd() > 0.5) record.videoCode = `${shaped} `;
    out.push(record);
  }
  out.push(null as unknown as VideoRecord, undefined as unknown as VideoRecord);
  return out;
}

/** 115 索引：掺一条带空格的番号，钉住「原样大写 + 候选 trim」这套比较口径不能被改宽。 */
function makeDrive115State(count: number): Drive115LibraryIndexState {
  const entries: Array<Record<string, unknown>> = [];
  for (let i = 1; i <= count; i += 1) {
    const code = i % 9 === 0 ? ` PAR-${pad(i, 5)} ` : `PAR-${pad(i, 5)}`;
    entries.push({
      key: `root:${i}`,
      code: i % 4 === 0 ? '' : code,
      title: `假条目 ${i}`,
      folderCid: `c${i}`,
      folderName: `PAR-${pad(i, 5)}`,
      rootCid: 'r1',
      videoFileId: `v${i}`,
      pickCode: `p${i}`,
      fileName: `PAR-${pad(i, 5)}.mp4`,
      fileSize: 1024 * i,
      updatedAt: BASE_TS,
    });
  }
  return normalizeDrive115LibraryState({ version: 1, updatedAt: BASE_TS, entries, stats: {} });
}

/** 本地文件索引：只给判定要读的字段，形状由 parse 之外的路径直接注入。 */
function makeLocalState(count: number): LocalMediaLibraryIndex {
  const list: LocalMediaLibraryIndex['entries'] = [];
  for (let i = 1; i <= count; i += 1) {
    list.push({
      serverType: 'local' as const,
      serverName: '本机',
      relativePath: `PAR-${pad(i, 5)}/x.mp4`,
      fileName: 'x.mp4',
      code: `PAR-${pad(i, 5)}`,
      size: 1,
      mtime: BASE_TS,
      updatedAt: BASE_TS,
      producerId: 'p1',
      sourceId: 's1',
      key: JSON.stringify(['p1', 's1', `PAR-${pad(i, 5)}/x.mp4`]),
    });
  }
  return { version: 1, updatedAt: BASE_TS, entries: list };
}

/** 持久播放证据：掺一条「来源已撤销」，让撤销围栏也走一遍对照。 */
function makeEvidence(): unknown {
  return {
    version: 2,
    titles: {
      'PAR-00001': { copies: { 'emby:item-000001': { source: 'emby', copyId: 'emby:item-000001', watched: true, percent: 100, lastPlayedAt: BASE_TS } } },
      'PAR-00002': { copies: { 'emby:item-000002': { source: 'emby', copyId: 'emby:item-000002', watched: true, percent: 100, lastPlayedAt: BASE_TS } } },
      'PAR-00003': { copies: { 'drive115:1': { source: 'drive115', copyId: 'drive115:1', watched: false, revokedSource: 'drive115', percent: 0 } } },
      'nomatch': { copies: { 'jellyfin:x': { source: 'jellyfin', copyId: 'jellyfin:x', watched: true, percent: 100 } } },
    },
  };
}

const SERVER_MATRIX: Array<{ name: string; servers: unknown }> = [
  { name: '单台启用', servers: [{ type: 'emby', url: FAKE_URL, enabled: true }] },
  { name: '地址大写带尾斜杠', servers: [{ type: 'emby', url: 'https://EMBY.INVALID.TEST//', enabled: true }] },
  { name: '全部禁用', servers: [{ type: 'emby', url: FAKE_URL, enabled: false }] },
  { name: '只配 jellyfin', servers: [{ type: 'jellyfin', url: FAKE_URL, enabled: true }] },
  { name: '无配置', servers: [] },
];

describe('派生集合复用的逐键 parity（400 行 × 三档索引）', () => {
  const records = makeRecords(400);

  for (const entryCount of [750, 1500, 3000]) {
    it(`${entryCount} 条索引：三种走法逐键相等`, () => {
      const input: BuildMediaStateHitMapInput = {
        records,
        embyIndex: makeIndex(entryCount),
        drive115State: makeDrive115State(Math.floor(entryCount / 3)),
        localState: makeLocalState(Math.floor(entryCount / 5)),
        watchEvidence: makeEvidence(),
        servers: SERVER_MATRIX[0].servers,
      };

      const before = legacyBuildMediaStateHitMap(input);
      const selfComputed = buildMediaStateHitMap(input);
      const reused = buildMediaStateHitMap(input, prepareMediaStateProjections(input));

      expect(before.size).toBeGreaterThan(0);
      expectSameHitMap(before, selfComputed);
      expectSameHitMap(before, reused);
    });
  }

  it('五档服务器配置 × 1500 条索引：逐键相等（含全禁用/大写地址/jellyfin）', () => {
    const index = makeIndex(1500);
    for (const variant of SERVER_MATRIX) {
      const input: BuildMediaStateHitMapInput = {
        records,
        embyIndex: index,
        drive115State: makeDrive115State(500),
        localState: makeLocalState(300),
        watchEvidence: makeEvidence(),
        servers: variant.servers,
      };
      const before = legacyBuildMediaStateHitMap(input);
      expectSameHitMap(before, buildMediaStateHitMap(input));
      expectSameHitMap(before, buildMediaStateHitMap(input, prepareMediaStateProjections(input)));
    }
  });

  it('同一份派生集合连翻 8 页：与逐页各算一遍逐键相等', () => {
    const input: BuildMediaStateHitMapInput = {
      records: [],
      embyIndex: makeIndex(1500),
      drive115State: makeDrive115State(500),
      localState: makeLocalState(300),
      watchEvidence: makeEvidence(),
      servers: SERVER_MATRIX[0].servers,
    };
    const projections = prepareMediaStateProjections(input);
    for (let page = 0; page < 8; page += 1) {
      const rows = records.slice(page * 50, page * 50 + 50);
      expect(rows.length).toBeGreaterThan(0);
      const before = legacyBuildMediaStateHitMap({ ...input, records: rows });
      const after = buildMediaStateHitMap({ ...input, records: rows }, projections);
      expectSameHitMap(before, after);
    }
  });

  it('空索引 / 空 records / 脏入参：三种走法都产出空表且互不报错', () => {
    const empty: BuildMediaStateHitMapInput = {
      records: [null, undefined, {}] as unknown as VideoRecord[],
      embyIndex: { entries: {}, catalog: {}, updatedAt: BASE_TS },
      drive115State: null,
      localState: null,
      watchEvidence: undefined,
      servers: undefined,
    };
    expect(legacyBuildMediaStateHitMap(empty).size).toBe(0);
    expect(buildMediaStateHitMap(empty).size).toBe(0);
    expect(buildMediaStateHitMap(empty, prepareMediaStateProjections(empty)).size).toBe(0);
  });

  it('派生集合与行无关：换一批行复用同一份，结果等于按那批行自算', () => {
    const index = makeIndex(800);
    const snapshot = {
      embyIndex: index,
      drive115State: makeDrive115State(200),
      localState: makeLocalState(120),
      watchEvidence: makeEvidence(),
      servers: SERVER_MATRIX[1].servers,
    };
    const projections = prepareMediaStateProjections(snapshot);
    for (const rows of [records.slice(0, 40), records.slice(40, 90), records.slice(120, 160)]) {
      const reused = buildMediaStateHitMap({ records: rows, ...snapshot }, projections);
      const fresh = buildMediaStateHitMap({ records: rows, ...snapshot });
      expectSameHitMap(fresh, reused);
    }
  });
});
