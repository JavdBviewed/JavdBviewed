import { describe, expect, it } from 'vitest';
import { summarizeHomeVault } from './homeVaultStats';

const rec = (videoCode: string, extra: Record<string, unknown> = {}) => ({
  id: `id-${videoCode}`,
  title: videoCode,
  status: 'viewed',
  videoCode,
  createdAt: 1,
  updatedAt: 1,
  ...extra,
});

const servers = [{ type: 'emby', url: 'http://emby.local', enabled: true }];

const embyIndex = {
  updatedAt: 1,
  entries: {},
  catalog: {
    'media:1': {
      serverType: 'emby',
      serverName: 'Emby',
      serverUrl: 'http://emby.local',
      itemId: '1',
      itemName: 'ABC-123',
      code: 'ABC-123',
      updatedAt: 1,
    },
  },
} as never;

const drive115State = {
  version: 1,
  updatedAt: 1,
  entries: [{ code: 'XYZ-001' }],
  stats: { roots: 1, foldersSeen: 1, indexed: 1, skipped: 0, unrecognized: 0, apiCalls: 1, truncatedFolders: 0 },
} as never;

const localState = {
  version: 1,
  updatedAt: 1,
  entries: [{ serverType: 'local', serverName: 'local', code: 'LMN-002' }],
} as never;

describe('summarizeHomeVault', () => {
  it('按三份索引算已入库 / 未入库 / 入库率，并分来源计数', () => {
    const stats = summarizeHomeVault(
      [rec('ABC-123'), rec('XYZ-001'), rec('LMN-002'), rec('NOPE-001')],
      embyIndex,
      drive115State,
      localState,
      servers,
    );
    expect(stats.total).toBe(4);
    expect(stats.inLibrary).toBe(3);
    expect(stats.notInLibrary).toBe(1);
    expect(stats.rate).toBe(75);
    expect(stats.sources).toEqual([
      { label: 'Emby/Jellyfin', count: 1 },
      { label: '115 网盘', count: 1 },
      { label: '本机文件', count: 1 },
    ]);
  });

  it('传入全库总数时作为分母（可能大于本机记录数）', () => {
    const stats = summarizeHomeVault([rec('ABC-123'), rec('XYZ-001')], null, drive115State, null, null, 8);
    expect(stats.total).toBe(8);
    expect(stats.inLibrary).toBe(1);
    expect(stats.notInLibrary).toBe(7);
    expect(stats.rate).toBe(13);
  });

  it('没有媒体服务器时 Emby 来源不算命中；空记录返回 0 且不除零', () => {
    const noServer = summarizeHomeVault([rec('ABC-123')], embyIndex, null, null, []);
    expect(noServer.inLibrary).toBe(0);
    expect(noServer.sources[0].count).toBe(0);

    const empty = summarizeHomeVault([], null, null, null, null);
    expect(empty.total).toBe(0);
    expect(empty.rate).toBe(0);
    expect(empty.notInLibrary).toBe(0);
  });

  it('人工钉住「不算入库」时不计入已入库', () => {
    const stats = summarizeHomeVault(
      [rec('ABC-123', { mediaStateOverrides: { inLibrary: false } })],
      embyIndex,
      null,
      null,
      servers,
    );
    expect(stats.inLibrary).toBe(0);
    expect(stats.sources[0].count).toBe(1);
  });
});
