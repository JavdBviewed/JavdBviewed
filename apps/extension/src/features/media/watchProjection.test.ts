/**
 * @file watchProjection.test.ts
 * @description 观看投影与 catalog 存在性集合（缺陷①②③④ 的纯函数层钉住，全假数据）
 * @module features/media
 */
import { describe, expect, it } from 'vitest';
import {
  buildCatalogPresenceKeys,
  hasCatalogPresence,
  matchesCatalogPresence,
  matchesWatchedCode,
  projectWatchedKeys,
} from './watchProjection';
import type { EmbyLibraryIndex, EmbyLibraryIndexEntry } from '../embyLibrary/types';

/** Unix 毫秒 */
const SEEN_AT = 1764720000000;
const CATALOG_ID = `media:${'d'.repeat(64)}`;

function entry(overrides: Partial<EmbyLibraryIndexEntry> = {}): EmbyLibraryIndexEntry {
  return {
    serverType: 'emby',
    serverName: 'Home',
    serverUrl: 'http://Emby.Home:8096/',
    itemId: 'item-1',
    itemName: 'ABC-123',
    updatedAt: SEEN_AT,
    userData: { played: true, percent: 100, positionTicks: 100, runtimeTicks: 100, lastPlayedAt: SEEN_AT },
    ...overrides,
  };
}

const SERVERS = [{ type: 'emby', url: 'http://emby.home:8096', enabled: true }];

describe('projectWatchedKeys 的键形状', () => {
  it('每个已看完番号同时给出归一键与原样键（两种查法都命中）', () => {
    const index: EmbyLibraryIndex = { entries: { 'ABC-123': [entry()] }, updatedAt: SEEN_AT };
    const watched = projectWatchedKeys(index, SERVERS, undefined);

    expect(matchesWatchedCode(watched, 'ABC-123')).toBe(true);
    expect(matchesWatchedCode(watched, 'abc123')).toBe(true);
    expect(matchesWatchedCode(watched, 'ABC_123')).toBe(true);
    // 站点侧沿用原写法也仍然成立
    expect(watched.has('ABC-123'.toUpperCase())).toBe(true);
  });

  it('历史证据键是紧凑形态（ABC123）→ 归一查询命中，不同番号不误命中', () => {
    const legacyEvidence = {
      version: 2 as const,
      titles: {
        ABC123: {
          copies: {
            'emby:http://emby.home:8096:item-1': { source: 'emby' as const, sourceItemId: 'item-1', copyId: 'emby:http://emby.home:8096:item-1', watched: true, percent: 100, lastPlayedAt: SEEN_AT },
          },
        },
      },
    };
    const watched = projectWatchedKeys({ entries: {}, updatedAt: SEEN_AT }, SERVERS, legacyEvidence);

    expect(matchesWatchedCode(watched, 'ABC-123')).toBe(true);
    expect(matchesWatchedCode(watched, 'AB-C123')).toBe(false);
  });

  it('服务器地址大小写不同不再让投影变空（缺陷②）', () => {
    const index: EmbyLibraryIndex = { entries: { 'ABC-123': [entry()] }, updatedAt: SEEN_AT };
    expect([...projectWatchedKeys(index, SERVERS, undefined)]).toContain('ABC-123');
    expect([...projectWatchedKeys(index, [{ type: 'emby', url: 'HTTP://EMBY.HOME:8096//' }], undefined)]).toContain('ABC-123');
    expect(projectWatchedKeys(index, [{ type: 'emby', url: 'http://other.host:8096' }], undefined).size).toBe(0);
  });

  it('未配置服务器 / 空索引 → 空集合（零误隐前提不变）', () => {
    const index: EmbyLibraryIndex = { entries: { 'ABC-123': [entry()] }, updatedAt: SEEN_AT };
    expect(projectWatchedKeys(index, [], undefined).size).toBe(0);
    expect(projectWatchedKeys(null, SERVERS, undefined).size).toBe(0);
  });
});

describe('catalog 存在性集合（缺陷③）', () => {
  it('番号维与精确身份维都建出来', () => {
    const index: EmbyLibraryIndex = { entries: {}, catalog: { [CATALOG_ID]: { ...entry(), code: 'ABC-123' } }, updatedAt: SEEN_AT };
    const keys = buildCatalogPresenceKeys(index, SERVERS);

    expect(matchesCatalogPresence(keys, 'ABC-123')).toBe(true);
    expect(matchesCatalogPresence(keys, 'abc123')).toBe(true);
    expect(matchesCatalogPresence(keys, CATALOG_ID)).toBe(true);
    expect(matchesCatalogPresence(keys, 'ZZZ-999')).toBe(false);
  });

  it('单条查询版 hasCatalogPresence：番号与身份两种入参都能命中（此前番号入参恒 false）', () => {
    const index: EmbyLibraryIndex = { entries: {}, catalog: { [CATALOG_ID]: { ...entry(), code: 'ABC-123' } }, updatedAt: SEEN_AT };
    expect(hasCatalogPresence(index, 'ABC-123', SERVERS)).toBe(true);
    expect(hasCatalogPresence(index, 'ABC123', SERVERS)).toBe(true);
    expect(hasCatalogPresence(index, CATALOG_ID, SERVERS)).toBe(true);
    expect(hasCatalogPresence(index, 'ZZZ-999', SERVERS)).toBe(false);
  });

  it('catalog 条目属于未启用服务器时不参与存在性', () => {
    const index: EmbyLibraryIndex = {
      entries: {},
      catalog: { [CATALOG_ID]: { ...entry({ serverUrl: 'http://other.host:8096' }), code: 'ABC-123' } },
      updatedAt: SEEN_AT,
    };
    expect(hasCatalogPresence(index, 'ABC-123', SERVERS)).toBe(false);
    expect(buildCatalogPresenceKeys(index, SERVERS).size).toBe(0);
  });

  it('没有 catalog 的老索引 → 空集合（行为与改动前一致）', () => {
    expect(buildCatalogPresenceKeys({ entries: { 'ABC-123': [entry()] }, updatedAt: SEEN_AT }, SERVERS).size).toBe(0);
    expect(hasCatalogPresence({ entries: {}, updatedAt: SEEN_AT }, 'ABC-123', SERVERS)).toBe(false);
  });
});
