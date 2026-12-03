import { describe, expect, it } from 'vitest';
import {
  buildMediaSourceChannels,
  filterMediaItems,
  resumeMediaItems,
  type MediaBrowseItem,
} from './mediaBrowseModel';
import {
  buildMediaCatalogQueryIndex,
  buildMediaCatalogQuerySnapshot,
  queryMediaCatalogIndex,
} from './mediaCatalogQuery';

const items: MediaBrowseItem[] = [
  {
    code: 'ABC-001',
    title: '片库影片',
    source: 'emby',
    serverName: '客厅 Emby',
    year: '2024',
    hue: 1,
    watchState: 'in_progress',
    userData: { percent: 40, lastPlayedAt: 20 },
    copies: [
      {
        copyId: 'emby:http://emby.local:1',
        source: 'emby',
        serverName: '客厅 Emby',
        serverUrl: 'http://emby.local',
        itemId: '1',
        userData: { percent: 40, lastPlayedAt: 20 },
      },
      {
        copyId: '115:file-1',
        source: '115',
        serverName: '115 片库',
        fileName: 'ABC-001.mp4',
        userData: { percent: 30, lastPlayedAt: 10 },
      },
    ],
  },
  {
    code: 'XYZ-002',
    title: '已看影片',
    source: 'jellyfin',
    serverName: '卧室 Jellyfin',
    serverUrl: 'http://jf.local',
    year: '2023',
    hue: 2,
    watchState: 'watched',
    userData: { percent: 100, played: true, lastPlayedAt: 30 },
  },
];

/** 同一部片在另一台服务器还有一份副本，用来钉住多选时的并集与只出现一次。 */
const twinItem: MediaBrowseItem = {
  code: 'ABC-001',
  title: '片库影片',
  source: 'emby',
  serverName: '书房 Emby',
  year: '2024',
  hue: 1,
  watchState: 'none',
  copies: [
    {
      copyId: 'emby:http://emby.two:1',
      source: 'emby',
      serverName: '书房 Emby',
      serverUrl: 'http://emby.two',
      itemId: '1',
    },
  ],
};

const embyOne = {
  id: 'server:emby:http%3A%2F%2Femby.local',
  label: 'Emby · 客厅 Emby',
  source: 'emby' as const,
  serverUrl: 'http://emby.local',
};
const embyTwo = {
  id: 'server:emby:http%3A%2F%2Femby.two',
  label: 'Emby · 书房 Emby',
  source: 'emby' as const,
  serverUrl: 'http://emby.two',
};
const jellyfinBed = {
  id: 'server:jellyfin:http%3A%2F%2Fjf.local',
  label: 'Jellyfin · 卧室 Jellyfin',
  source: 'jellyfin' as const,
  serverUrl: 'http://jf.local',
};
const drive115Channel = { id: '115', label: '115 片库', source: '115' as const };
const channels = [embyOne, embyTwo, jellyfinBed, drive115Channel];

