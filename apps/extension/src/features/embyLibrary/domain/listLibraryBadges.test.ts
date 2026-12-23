/**
 * @file listLibraryBadges.test.ts
 * @description 源站列表卡片 Emby/Jellyfin 入库三态判定单测
 * @module features/embyLibrary/domain
 */
import { describe, expect, it } from 'vitest';
import { resolveListLibraryBadges } from './listLibraryBadges';
import type { EmbyLibraryIndex, EmbyLibraryIndexEntry } from '../types';

const servers = [
  { id: 'emby-1', type: 'emby', name: 'Emby 家用', url: 'http://emby.local:8096', enabled: true, apiKey: 'k' },
  { id: 'jf-1', type: 'jellyfin', name: 'Jellyfin 家用', url: 'http://jf.local:8096', enabled: true, apiKey: 'k' },
];

function makeEntry(
  serverType: 'emby' | 'jellyfin',
  serverUrl: string,
  code: string,
): EmbyLibraryIndexEntry {
  return {
    serverType,
    serverName: serverType === 'emby' ? 'Emby 家用' : 'Jellyfin 家用',
    serverUrl,
    itemId: `${serverType}-${code}`,
    itemName: `${code}.mkv`,
    updatedAt: 1,
  };
}

function makeIndex(entries: Record<string, EmbyLibraryIndexEntry[]>): EmbyLibraryIndex {
  return { entries, updatedAt: Date.now() };
}

describe('resolveListLibraryBadges', () => {
  it('未配置服务器类型 → 未添加；配置了但索引无命中 → 未入库；命中 → 已入库', () => {
    const index = makeIndex({
      'ABC-001': [makeEntry('emby', 'http://emby.local:8096', 'ABC-001')],
    });
    const embyOnly = servers.filter((server) => server.type === 'emby');

    const hit = resolveListLibraryBadges(index, 'ABC-001', embyOnly);
    expect(hit.map((view) => [view.serverType, view.state])).toEqual([
      ['emby', 'in_library'],
      ['jellyfin', 'not_added'],
    ]);
    expect(hit[0].matches.map((entry) => entry.itemId)).toEqual(['emby-ABC-001']);

    const miss = resolveListLibraryBadges(index, 'ABC-002', embyOnly);
    expect(miss.map((view) => [view.serverType, view.state])).toEqual([
      ['emby', 'not_in_library'],
      ['jellyfin', 'not_added'],
    ]);
    expect(miss[0].matches).toEqual([]);
  });

  it('两类服务器都配置时分别判定：Emby 未入库 + Jellyfin 已入库', () => {
    const index = makeIndex({
      'AAA-111': [makeEntry('jellyfin', 'http://jf.local:8096', 'AAA-111')],
      'TEST-001': [makeEntry('emby', 'http://emby.local:8096', 'TEST-001')],
    });

    const AAA = resolveListLibraryBadges(index, 'AAA-111', servers);
    expect(AAA.map((view) => [view.serverType, view.state])).toEqual([
      ['emby', 'not_in_library'],
      ['jellyfin', 'in_library'],
    ]);

    const TEST = resolveListLibraryBadges(index, 'TEST-001', servers);
    expect(TEST.map((view) => [view.serverType, view.state])).toEqual([
      ['emby', 'in_library'],
      ['jellyfin', 'not_in_library'],
    ]);
  });

  it('停用或未填地址的服务器不算已添加，也不能把索引条目算作已入库', () => {
    const index = makeIndex({
      'ABC-003': [makeEntry('emby', 'http://emby.local:8096', 'ABC-003')],
    });
    const disabled = [{
      id: 'emby-off',
      type: 'emby',
      name: 'Emby 停用',
      url: 'http://emby.local:8096',
      enabled: false,
      apiKey: 'k',
    }];

    const views = resolveListLibraryBadges(index, 'ABC-003', disabled);
    expect(views.map((view) => [view.serverType, view.state])).toEqual([
      ['emby', 'not_added'],
      ['jellyfin', 'not_added'],
    ]);
  });

  it('索引为空或无服务器配置时零命中零报错', () => {
    expect(resolveListLibraryBadges(null, 'ABC-004', servers).map((view) => view.state))
      .toEqual(['not_in_library', 'not_in_library']);
    expect(resolveListLibraryBadges(makeIndex({}), 'ABC-004', null).map((view) => view.state))
      .toEqual(['not_added', 'not_added']);
  });
});
