/**
 * @file mediaStateModel.keyParity.test.ts
 * @description 「已入库」与「真实已看」共用同一把钥匙的成对验收（追加 A）。
 * 索引一律由真实 `buildLibraryIndex(server, items)` 产出再喂 hit map——
 * 现有 records 用例全是手搓 entries，正是键分叉能长期存活的原因，这里不重复那个做法。
 * 每组矩阵都断言同一件事：条目 played=true 时，两个维度不得一个 true 一个 false。
 * @module features/media
 */
import { describe, expect, it } from 'vitest';
import { buildMediaStateHitMap, computeEmbyHidingHit } from './mediaStateModel';
import { hasWatchedEvidence } from './watchHistory';
import { buildLibraryIndex } from '../embyLibrary/domain/libraryIndex';
import { computeWatchState } from '../embyLibrary/domain/watchState';
import type { EmbyLibraryIndex, EmbyMediaItem, EmbyMediaServer } from '../embyLibrary/types';
import type { VideoRecord } from '../../types';

/** Unix 毫秒：条目最后播放时间 */
const LAST_PLAYED = 1764720000000;

/** 写侧地址故意带大写与尾斜杠，设置里改成小写——正是缺陷②的形状 */
const WRITE_SERVER: EmbyMediaServer = {
  id: 's-home',
  type: 'emby',
  name: 'Home',
  url: 'http://Emby.Home:8096/',
  apiKey: 'k',
  enabled: true,
};

const SETTINGS_URL = 'http://emby.home:8096';

function makeItem(overrides: Partial<EmbyMediaItem> = {}): EmbyMediaItem {
  return {
    Id: 'item-1',
    Name: 'ABC-123',
    Path: '/movies/ABC-123/ABC-123.mkv',
    RunTimeTicks: 1000,
    UserData: { Played: true, PlayedPercentage: 100, PlaybackPositionTicks: 1000, LastPlayedDate: new Date(LAST_PLAYED).toISOString() },
    ...overrides,
  } as EmbyMediaItem;
}

function makeIndex(items: EmbyMediaItem[], server: EmbyMediaServer = WRITE_SERVER): EmbyLibraryIndex {
  return buildLibraryIndex(server, items, LAST_PLAYED);
}

function makeRecord(code: string): VideoRecord {
  return { id: code, videoCode: code, title: '测试标题', status: 'viewed', createdAt: 1, updatedAt: 1 } as VideoRecord;
}

/** 同一份索引 + 同一份配置，取该番号在牌子侧与站点侧的两种结论 */
function parityOf(index: EmbyLibraryIndex, code: string, servers: unknown): {
  recordsChip: { inLibrary: boolean; realWatched: boolean } | undefined;
  siteSide: { inLibrary: boolean; realWatched: boolean };
} {
  const chip = buildMediaStateHitMap({ records: [makeRecord(code)], embyIndex: index, drive115State: null, servers });
  return { recordsChip: chip.get(code), siteSide: computeEmbyHidingHit(index, code, servers) };
}

