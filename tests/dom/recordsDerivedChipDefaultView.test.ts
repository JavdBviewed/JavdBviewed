/**
 * @file recordsDerivedChipDefaultView.test.ts
 * @description 12-04 修「默认打开番号库时两枚牌子一枚都不画」：默认视图走的是翻页取数（server 模式）
 * 这条路，而这条渲染门此前在所有测试文件里零覆盖（历次都在修判定算法）。
 * 本用例把「这一页的行 → 命中 → 列表 DOM 上的牌子」整条钉住：
 * server 模式开启也要出牌、站点行同样有牌子位置、关掉 server 模式（全量滤）行为不变。
 * 资料库数据全部为假数据，不连任何真实服务器。
 * @module tests/dom
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createRecordsListViewController } from '../../apps/extension/src/dashboard/tabs/records/listViewController';
import { createMediaStateChipResolver } from '../../apps/extension/src/dashboard/tabs/records/mediaStateChipResolver';
import { getMediaStateRecordKey, type MediaStateHit } from '../../apps/extension/src/dashboard/tabs/records/mediaStateFilterModel';
import { toUnifiedSiteRow } from '../../apps/extension/src/dashboard/tabs/records/siteRecordsModel';
import type { VideoRecord } from '../../apps/extension/src/types';
import type { SiteMovieRecord } from '../../apps/extension/src/shared/protocols/siteMovie';

function legacyRow(id: string): VideoRecord {
  return {
    id,
    title: `标题-${id}`,
    status: 'viewed',
    videoCode: id,
    tags: [],
    createdAt: 1,
    updatedAt: 2,
  };
}

function siteRecord(externalId: string, overrides?: SiteMovieRecord['mediaStateOverrides']): SiteMovieRecord {
  return {
    key: `["site",1,"javbus","movie","${externalId}"]`,
    schemaVersion: 1,
    ref: { siteId: 'javbus', kind: 'movie', externalId },
    status: 'viewed',
    updatedAt: 1,
    bindingRevision: 0,
    mediaStateOverrides: overrides,
  } as SiteMovieRecord;
}

interface HarnessInput {
  serverModeActive: boolean;
  pageRows: VideoRecord[];
  pageHits?: Map<string, MediaStateHit>;
  fullHits?: Map<string, MediaStateHit>;
}

function harness(input: HarnessInput) {
  document.body.innerHTML = '<ul id="videoList"></ul>';
  const videoList = document.getElementById('videoList') as HTMLUListElement;
  const pageHits = input.pageHits ?? new Map<string, MediaStateHit>();
  const fullHits = input.fullHits ?? new Map<string, MediaStateHit>();
  const noop = () => undefined;

  // 与 records.ts 里接给视图的完全同一个口径（同一个工厂、同一把记录主键）。
  const resolver = createMediaStateChipResolver({
    isServerModeActive: () => input.serverModeActive,
    getPageRecords: () => input.pageRows,
    getSource: () => ({
      getHits: () => fullHits,
      getHitsForRecords: () => pageHits,
    }),
  });

  const controller = createRecordsListViewController({
    videoList,
    getSourceRecords: () => input.pageRows,
    isServerModeActive: () => input.serverModeActive,
    getCurrentPage: () => 1,
    getRecordsPerPage: () => 50,
    getViewMode: () => 'list',
    getCoversEnabled: () => false,
    coverRuntime: {
      setupObserver: vi.fn(),
      teardownObserver: vi.fn(),
      getTooltipElement: () => null,
      getObserver: () => null,
    },
    updateSearchResultCount: vi.fn(),
    ensureListMetaLoaded: vi.fn(),
    selectedRecordIds: new Set<string>(),
    selectedTags: new Set<string>(),
    selectedListIds: new Set<string>(),
    listNameById: new Map<string, string>(),
    getSearchEngines: () => [],
    fallbackIconUrl: 'chrome-extension://test/assets/alternate-search.png',
    onToggleRecordSelection: noop,
    onFilterChanged: noop,
    refreshTags: noop,
    refreshLists: noop,
    actionCallbacks: {
      onToggleFavorite: noop,
      onEdit: noop,
      onRefresh: noop,
      onDelete: noop,
      onOpenListPicker: noop,
    },
    getMediaStateHit: resolver.getMediaStateHit,
  });

  controller.render();
  return { videoList, resolver };
}

describe('番号库默认视图（server 模式开启）也要画派生牌子', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('这一页的行不在整表数据源里，仍能拿到命中并画出「真实已看」', () => {
    const row = legacyRow('ABC-001');
    const hit: MediaStateHit = { inLibrary: true, realWatched: true };
    const pageHits = new Map<string, MediaStateHit>([[getMediaStateRecordKey(row), hit]]);

    const { resolver, videoList } = harness({ serverModeActive: true, pageRows: [row], pageHits, fullHits: new Map() });

    // 整表那张是空的（IDB 主用户态 bootstrap STATE.records=[]）：拿到命中说明走的是按页现算，不是漏到整表
    expect(resolver.getMediaStateHit(row)).toMatchObject({ inLibrary: true, realWatched: true });
    const chip = videoList.querySelector('.media-state-chip-realwatched');
    expect(chip).toBeTruthy();
    expect(chip?.textContent).toBe('真实已看');
    expect(chip?.getAttribute('title'))
      .toBe('由资料库同步判定：真实已看（资料库里那台服务器记的看完，不是你在番号库里标的「已观看」）');
    expect(videoList.querySelector('.media-state-chip-inlibrary')).toBeNull();
  });

  it('资料库里有但没记成看完 → 只出「已入库」，悬停把没说出口的那半句讲完', () => {
    const row = legacyRow('ABC-002');
    const pageHits = new Map<string, MediaStateHit>([[getMediaStateRecordKey(row), { inLibrary: true, realWatched: false }]]);

    const { videoList } = harness({ serverModeActive: true, pageRows: [row], pageHits });

    const chip = videoList.querySelector('.media-state-chip-inlibrary');
    expect(chip?.textContent).toBe('已入库');
    expect(chip?.getAttribute('title'))
      .toBe('由资料库同步判定：已入库（这一站在资料库里有，但没记成看完）');
  });

  it('两样都没有 → 行上保持沉默（不画牌，也不替用户编原因）', () => {
    const row = legacyRow('ABC-003');
    const { videoList, resolver } = harness({ serverModeActive: true, pageRows: [row], pageHits: new Map() });

    expect(resolver.getMediaStateHit(row)).toBeNull();
    expect(videoList.querySelectorAll('.media-state-chip-inlibrary, .media-state-chip-realwatched')).toHaveLength(0);
    expect(videoList.textContent).toContain('标题-ABC-003');
  });

  it('并进主表的站点行同样有牌子位置，人工钉住的那份设置也跟着行进来的', () => {
    const row = toUnifiedSiteRow(siteRecord('SSNI-123', { inLibrary: true, realWatched: true })) as VideoRecord;
    // 透传证据：站点记录上的钉住出现在行对象上（视图层没有另存一份）
    expect(row.mediaStateOverrides).toEqual({ inLibrary: true, realWatched: true });

    const hit: MediaStateHit = { inLibrary: true, realWatched: true, pinned: { inLibrary: true, realWatched: true } };
    const pageHits = new Map<string, MediaStateHit>([[getMediaStateRecordKey(row), hit]]);
    const { videoList } = harness({ serverModeActive: true, pageRows: [row], pageHits });

    const chip = videoList.querySelector('.media-state-chip-realwatched');
    expect(chip?.textContent).toBe('真实已看');
    expect(chip?.getAttribute('title')).toBe('人工钉住：真实已看（不随资料库同步变化）');
  });

  it('站点行没钉住时也不影响：命中来自资料库判定，牌子文案用未钉住那套', () => {
    const row = toUnifiedSiteRow(siteRecord('SSNI-124')) as VideoRecord;
    expect(row.mediaStateOverrides).toBeUndefined();
    const pageHits = new Map<string, MediaStateHit>([[getMediaStateRecordKey(row), { inLibrary: true, realWatched: true }]]);

    const { videoList } = harness({ serverModeActive: true, pageRows: [row], pageHits });
    expect(videoList.querySelector('.media-state-chip-realwatched')?.textContent).toBe('真实已看');
  });

  it('关掉 server 模式（全量滤那条路）行为不变：只认整表命中映射', () => {
    const row = legacyRow('ABC-005');
    const pageHits = new Map<string, MediaStateHit>([[getMediaStateRecordKey(row), { inLibrary: true, realWatched: true }]]);

    // 整表没这条 → 本地路径仍按「没命中」处理（旧语义），不会退回按页现算
    const localMiss = harness({ serverModeActive: false, pageRows: [row], pageHits, fullHits: new Map() });
    expect(localMiss.resolver.getMediaStateHit(row)).toBeNull();
    expect(localMiss.videoList.querySelector('.media-state-chip-realwatched')).toBeNull();

    // 整表有这条 → 照旧出牌
    const fullHits = new Map<string, MediaStateHit>([[getMediaStateRecordKey(row), { inLibrary: true, realWatched: false }]]);
    const localHit = harness({ serverModeActive: false, pageRows: [row], pageHits, fullHits });
    expect(localHit.resolver.getMediaStateHit(row)).toMatchObject({ inLibrary: true });
    expect(localHit.videoList.querySelector('.media-state-chip-inlibrary')?.textContent).toBe('已入库');
  });
});

/**
 * 接线锁：这次修的正是 records.ts 里那道门，只测解析器本身挡不住「门被加回接线层」。
 * 与 recordsMediaStateFilter.test.ts 同一先例（源码级断言，不截图、不连服务器）。
 */
