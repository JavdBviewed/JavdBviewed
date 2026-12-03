/**
 * @file mediaStateModel.test.ts
 * @description 番号库媒体状态牌子的 join 键一致性（缺陷①②③④ 的行为钉住，纯函数层，全假数据）
 * @module features/media
 */
import { describe, expect, it } from 'vitest';
import { buildMediaStateHitMap, computeEmbyHidingHit } from './mediaStateModel';
import { evidenceFromLibrary } from './watchHistory';
import type { EmbyLibraryIndex, EmbyLibraryIndexEntry } from '../embyLibrary/types';
import type { VideoRecord } from '../../types';

const SERVERS = [{ type: 'emby', url: 'http://e1.local', enabled: true }];
/** Unix 毫秒：一次「已看完」的观察时间 */
const PLAYED_AT = 1764720000000;

function playedUserData() {
  return { played: true, percent: 100, positionTicks: 100, runtimeTicks: 100, lastPlayedAt: PLAYED_AT };
}

function makeEntry(overrides: Partial<EmbyLibraryIndexEntry> = {}): EmbyLibraryIndexEntry {
  return {
    serverType: 'emby',
    serverName: 'S1',
    serverUrl: 'http://e1.local',
    itemId: 'item-1',
    itemName: 'ABC-123',
    updatedAt: PLAYED_AT,
    userData: playedUserData(),
    ...overrides,
  };
}

function makeRecord(id: string, videoCode?: string): VideoRecord {
  return { id, videoCode, title: '测试标题', status: 'viewed', createdAt: 1, updatedAt: 1 } as VideoRecord;
}

/** 只查「已入库」维度的索引（条目未报进度） */
function presenceOnlyIndex(entries: Record<string, EmbyLibraryIndexEntry[]>): EmbyLibraryIndex {
  const stripped = Object.fromEntries(Object.entries(entries).map(([key, list]) => [key, list.map((entry) => ({ ...entry, userData: undefined }))]));
  return { entries: stripped, updatedAt: PLAYED_AT };
}

describe('两个维度共用同一套番号候选键（缺陷①）', () => {
  const index: EmbyLibraryIndex = { entries: { 'ABC-123': [makeEntry()] }, updatedAt: PLAYED_AT };

  for (const code of ['ABC123', 'abc-123', 'ABC_123', 'ABC-123', ' abc-123 ']) {
    it(`记录写「${code}」时两个维度结论一致，且与站点侧同一判定同形`, () => {
      const chip = buildMediaStateHitMap({
        records: [makeRecord(code, code)],
        embyIndex: index,
        drive115State: null,
        servers: SERVERS,
      }).get(code.trim());
      const siteSide = computeEmbyHidingHit(index, code, SERVERS);

      expect(chip).toBeDefined();
      expect(chip).toEqual(siteSide);
      expect(chip).toEqual({ inLibrary: true, realWatched: true });
    });
  }

  it('历史证据键是未归一形态（ABC123）、记录写归一形态 → 两个维度仍都命中', () => {
    const legacyIndex: EmbyLibraryIndex = { entries: { 'ABC123': [makeEntry()] }, updatedAt: PLAYED_AT };
    const chip = buildMediaStateHitMap({
      records: [makeRecord('ABC-123', 'ABC-123')],
      embyIndex: legacyIndex,
      drive115State: null,
      servers: SERVERS,
    }).get('ABC-123');

    expect(chip).toEqual({ inLibrary: true, realWatched: true });
  });

  it('持久证据键是未归一形态、索引里没有该番号 → 真实已看按归一键仍可回写', () => {
    const legacyEvidence = { version: 2 as const, titles: { 'ABC123': { copies: { 'emby:http://e1.local:item-9': { source: 'emby' as const, sourceItemId: 'item-9', copyId: 'emby:http://e1.local:item-9', watched: true, percent: 100, lastPlayedAt: PLAYED_AT } } } } };
    const chip = buildMediaStateHitMap({
      records: [makeRecord('ABC-123', 'ABC-123')],
      embyIndex: { entries: {}, updatedAt: PLAYED_AT },
      drive115State: null,
      servers: SERVERS,
      watchEvidence: legacyEvidence,
    }).get('ABC-123');

    expect(chip).toEqual({ inLibrary: false, realWatched: true });
  });

  it('归一化不会把不同番号并成一条：ABC-123 的证据不会让 AB-123 或 ABC-124 出牌', () => {
    const chipMap = buildMediaStateHitMap({
      records: [makeRecord('AB-123', 'AB-123'), makeRecord('ABC-124', 'ABC-124'), makeRecord('ABC12', 'ABC12')],
      embyIndex: index,
      drive115State: null,
      servers: SERVERS,
    });

    expect(chipMap.size).toBe(0);
  });

  it('有进度但未达阈值 → 只出已入库，不出真实已看（不放宽到永真）', () => {
    const partial: EmbyLibraryIndex = {
      entries: { 'ABC-123': [makeEntry({ userData: { played: false, percent: 89, positionTicks: 89, runtimeTicks: 100, lastPlayedAt: PLAYED_AT } })] },
      updatedAt: PLAYED_AT,
    };
    const chip = buildMediaStateHitMap({
      records: [makeRecord('ABC123', 'ABC123')],
      embyIndex: partial,
      drive115State: null,
      servers: SERVERS,
    }).get('ABC123');

    expect(chip).toEqual({ inLibrary: true, realWatched: false });
  });
});