describe('真实索引下的两维成对矩阵（追加 A）', () => {
  it('① 番号四种写法：两维同判，且牌子侧与站点侧结论一致', () => {
    const index = makeIndex([makeItem()]);
    const servers = [{ type: 'emby', url: SETTINGS_URL, enabled: true }];

    for (const code of ['ABC-123', 'abc-123', 'ABC123', 'ABC_123']) {
      const { recordsChip, siteSide } = parityOf(index, code, servers);
      expect(recordsChip, `记录写 ${code}`).toEqual({ inLibrary: true, realWatched: true });
      expect(siteSide, `站点侧 ${code}`).toEqual({ inLibrary: true, realWatched: true });
    }
  });

  it('① 相近番号不被顺手命中（归一化只收同一等价类）', () => {
    const index = makeIndex([makeItem()]);
    const servers = [{ type: 'emby', url: SETTINGS_URL, enabled: true }];

    for (const code of ['ABC-124', 'AB-123', 'ABC-12']) {
      const { recordsChip, siteSide } = parityOf(index, code, servers);
      expect(recordsChip, `记录写 ${code}`).toBeUndefined();
      expect(siteSide, `站点侧 ${code}`).toEqual({ inLibrary: false, realWatched: false });
    }
  });

  it('② 条目地址大写、设置小写：两个维度不再整条不命中', () => {
    const index = makeIndex([makeItem()]);
    const { recordsChip, siteSide } = parityOf(index, 'ABC-123', [{ type: 'emby', url: SETTINGS_URL, enabled: true }]);

    expect(siteSide).toEqual({ inLibrary: true, realWatched: true });
    expect(recordsChip).toEqual({ inLibrary: true, realWatched: true });
  });

  it('② 协议 / host / 尾斜杠三种大小写与斜杠写法结论一致', () => {
    const index = makeIndex([makeItem()]);

    for (const url of [
      'http://emby.home:8096',
      'HTTP://EMBY.HOME:8096',
      'http://Emby.Home:8096/',
      'http://emby.home:8096//',
      'https://Media.Example',
    ]) {
      const servers = [{ type: url === 'https://Media.Example' ? 'emby' : 'emby', url, enabled: true }];
      const expected = url === 'https://Media.Example' ? 'absent' : 'hit';
      if (expected === 'absent') {
        // 另一台主机（https://media.example）不该被 http://Emby.Home 的条目命中
        expect(parityOf(index, 'ABC-123', servers).recordsChip, `配置写 ${url}`).toBeUndefined();
        expect(parityOf(index, 'ABC-123', servers).siteSide).toEqual({ inLibrary: false, realWatched: false });
        continue;
      }
      const { recordsChip, siteSide } = parityOf(index, 'ABC-123', servers);
      expect(siteSide, `配置写 ${url}`).toEqual({ inLibrary: true, realWatched: true });
      expect(recordsChip, `配置写 ${url}`).toEqual({ inLibrary: true, realWatched: true });
    }
  });

  it('③ 服务器类型一致才出牌；类型改过（条目 jellyfin / 配置 emby）时两维同时为假', () => {
    const jellyfinServer: EmbyMediaServer = { ...WRITE_SERVER, type: 'jellyfin' };
    const index = makeIndex([makeItem()], jellyfinServer);
    const matched = parityOf(index, 'ABC-123', [{ type: 'jellyfin', url: SETTINGS_URL, enabled: true }]);
    const mismatched = parityOf(index, 'ABC-123', [{ type: 'emby', url: SETTINGS_URL, enabled: true }]);

    expect(matched.recordsChip).toEqual({ inLibrary: true, realWatched: true });
    expect(mismatched.recordsChip).toBeUndefined();
    expect(mismatched.siteSide).toEqual({ inLibrary: false, realWatched: false });
  });

  it('③ 同一番号分散在两台服务器、只配置了其中一台：按已配置那台出牌且两维一致', () => {
    const embyIndex = makeIndex([makeItem()], WRITE_SERVER);
    const otherIndex = makeIndex([makeItem({ Id: 'item-9' })], { ...WRITE_SERVER, id: 's-other', url: 'http://other.host:8096' });
    const index: EmbyLibraryIndex = {
      entries: { 'ABC-123': [...(embyIndex.entries['ABC-123'] || []), ...(otherIndex.entries['ABC-123'] || [])] },
      updatedAt: LAST_PLAYED,
    };
    const onlyConfigured = parityOf(index, 'ABC-123', [{ type: 'emby', url: SETTINGS_URL, enabled: true }]);
    expect(onlyConfigured.recordsChip).toEqual({ inLibrary: true, realWatched: true });

    const unwatchedOther = buildMediaStateHitMap({
      records: [makeRecord('ABC-123')],
      embyIndex: {
        entries: { 'ABC-123': [...(embyIndex.entries['ABC-123'] || []), ...otherIndex.entries['ABC-123'].map((e) => ({ ...e, userData: undefined }))] },
        updatedAt: LAST_PLAYED,
      },
      drive115State: null,
      servers: [{ type: 'emby', url: 'http://other.host:8096', enabled: true }],
    }).get('ABC-123');
    expect(unwatchedOther).toEqual({ inLibrary: true, realWatched: false });
  });

  it('④ percent=100.5 / 90 / 89.99：computeWatchState 与 hasWatchedEvidence 必须同判', () => {
    const cases: Array<[number, boolean]> = [[100.5, true], [100, true], [95, true], [90, true], [89.99, false], [50, false], [0, false]];

    for (const [percent, watched] of cases) {
      const userData = { played: false, percent, positionTicks: Math.round(percent * 10), runtimeTicks: 1000, lastPlayedAt: LAST_PLAYED };
      const byIndexState = computeWatchState(userData) === 'watched';
      const byEvidence = hasWatchedEvidence({ watched: false, percent, lastPlayedAt: LAST_PLAYED });
      expect(byEvidence, `percent=${percent} 两侧判定不一致`).toBe(byIndexState);
      expect(byIndexState, `percent=${percent}`).toBe(watched);
    }
  });

  it('④ 条目进度 percent=100.5 时牌子与站点侧都给真实已看（超 100 的脏进度不被当成没看完）', () => {
    const index: EmbyLibraryIndex = {
      entries: { 'ABC-123': [{ serverType: 'emby', serverName: 'Home', serverUrl: WRITE_SERVER.url, itemId: 'item-1', itemName: 'ABC-123', updatedAt: LAST_PLAYED, userData: { played: false, percent: 100.5, positionTicks: 1005, runtimeTicks: 1000, lastPlayedAt: LAST_PLAYED } }] },
      updatedAt: LAST_PLAYED,
    };
    const servers = [{ type: 'emby', url: SETTINGS_URL, enabled: true }];
    const { recordsChip, siteSide } = parityOf(index, 'ABC123', servers);

    expect(siteSide).toEqual({ inLibrary: true, realWatched: true });
    expect(recordsChip).toEqual({ inLibrary: true, realWatched: true });
  });

  it('④ 在看（89.99%）→ 两维都只到已入库', () => {
    const index = makeIndex([makeItem({ UserData: { Played: false, PlayedPercentage: 89.99, PlaybackPositionTicks: 899 } })]);
    const { recordsChip, siteSide } = parityOf(index, 'abc123', [{ type: 'emby', url: SETTINGS_URL, enabled: true }]);

    expect(siteSide).toEqual({ inLibrary: true, realWatched: false });
    expect(recordsChip).toEqual({ inLibrary: true, realWatched: false });
  });

  it('④ 明确 Played=true 但百分比为 0 → 两维都算真实已看', () => {
    const index = makeIndex([makeItem({ UserData: { Played: true, PlayedPercentage: 0, PlaybackPositionTicks: 0 } })]);
    const { recordsChip, siteSide } = parityOf(index, 'ABC-123', [{ type: 'emby', url: SETTINGS_URL, enabled: true }]);

    expect(siteSide).toEqual({ inLibrary: true, realWatched: true });
    expect(recordsChip).toEqual({ inLibrary: true, realWatched: true });
  });
});

