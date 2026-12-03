import { describe, expect, it } from 'vitest';
import {
  buildLibraryIndex,
  buildLibraryIndexWithDiagnostics,
  buildEntryCopyId,
  buildMediaItemCoverImageUrl,
  buildMediaItemImageUrl,
  buildMediaItemImageUrlMap,
  buildMediaItemUrl,
  buildMediaPlaybackUrl,
  findLibraryMatches,
  generateVideoCodeSearchTerms,
  looksLikeVideoCode,
  normalizeServerKey,
  normalizeServerUrl,
  normalizeVideoCode,
  serverKeyOf,
  videoCodeLookupKeys,
} from './libraryIndex';
import type { EmbyLibraryIndex, EmbyLibraryIndexEntry, EmbyMediaServer } from '../types';

const SETTINGS_URL = 'http://emby.home:8096';

function mkEntry(overrides: Partial<EmbyLibraryIndexEntry> = {}): EmbyLibraryIndexEntry {
  return {
    serverType: 'emby',
    serverName: 'Home',
    serverUrl: SETTINGS_URL,
    itemId: 'item-1',
    itemName: 'ABC-123',
    updatedAt: 1,
    ...overrides,
  };
}

const embyServer: EmbyMediaServer = {
  id: 'emby-main',
  type: 'emby',
  name: 'Main Emby',
  url: 'http://192.168.1.10:8096/',
  apiKey: 'secret',
  enabled: true,
};

const jellyfinServer: EmbyMediaServer = {
  id: 'jf-main',
  type: 'jellyfin',
  name: 'Main Jellyfin',
  url: 'http://192.168.1.11:8096',
  apiKey: 'secret',
  enabled: true,
};