describe('mediaCatalogQuery', () => {
  it('keeps source, search, watch-state, and resume semantics identical', () => {
    const options = {
      sources: ['115'],
      query: 'abc',
      watchFilter: 'in_progress' as const,
      channels: [],
      resumeLimit: 8,
    };

    const snapshot = buildMediaCatalogQuerySnapshot(items, options);

    expect(snapshot.items).toEqual(filterMediaItems(
      items,
      options.sources,
      options.query,
      options.watchFilter,
      options.channels,
    ));
    expect(snapshot.resumeItems).toEqual(resumeMediaItems(items, options.resumeLimit));
  });

  it('returns original item references and does not mutate the catalog', () => {
    const before = items.slice();
    const snapshot = buildMediaCatalogQuerySnapshot(items, {
      sources: [],
      query: '',
      watchFilter: 'all',
      channels: [],
      resumeLimit: 8,
    });

    expect(snapshot.items[0]).toBe(items[0]);
    expect(snapshot.resumeItems[0]).toBe(items[0]);
    expect(items).toEqual(before);
  });

  it('reuses a catalog index when the query changes without copying media items', () => {
    const index = buildMediaCatalogQueryIndex(items);
    const first = queryMediaCatalogIndex(index, {
      sources: [],
      query: 'abc',
      watchFilter: 'all',
      channels: [],
      resumeLimit: 8,
    });
    const second = queryMediaCatalogIndex(index, {
      sources: [embyOne.id],
      query: '客厅',
      watchFilter: 'all',
      channels: [embyOne],
      resumeLimit: 8,
    });

    expect(first.items).toEqual([items[0]]);
    expect(second.items).toEqual([items[0]]);
    expect(second.items[0]).toBe(items[0]);
    expect(second.resumeItems[0]).toBe(items[0]);
  });

  it('treats an empty selection as all sources instead of an empty list', () => {
    const index = buildMediaCatalogQueryIndex([...items, twinItem]);
    const snapshot = queryMediaCatalogIndex(index, {
      sources: [],
      query: '',
      watchFilter: 'all',
      channels,
      resumeLimit: 8,
    });

    expect(snapshot.items).toEqual([...items, twinItem]);
  });

  it('unions checked sources and still shows a title once', () => {
    const index = buildMediaCatalogQueryIndex([items[0], twinItem, items[1]]);
    const snapshot = queryMediaCatalogIndex(index, {
      // 客厅那份 ABC-001 只有 115 命中，书房那份只有 Emby-134 命中：并集两条，各自只出现一次。
      sources: [embyTwo.id, drive115Channel.id],
      query: '',
      watchFilter: 'all',
      channels,
      resumeLimit: 8,
    });

    expect(snapshot.items.map((item) => item.code)).toEqual(['ABC-001', 'ABC-001']);
    expect(snapshot.items[0]).toBe(items[0]);
    expect(snapshot.items[1]).toBe(twinItem);

    // 只勾 115 时，那份没有 115 副本的书房条目不该被并集带进来。
    const only115 = queryMediaCatalogIndex(index, {
      sources: [drive115Channel.id],
      query: '',
      watchFilter: 'all',
      channels,
      resumeLimit: 8,
    });
    expect(only115.items).toEqual([items[0]]);
  });

  it('checks every source explicitly and lands on the same result as no filter', () => {
    const index = buildMediaCatalogQueryIndex([...items, twinItem]);
    const unfiltered = queryMediaCatalogIndex(index, {
      sources: [],
      query: '',
      watchFilter: 'all',
      channels,
      resumeLimit: 8,
    });
    const allChecked = queryMediaCatalogIndex(index, {
      sources: channels.map((channel) => channel.id),
      query: '',
      watchFilter: 'all',
      channels,
      resumeLimit: 8,
    });

    expect(allChecked.items).toEqual(unfiltered.items);
  });

  it('drops a checked source that is no longer registered', () => {
    const index = buildMediaCatalogQueryIndex(items);
    const snapshot = queryMediaCatalogIndex(index, {
      // 勾完之后那台服务器被删掉了：失效项剔除，剩下的勾选照常生效。
      sources: ['server:emby:http%3A%2F%2Fgone', drive115Channel.id],
      query: '',
      watchFilter: 'all',
      channels,
      resumeLimit: 8,
    });

    expect(snapshot.items).toEqual([items[0]]);
  });

  it('stacks multi-source selection with search and watch state', () => {
    const index = buildMediaCatalogQueryIndex([...items, twinItem]);
    const bothSourcesWatched = queryMediaCatalogIndex(index, {
      sources: [embyOne.id, drive115Channel.id],
      query: 'abc',
      watchFilter: 'in_progress',
      channels,
      resumeLimit: 8,
    });
    const otherServer = queryMediaCatalogIndex(index, {
      sources: [embyTwo.id],
      query: 'abc',
      watchFilter: 'in_progress',
      channels,
      resumeLimit: 8,
    });

    expect(bothSourcesWatched.items).toEqual([items[0]]);
    // 书房那份副本没有观看进度，同一个搜索词在它的范围里就不该出现。
    expect(otherServer.items).toEqual([]);
  });
});

describe('mediaCatalogQuery 与来源登记表保持同源', () => {
  it('uses channel ids built by buildMediaSourceChannels as checked values', () => {
    const registered = buildMediaSourceChannels({
      emby: {
        enabled: true,
        libraryEnabled: true,
        mediaServers: [{ type: 'emby', name: '客厅', url: 'http://emby.local', enabled: true }],
      },
      drive115: { enabled: true, mediaLibraryRoots: [{ cid: '1', name: '片库', enabled: true }] },
    });
    const index = buildMediaCatalogQueryIndex(items);
    const snapshot = queryMediaCatalogIndex(index, {
      sources: registered.map((channel) => channel.id),
      query: '',
      watchFilter: 'all',
      channels: registered,
      resumeLimit: 8,
    });

    expect(registered.map((channel) => channel.id)).toEqual([
      'server:emby:http%3A%2F%2Femby.local',
      '115',
    ]);
    expect(snapshot.items).toEqual([items[0]]);
  });
});