describe('服务器地址规范化大小写不敏感（缺陷②）', () => {
  const cases: Array<[string, string, unknown]> = [
    ['条目 URL 全大写', 'HTTP://E1.LOCAL', SERVERS],
    ['条目带尾斜杠', 'http://e1.local/', SERVERS],
    ['host 混合大小写 + 配置不同写法', 'https://Media.Example', [{ type: 'emby', url: 'https://media.example/', enabled: true }]],
    ['配置混合大小写、条目小写', 'https://media.example', [{ type: 'emby', url: 'HTTPS://Media.Example/', enabled: true }]],
  ];

  for (const [label, entryUrl, servers] of cases) {
    it(`${label} → 两个维度都命中`, () => {
      const index: EmbyLibraryIndex = { entries: { 'ABC-123': [makeEntry({ serverUrl: entryUrl })] }, updatedAt: PLAYED_AT };
      const chip = buildMediaStateHitMap({
        records: [makeRecord('ABC-123', 'ABC-123')],
        embyIndex: index,
        drive115State: null,
        servers,
      }).get('ABC-123');

      expect(chip).toEqual({ inLibrary: true, realWatched: true });
      expect(computeEmbyHidingHit(index, 'ABC-123', servers)).toEqual({ inLibrary: true, realWatched: true });
    });
  }

  it('不同主机不被当成同一台服务器（大小写不敏感不等于忽略 host）', () => {
    const index: EmbyLibraryIndex = { entries: { 'ABC-123': [makeEntry({ serverUrl: 'http://e2.local' })] }, updatedAt: PLAYED_AT };
    const chip = buildMediaStateHitMap({
      records: [makeRecord('ABC-123', 'ABC-123')],
      embyIndex: index,
      drive115State: null,
      servers: SERVERS,
    });

    expect(chip.size).toBe(0);
  });
});

describe('catalog 的已入库判定（缺陷③）', () => {
  const catalogId = `media:${'a'.repeat(64)}`;

  it('catalog 条目带后补番号 → 番号记录按番号维命中两个维度（此前恒 false 的那条路径）', () => {
    const index: EmbyLibraryIndex = {
      entries: {},
      catalog: { [catalogId]: { ...makeEntry(), code: 'ABC-123' } },
      updatedAt: PLAYED_AT,
    };
    const chip = buildMediaStateHitMap({
      records: [makeRecord(catalogId, 'ABC123')],
      embyIndex: index,
      drive115State: null,
      servers: SERVERS,
    }).get(catalogId);

    expect(chip).toEqual({ inLibrary: true, realWatched: true });
  });

  it('catalog 条目认不出番号 → 仍按精确来源身份命中（原有设计不回退）', () => {
    const index: EmbyLibraryIndex = { entries: {}, catalog: { [catalogId]: makeEntry() }, updatedAt: PLAYED_AT };
    const chip = buildMediaStateHitMap({
      records: [makeRecord(catalogId, undefined)],
      embyIndex: index,
      drive115State: null,
      servers: SERVERS,
    }).get(catalogId);

    expect(chip).toEqual({ inLibrary: true, realWatched: true });
  });

  it('catalog 条目属于未配置服务器 → 不产生已入库', () => {
    const index: EmbyLibraryIndex = {
      entries: {},
      catalog: { [catalogId]: { ...makeEntry({ serverUrl: 'http://other.local' }), code: 'ABC-123' } },
      updatedAt: PLAYED_AT,
    };
    const chip = buildMediaStateHitMap({
      records: [makeRecord(catalogId, 'ABC-123')],
      embyIndex: index,
      drive115State: null,
      servers: SERVERS,
    });

    expect(chip.size).toBe(0);
  });
});