describe('emby library index', () => {
  it('normalizes server keys case-insensitively for url matching', () => {
    expect(normalizeServerKey('http://192.168.1.66:8096/')).toBe('http://192.168.1.66:8096');
    expect(normalizeServerKey('HTTP://192.168.1.66:8096//')).toBe('http://192.168.1.66:8096');
    expect(normalizeServerKey('https://emby.example.com:8920/path/')).toBe(
      'https://emby.example.com:8920/path',
    );
    // 大小写不同但指向同一 host 的 URL 应归一化为同一 key
    expect(normalizeServerKey('Http://Emby.Example.com:8920/')).toBe(
      normalizeServerKey('http://emby.example.com:8920'),
    );
    expect(normalizeServerUrl('http://192.168.1.66:8096/')).toBe('http://192.168.1.66:8096');
  });

  it('generates conservative search terms for common code variants', () => {
    expect(generateVideoCodeSearchTerms('ABC-123')).toEqual([
      'ABC-123',
      'ABC123',
      'ABC_123',
      'abc-123',
      'abc123',
      'abc_123',
    ]);
    expect(generateVideoCodeSearchTerms('abc_123')).toEqual([
      'ABC-123',
      'ABC123',
      'ABC_123',
      'abc-123',
      'abc123',
      'abc_123',
    ]);
    expect(generateVideoCodeSearchTerms('FC2-PPV-123456')).toEqual([
      'FC2-PPV-123456',
      'FC2PPV123456',
      'FC2_PPV_123456',
      'fc2-ppv-123456',
      'fc2ppv123456',
      'fc2_ppv_123456',
    ]);
  });

  it('normalizes video codes from media item names and paths', () => {
    expect(normalizeVideoCode('abc_001')).toBe('ABC-001');
    expect(normalizeVideoCode('FC2-PPV-123456')).toBe('FC2-PPV-123456');
    expect(normalizeVideoCode('FC2PPV4903984')).toBe('FC2-PPV-4903984');
    expect(normalizeVideoCode('/media/1pondo-123456_01.mp4')).toBe('1PONDO-123456_01');

    const index = buildLibraryIndex(embyServer, [
      { Id: '1', Name: 'ABC-001 Sample Title', Path: '/media/other.mkv' },
      { Id: '2', Name: 'No code title', Path: '/media/fc2-ppv-123456.mp4' },
      { Id: '3', Name: 'ignored title', Path: '/media/1pondo-123456_01.mp4' },
    ]);

    expect(Object.keys(index.entries)).toEqual(['ABC-001', 'FC2-PPV-123456', '1PONDO-123456_01']);
    expect(index.entries['ABC-001'][0]).toMatchObject({
      serverType: 'emby',
      serverName: 'Main Emby',
      itemId: '1',
      itemName: 'ABC-001 Sample Title',
    });
  });

  it('extracts a code from the filename before a misleading parent directory and MediaSources fallback', () => {
    const index = buildLibraryIndex(embyServer, [
      { Id: 'path-1', Name: '中文片名', Path: '/library/BOX-999/ABC-123-C.mp4' },
      { Id: 'source-1', Name: '中文片名', MediaSources: [{ Path: 'D:\\movies\\DEF-456.mkv' }] },
    ]);

    expect(index.entries['ABC-123']).toHaveLength(1);
    expect(index.entries['ABC-123'][0].itemId).toBe('path-1');
    expect(index.entries['BOX-999']).toBeUndefined();
    expect(index.entries['DEF-456']).toHaveLength(1);
  });

  it('does not treat a title-only media item as indexed when no code is present', () => {
    const result = buildLibraryIndexWithDiagnostics(embyServer, [
      { Id: 'plain', Name: 'No code title', Path: '/library/No code title.mkv' },
      { Id: 'known', Name: 'ABC-123 Sample', Path: '/library/ABC-123.mp4' },
    ]);

    expect(result.diagnostics).toMatchObject({
      indexedItemCount: 1,
      uniqueCodeCount: 1,
      unrecognizedItemCount: 1,
      ambiguousItemCount: 0,
    });
  });

  it('does not choose between conflicting filename candidates', () => {
    const result = buildLibraryIndexWithDiagnostics(embyServer, [
      {
        Id: 'conflict',
        Name: 'ABC-123 title',
        Path: '/library/ABC-123.mp4',
        MediaSources: [{ Path: '/library/DEF-456.mp4' }],
      },
    ]);

    expect(result.index.entries).toEqual({});
    expect(result.diagnostics).toMatchObject({ indexedItemCount: 0, unrecognizedItemCount: 0, ambiguousItemCount: 1 });
  });

  it.each([
    ['ABC-123 Title', undefined, 'ABC-123'],
    ['MOV-1 Title', undefined, 'MOV-1'],
    ['中文片名', '/films/ABC-123-UC-CD1.mkv', 'ABC-123'],
    ['中文片名', '/films/ABC-123A.mp4', 'ABC-123A'],
    ['中文片名', '/films/123456_01.mp4', '123456_01'],
    ['中文片名', '/films/1pondo-123456_01.mp4', '1PONDO-123456_01'],
    ['中文片名', 'https://media.example/ABC-123-C.mp4?name=WRONG-999', 'ABC-123'],
    ['中文片名', '/films/ABC-123/part1.mp4', 'ABC-123'],
    ['中文片名', '/ABC-123/generic/part1.mp4', null],
    ['Movie 20261109', '/films/20261109.mp4', null],
    ['ABC-123 DEF-456', '/films/random.mp4', null],
    ['中文片名', '/films/ABC-123-OTHER.mp4', null],
  ])('keeps boundaries for %s / %s', (Name, Path, expected) => {
    const result = buildLibraryIndex(embyServer, [{ Id: 'sample', Name, Path }]);
    expect(Object.keys(result.entries)).toEqual(expected ? [expected] : []);
  });

  it('counts recognized media independently of unique codes', () => {
    const result = buildLibraryIndexWithDiagnostics(embyServer, [
      { Id: 'a', Name: 'ABC-123' }, { Id: 'b', Name: 'ABC-123' },
      { Id: 'unknown', Name: '中文片名' }, { Id: 'conflict', Name: 'DEF-456 GHI-789' },
    ]);
    expect(result.diagnostics).toEqual({ indexedItemCount: 2, uniqueCodeCount: 1, unrecognizedItemCount: 1, ambiguousItemCount: 1 });
  });

  it('stores UserData watch summary when present on media items', () => {
    const index = buildLibraryIndex(embyServer, [
      {
        Id: '10',
        Name: 'DEF-100',
        Path: '/media/DEF-100.mkv',
        RunTimeTicks: 1000,
        UserData: {
          Played: false,
          PlaybackPositionTicks: 400,
          PlayedPercentage: 40,
          LastPlayedDate: '2024-06-01T12:00:00Z',
        },
      },
    ]);
    expect(index.entries['DEF-100'][0].userData).toMatchObject({
      played: false,
      positionTicks: 400,
      runtimeTicks: 1000,
      percent: 40,
    });
    expect(index.entries['DEF-100'][0].userData!.lastPlayedAt).toBeGreaterThan(0);
  });

  it('keeps Emby and Jellyfin matches separated for the same code', () => {
    const embyIndex = buildLibraryIndex(embyServer, [
      { Id: 'emby-item', Name: 'ABC-002', Path: '/emby/ABC-002.mkv' },
    ]);
    const jellyfinIndex = buildLibraryIndex(jellyfinServer, [
      { Id: 'jf-item', Name: 'ABC_002', Path: '/jellyfin/ABC_002.mkv' },
    ]);

    const matches = findLibraryMatches({
      entries: {
        ...embyIndex.entries,
        'ABC-002': [
          ...embyIndex.entries['ABC-002'],
          ...jellyfinIndex.entries['ABC-002'],
        ],
      },
      updatedAt: 100,
    }, 'abc-002');

    expect(matches.map((match) => `${match.serverType}:${match.itemId}`)).toEqual([
      'emby:emby-item',
      'jellyfin:jf-item',
    ]);
  });

  it('builds media item links without leaking api keys', () => {
    const url = buildMediaItemUrl({
      serverType: 'emby',
      serverName: 'Main Emby',
      serverUrl: 'http://192.168.1.10:8096/',
      itemId: 'abc123',
      serverId: 'emby-server',
      itemName: 'ABC-003',
      updatedAt: 123,
    });

    expect(url).toBe('http://192.168.1.10:8096/web/index.html#!/item?id=abc123&serverId=emby-server');
    expect(url).not.toContain('secret');
  });

  it('builds playback-oriented web links for emby and jellyfin', () => {
    // 网页深链不可靠起播：playback 回退与详情相同；真正播放走 API 取流
    const embyPlay = buildMediaPlaybackUrl({
      serverType: 'emby',
      serverUrl: 'http://192.168.1.10:8096/',
      itemId: 'abc123',
      serverId: 'emby-server',
    });
    expect(embyPlay).toContain('#!/item?id=abc123');
    expect(embyPlay).not.toContain('#!/video?');

    expect(
      buildMediaPlaybackUrl({
        serverType: 'jellyfin',
        serverUrl: 'http://192.168.1.11:8096',
        itemId: 'jf1',
      }),
    ).toContain('#!/details?id=jf1');
  });

  it('builds cover image URLs with api_key for unauthenticated img loads', () => {
    const url = buildMediaItemCoverImageUrl(embyServer, {
      Id: 'item/with space',
      Name: 'ABC-003',
      PrimaryImageTag: 'primary-tag-1',
      ImageTags: { Primary: 'primary-tag-1' },
    });

    expect(url).toContain('http://192.168.1.10:8096/Items/item%2Fwith%20space/Images/Primary?');
    expect(url).toContain('tag=primary-tag-1');
    expect(url).toContain('api_key=secret');
    // Primary 默认更高分辨率（海报）
    expect(url).toContain('maxHeight=720');
    expect(url).toContain('maxWidth=480');
    // 无图也可出 URL（部分条目 ImageTags 缺失仍可能有默认图）
    expect(buildMediaItemCoverImageUrl(embyServer, { Id: 'item-no-image', Name: 'ABC-003' })).toContain(
      '/Items/item-no-image/Images/Primary?',
    );
  });

  it('builds multi-type image URLs and only includes types with tags (except Primary)', () => {
    const item = {
      Id: 'item-multi',
      Name: 'ABC-010',
      ImageTags: { Primary: 'p1', Thumb: 't1' },
      BackdropImageTags: ['b1'],
    };
    const thumb = buildMediaItemImageUrl(embyServer, item, 'Thumb');
    expect(thumb).toContain('/Images/Thumb?');
    expect(thumb).toContain('tag=t1');
    expect(thumb).toContain('maxHeight=480');
    expect(thumb).toContain('api_key=secret');

    const backdrop = buildMediaItemImageUrl(embyServer, item, 'Backdrop');
    expect(backdrop).toContain('/Images/Backdrop?');
    expect(backdrop).toContain('tag=b1');

    // Logo 无 tag → undefined
    expect(buildMediaItemImageUrl(embyServer, item, 'Logo')).toBeUndefined();

    const map = buildMediaItemImageUrlMap(embyServer, item);
    expect(map.Primary).toContain('/Images/Primary?');
    expect(map.Thumb).toContain('/Images/Thumb?');
    expect(map.Backdrop).toContain('/Images/Backdrop?');
    expect(map.Logo).toBeUndefined();
  });

  it('uses parent thumb item id when self has no Thumb tag', () => {
    const url = buildMediaItemImageUrl(
      embyServer,
      {
        Id: 'child-1',
        Name: 'ABC-011',
        ImageTags: { Primary: 'p1' },
        ParentThumbImageTag: 'parent-thumb',
        ParentThumbItemId: 'parent-99',
      },
      'Thumb',
    );
    expect(url).toContain('/Items/parent-99/Images/Thumb?');
    expect(url).toContain('tag=parent-thumb');
  });

  it('stores cover + imageUrls with api_key in library index entries', () => {
    const index = buildLibraryIndex(embyServer, [
      {
        Id: 'cover-item',
        Name: 'ABC-004 Cover Hit',
        Path: '/media/ABC-004.mkv',
        ImageTags: { Primary: 'cover-tag', Thumb: 'thumb-tag' },
        BackdropImageTags: ['bd-tag'],
      },
    ], 123);

    expect(index.entries['ABC-004'][0]).toMatchObject({
      itemId: 'cover-item',
    });
    expect(index.entries['ABC-004'][0].coverImageUrl).toContain(
      'http://192.168.1.10:8096/Items/cover-item/Images/Primary?',
    );
    expect(index.entries['ABC-004'][0].coverImageUrl).toContain('api_key=secret');
    expect(index.entries['ABC-004'][0].coverImageUrl).toContain('tag=cover-tag');
    expect(index.entries['ABC-004'][0].imageUrls?.Primary).toContain('/Images/Primary?');
    expect(index.entries['ABC-004'][0].imageUrls?.Thumb).toContain('/Images/Thumb?');
    expect(index.entries['ABC-004'][0].imageUrls?.Thumb).toContain('tag=thumb-tag');
    expect(index.entries['ABC-004'][0].imageUrls?.Backdrop).toContain('/Images/Backdrop?');
    expect(index.entries['ABC-004'][0].imageUrls?.Backdrop).toContain('tag=bd-tag');
  });

  it('builds Jellyfin media item links with the details route and server id', () => {
    const index = buildLibraryIndex(jellyfinServer, [
      { Id: 'jf item/301', ServerId: 'jf-server-1', Name: 'ABC-301 Sample' },
    ], 123);

    const entry = index.entries['ABC-301'][0];

    expect(entry.serverId).toBe('jf-server-1');
    expect(buildMediaItemUrl(entry)).toBe(
      'http://192.168.1.11:8096/web/index.html#!/details?id=jf%20item%2F301&serverId=jf-server-1',
    );
  });

  it('normalizes western dot-separated codes from item names and query keys', () => {
    // 欧美点分号（issue#51 /v/7yd3M1 样本：RKPrime.26.10.01）
    expect(normalizeVideoCode('RKPrime.26.10.01')).toBe('RKPRIME.26.10.01');
    expect(normalizeVideoCode('RKPrime.26.10.01 (2026).mkv')).toBe('RKPRIME.26.10.01');
    expect(normalizeVideoCode('/media/western/RKPrime.26.10.01.mp4')).toBe('RKPRIME.26.10.01');
    // 随机 URL id 走 firstWord 兜底（既有行为不变）
    expect(normalizeVideoCode('7yd3M1')).toBe('7YD3M1');

    const index = buildLibraryIndex(embyServer, [
      { Id: 'w1', Name: 'RKPrime.26.10.01 (2026).mkv', Path: '/media/western/RKPrime.26.10.01.mp4' },
    ]);
    expect(Object.keys(index.entries)).toEqual(['RKPRIME.26.10.01']);

    // 查询侧：原文大小写键与索引键归一到同一 canonical
    expect(findLibraryMatches(index, 'RKPrime.26.10.01').map(m => m.itemId)).toEqual(['w1']);
    expect(findLibraryMatches(index, 'RKPRIME.26.10.01').map(m => m.itemId)).toEqual(['w1']);
    expect(findLibraryMatches(index, 'no code at all')).toEqual([]);

    // 搜索词走 generic 分支（canonical + 小写）
    expect(generateVideoCodeSearchTerms('RKPrime.26.10.01')).toEqual([
      'RKPRIME.26.10.01',
      'rkprime.26.10.01',
    ]);
  });
});