function readRecordsSource(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return readFileSync(join(here, '..', '..', 'apps/extension/src/dashboard/tabs/records.ts'), 'utf8');
}

describe('records.ts 接线（12-04 渲染门不许回来）', () => {
  it('不再对 server 模式提前 return null，并把解析器接给视图', () => {
    const source = readRecordsSource();
    expect(source).not.toMatch(/if \(serverModeActive\) return null;/);
    expect(source).toContain('createMediaStateChipResolver');
    expect(source).toContain('getMediaStateHit: mediaStateChipResolver.getMediaStateHit');
  });

  it('翻页取数前先等资料库索引就位（避免先画一排没牌再补一帧）', () => {
    const source = readRecordsSource();
    expect(source).toContain('loadServerPageWithMediaState');
    expect(source).toMatch(/const runtime = mediaStateFilterRuntime;[\s\S]{0,320}runtime\.ensureLoaded\(\)/);
    expect(source).toMatch(/await unifiedServerPageLoader\(input\);\s*\n\s*await indexReady;/);
  });

  it('命中集变了走「只重画这一页的行」，不重新取一页（不新增取数）', () => {
    const source = readRecordsSource();
    expect(source).toMatch(/if \(serverModeActive\) \{\s*\n\s*\/\/[^\n]*\n\s*\/\/[^\n]*\n\s*if \(!serverPageFetching\) renderVideoList\(\);/);
  });
});