describe('证据键入库形状（缺陷④）', () => {
  const catalogId = `media:${'b'.repeat(64)}`;

  it('本次扫描只写番号键，不再写 media:<hash> 这类非番号键', () => {
    const state = evidenceFromLibrary({
      entries: {},
      catalog: { [catalogId]: { ...makeEntry(), code: 'ABC-123' } },
      updatedAt: PLAYED_AT,
    } as EmbyLibraryIndex);

    expect(Object.keys(state.titles)).toEqual(['ABC-123']);
  });

  it('认不出番号的 catalog 条目不进持久证据（历史脏数据不新增，也不在本次删除）', () => {
    const state = evidenceFromLibrary({ entries: {}, catalog: { [catalogId]: makeEntry() }, updatedAt: PLAYED_AT } as EmbyLibraryIndex);
    expect(Object.keys(state.titles)).toEqual([]);
  });

  it('历史上已存在的 media:<hash> 证据键仍然能用（只堵新入，不让老数据失效）', () => {
    const legacyEvidence = evidenceFromLibrary(
      { entries: {}, catalog: { [catalogId]: makeEntry() }, updatedAt: PLAYED_AT } as EmbyLibraryIndex,
      { useCatalogIdentityKeys: true },
    );
    const chip = buildMediaStateHitMap({
      records: [makeRecord(catalogId, undefined)],
      embyIndex: { entries: {}, updatedAt: PLAYED_AT },
      drive115State: null,
      servers: SERVERS,
      watchEvidence: legacyEvidence,
    }).get(catalogId);

    expect(chip).toEqual({ inLibrary: false, realWatched: true });
  });

  it('身份键被来源撤销时，补认番号不把该条改成真实已看（撤销围栏优先于桥接）', () => {
    const revokedCopyId = 'emby:http://e1.local:item-1';
    const revokedEvidence = {
      version: 2 as const,
      titles: {
        [catalogId.toUpperCase()]: {
          copies: {
            [revokedCopyId]: {
              source: 'emby' as const,
              sourceItemId: 'item-1',
              copyId: revokedCopyId,
              watched: false,
              percent: 0,
              lastPlayedAt: PLAYED_AT,
              revokedAt: PLAYED_AT + 1000,
            },
          },
        },
      },
    };
    const index: EmbyLibraryIndex = {
      entries: {},
      catalog: { [catalogId]: { ...makeEntry(), code: 'ABC-123' } },
      updatedAt: PLAYED_AT,
    };
    const chip = buildMediaStateHitMap({
      records: [makeRecord(catalogId, 'ABC-123')],
      embyIndex: index,
      drive115State: null,
      servers: SERVERS,
      watchEvidence: revokedEvidence,
    }).get(catalogId);

    expect(chip).toEqual({ inLibrary: true, realWatched: false });
  });

  it('撤销后又重新看完 → 桥接恢复真实已看', () => {
    const revokedCopyId = 'emby:http://e1.local:item-1';
    const revokedEvidence = {
      version: 2 as const,
      titles: {
        [catalogId.toUpperCase()]: {
          copies: {
            [revokedCopyId]: {
              source: 'emby' as const,
              sourceItemId: 'item-1',
              copyId: revokedCopyId,
              watched: false,
              percent: 0,
              lastPlayedAt: PLAYED_AT,
              revokedAt: PLAYED_AT + 1000,
            },
          },
        },
      },
    };
    const index: EmbyLibraryIndex = {
      entries: {},
      catalog: {
        [catalogId]: {
          ...makeEntry({ userData: { played: true, percent: 100, positionTicks: 100, runtimeTicks: 100, lastPlayedAt: PLAYED_AT + 5000 } }),
          code: 'ABC-123',
        },
      },
      updatedAt: PLAYED_AT + 6000,
    };
    const chip = buildMediaStateHitMap({
      records: [makeRecord(catalogId, 'ABC-123')],
      embyIndex: index,
      drive115State: null,
      servers: SERVERS,
      watchEvidence: revokedEvidence,
    }).get(catalogId);

    expect(chip).toEqual({ inLibrary: true, realWatched: true });
  });
});

describe('零命中仍零成本（不放宽既有前提）', () => {
  it('无配置服务器 / 无索引 → 不入 map', () => {
    const records = [makeRecord('ABC-123', 'ABC-123')];
    expect(buildMediaStateHitMap({ records, embyIndex: { entries: { 'ABC-123': [makeEntry()] }, updatedAt: 1 }, drive115State: null, servers: [] }).size).toBe(0);
    expect(buildMediaStateHitMap({ records, embyIndex: null, drive115State: null, servers: SERVERS }).size).toBe(0);
  });

  it('索引里只有已入库没有观看事实 → 只出已入库', () => {
    const index = presenceOnlyIndex({ 'ABC-123': [makeEntry()] });
    const chip = buildMediaStateHitMap({
      records: [makeRecord('abc123', 'abc123')],
      embyIndex: index,
      drive115State: null,
      servers: SERVERS,
    }).get('abc123');

    expect(chip).toEqual({ inLibrary: true, realWatched: false });
  });

  it('人工钉住仍优先于派生判定', () => {
    const index: EmbyLibraryIndex = { entries: { 'ABC-123': [makeEntry()] }, updatedAt: PLAYED_AT };
    const pinned = { inLibrary: false, realWatched: false };
    const chip = buildMediaStateHitMap({
      records: [{ ...makeRecord('ABC-123', 'ABC-123'), mediaStateOverrides: pinned }],
      embyIndex: index,
      drive115State: null,
      servers: SERVERS,
    });

    expect(chip.size).toBe(0);
  });
});