describe('番号候选键与副本身份键（10-24 牌子键分叉修复）', () => {
  it('videoCodeLookupKeys：归一键在前，紧凑形态带回环校验', () => {
    expect(videoCodeLookupKeys('ABC-123')).toEqual(['ABC-123', 'ABC123']);
    expect(videoCodeLookupKeys('ABC123')).toEqual(['ABC-123', 'ABC123']);
    expect(videoCodeLookupKeys('abc123')).toEqual(['ABC-123', 'ABC123', 'abc123']);
    expect(videoCodeLookupKeys('ABC_123')).toEqual(['ABC-123', 'ABC_123', 'ABC123']);
    expect(videoCodeLookupKeys('FC2-PPV-1234567')).toEqual(['FC2-PPV-1234567', 'FC2PPV1234567']);
    // 回环校验挡住跨番号并键：AB-C123 拿不到 ABC123
    expect(videoCodeLookupKeys('AB-C123')).toEqual(['AB-C123']);
    // 点分号没有连字符可去，只保留归一键与原样键
    expect(videoCodeLookupKeys('RKPrime.26.10.01')).toEqual(['RKPRIME.26.10.01', 'RKPrime.26.10.01']);
    expect(videoCodeLookupKeys('')).toEqual([]);
    expect(videoCodeLookupKeys('  ')).toEqual([]);
    expect(videoCodeLookupKeys('no code at all')).toEqual(['NO CODE AT ALL', 'no code at all']);
  });

  it('looksLikeVideoCode：catalog 键 media:<hash> 判为不像番号', () => {
    expect(looksLikeVideoCode('ABC-123')).toBe(true);
    expect(looksLikeVideoCode('abc123')).toBe(true);
    expect(looksLikeVideoCode(`media:${'a'.repeat(64)}`)).toBe(false);
    expect(looksLikeVideoCode('no code at all')).toBe(false);
    expect(looksLikeVideoCode('')).toBe(false);
  });

  it('findLibraryMatches：历史未归一的索引键（紧凑形态）仍然命中，命中集合只增不减', () => {
    const legacyEntry = mkEntry({ itemId: 'legacy-compact' });
    const legacy: EmbyLibraryIndex = { entries: { ABC123: [legacyEntry] }, updatedAt: 1 };
    expect(findLibraryMatches(legacy, 'ABC-123').map((m) => m.itemId)).toEqual(['legacy-compact']);
    expect(findLibraryMatches(legacy, 'abc-123').map((m) => m.itemId)).toEqual(['legacy-compact']);

    // 同一条目同时挂在归一键与原样键下时不重复计条目
    const both: EmbyLibraryIndex = { entries: { 'ABC-123': [legacyEntry], ABC123: [legacyEntry] }, updatedAt: 1 };
    expect(findLibraryMatches(both, 'ABC-123').map((m) => m.itemId)).toEqual(['legacy-compact']);
  });

  it('findLibraryMatches：不同番号仍互不串台', () => {
    const index: EmbyLibraryIndex = {
      entries: { 'ABC-123': [mkEntry({ itemId: 'a' })], 'AB-C123': [mkEntry({ itemId: 'b' })] },
      updatedAt: 1,
    };
    expect(findLibraryMatches(index, 'AB-C123').map((m) => m.itemId)).toEqual(['b']);
    expect(findLibraryMatches(index, 'ABC-123').map((m) => m.itemId)).toEqual(['a']);
  });

  it('serverKeyOf / buildEntryCopyId：大小写与尾斜杠不改变服务器键与副本键', () => {
    expect(serverKeyOf('emby', 'HTTP://EMBY.HOME:8096')).toBe(`emby:${SETTINGS_URL}`);
    expect(serverKeyOf('emby', 'http://Emby.Home:8096/')).toBe(serverKeyOf('emby', SETTINGS_URL));
    expect(buildEntryCopyId(mkEntry({ serverUrl: 'http://Emby.Home:8096/' }))).toBe(buildEntryCopyId(mkEntry({ serverUrl: SETTINGS_URL })));
    expect(buildEntryCopyId(mkEntry({ serverUrl: SETTINGS_URL }))).toBe(`emby:${SETTINGS_URL}:item-1`);
    // itemId 原样保留，不同副本不会被并成一个键
    expect(buildEntryCopyId(mkEntry({ itemId: 'item-2' }))).toBe(`emby:${SETTINGS_URL}:item-2`);
  });
});