/** 追加 B：同一副本在证据里只能有一个 copyId（大小写不同也不拆桶） */
describe('副本身份键收口（追加 B）', () => {
  it('条目地址大小写不同，copyId 仍同一个键', async () => {
    const { evidenceFromLibrary } = await import('./watchHistory');
    const upper = evidenceFromLibrary(makeIndex([makeItem()])).titles['ABC-123'];
    const lower = evidenceFromLibrary({
      entries: { 'ABC-123': [{ serverType: 'emby', serverName: 'Home', serverUrl: SETTINGS_URL, itemId: 'item-1', itemName: 'ABC-123', updatedAt: LAST_PLAYED, userData: { played: true, percent: 100, positionTicks: 1000, runtimeTicks: 1000, lastPlayedAt: LAST_PLAYED } }] },
      updatedAt: LAST_PLAYED,
    }).titles['ABC-123'];

    expect(Object.keys(upper.copies)).toEqual(['emby:http://emby.home:8096:item-1']);
    expect(Object.keys(upper.copies)).toEqual(Object.keys(lower.copies));
  });

  it('同副本的两个桶合并后 revokedAt 只有一处生效（撤销不再静默失效）', async () => {
    const { collectWatchedKeys, mergeWatchEvidenceStates } = await import('./watchHistory');
    const copyId = 'emby:http://emby.home:8096:item-1';
    const watchedFact = { source: 'emby' as const, sourceItemId: 'item-1', copyId, watched: true, percent: 100, lastPlayedAt: LAST_PLAYED };
    const revokedFact = { ...watchedFact, watched: false, percent: 0, revokedAt: LAST_PLAYED + 1000 };
    const revoked = { version: 2 as const, titles: { 'ABC-123': { copies: { [copyId]: revokedFact } } } };
    const stalePlay = { version: 2 as const, titles: { 'ABC-123': { copies: { [copyId]: watchedFact } } } };

    expect(collectWatchedKeys(mergeWatchEvidenceStates(revoked, stalePlay)).size).toBe(0);
    expect(collectWatchedKeys(mergeWatchEvidenceStates(stalePlay, revoked)).size).toBe(0);
    expect(collectWatchedKeys(mergeWatchEvidenceStates(revoked, {
      version: 2 as const,
      titles: { 'ABC-123': { copies: { [copyId]: { ...watchedFact, lastPlayedAt: LAST_PLAYED + 2000 } } } },
    })).has('ABC-123')).toBe(true);
  });
});
