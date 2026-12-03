/**
 * @file mediaStateChipResolver.test.ts
 * @description 12-04 修「默认打开番号库一枚牌子都不画」：牌子取数口径的用例。
 * 默认视图走的是翻页取数（server 模式）这条路，历次只修判定算法、没人动过这条渲染门，
 * 而这条门此前在所有测试里零覆盖——本文件把两条路各自的行为钉住，并锁死「两条路同一把记录主键」。
 * @module apps/extension/src/dashboard/tabs/records
 */
import { describe, expect, it, vi } from 'vitest';
import { createMediaStateChipResolver } from './mediaStateChipResolver';
import { buildMediaStateHitMap, getMediaStateRecordKey, type MediaStateHit } from './mediaStateFilterModel';
import type { VideoRecord } from '../../../types';

/** 一条本机旧库行（有番号，主键就是 id）。 */
function legacyRow(id: string, overrides?: VideoRecord['mediaStateOverrides']): VideoRecord {
  return {
    id,
    title: id,
    status: 'viewed',
    videoCode: id.toLowerCase(),
    createdAt: 1,
    updatedAt: 2,
    mediaStateOverrides: overrides,
  };
}

/** 一条并进主表的站点行（id 带 site: 前缀，番号在这一站记的 externalId 上）。 */
function siteRow(siteKey: string, externalId: string, overrides?: VideoRecord['mediaStateOverrides']): VideoRecord {
  return {
    id: `site:${siteKey}`,
    title: externalId,
    status: 'viewed',
    videoCode: externalId,
    createdAt: 1,
    updatedAt: 2,
    mediaStateOverrides: overrides,
    unifiedSource: 'site',
  } as VideoRecord;
}

/** 只用人工钉住造命中：不需要真服务器，判定结果与走资料库索引时同形。 */
function hitMapOf(rows: readonly VideoRecord[]): Map<string, MediaStateHit> {
  return buildMediaStateHitMap({
    records: rows,
    embyIndex: null,
    drive115State: null,
    localState: null,
    servers: [],
  });
}

function harness(input: {
  serverModeActive: boolean;
  pageRows?: VideoRecord[];
  fullRows?: VideoRecord[];
  ready?: boolean;
}) {
  const pageRows = input.pageRows ?? [];
  const fullRows = input.fullRows ?? [];
  const ready = input.ready ?? true;
  const getHitsForRecords = vi.fn((records: readonly VideoRecord[]) => (ready ? hitMapOf(records) : null));
  const getHits = vi.fn(() => (ready ? hitMapOf(fullRows) : null));
  const resolver = createMediaStateChipResolver({
    isServerModeActive: () => input.serverModeActive,
    getPageRecords: () => pageRows,
    getSource: () => ({ getHits, getHitsForRecords }),
  });
  return { resolver, getHits, getHitsForRecords };
}

describe('mediaStateChipResolver｜翻页取数（默认视图）也要给牌子', () => {
  it('server 模式：整表数据源里没有这一行，仍按这一页算出「已入库+已看」命中', () => {
    const row = legacyRow('ABC-001', { inLibrary: true, realWatched: true });
    // 整表命中映射里没有这一行（IDB 主用户态 bootstrap STATE.records=[]，命中表就是空的）
    const { resolver } = harness({ serverModeActive: true, pageRows: [row], fullRows: [] });

    expect(resolver.getMediaStateHit(row)).toMatchObject({ inLibrary: true, realWatched: true });
  });

  it('server 模式：并进主表的站点行同样拿得到命中（键用行自己的 id，不另造一套）', () => {
    const row = siteRow('["site",1,"javbus","movie","SSNI-123"]', 'SSNI-123', { realWatched: true });
    const { resolver } = harness({ serverModeActive: true, pageRows: [row] });

    const hit = resolver.getMediaStateHit(row);
    expect(hit).toMatchObject({ realWatched: true });
    expect(getMediaStateRecordKey(row)).toBe('site:["site",1,"javbus","movie","SSNI-123"]');
  });

  it('server 模式：索引还没就位时按「没得判」返回 null，不当成已算过没命中', () => {
    const row = legacyRow('ABC-002', { inLibrary: true, realWatched: true });
    const { resolver } = harness({ serverModeActive: true, pageRows: [row], ready: false });

    expect(resolver.getMediaStateHit(row)).toBeNull();
  });

  it('server 模式：这一页没命中的行不产出命中（不替别的页背锅）', () => {
    const hitRow = legacyRow('ABC-003', { inLibrary: true });
    const missRow = legacyRow('ABC-004');
    const { resolver } = harness({ serverModeActive: true, pageRows: [hitRow, missRow] });

    expect(resolver.getMediaStateHit(hitRow)).toMatchObject({ inLibrary: true });
    expect(resolver.getMediaStateHit(missRow)).toBeNull();
  });

  it('主键同源：server 模式取的命中与整表算出来的同一条命中完全一致', () => {
    const row = legacyRow('ABC-005', { inLibrary: true, realWatched: true });
    const { resolver } = harness({ serverModeActive: true, pageRows: [row], fullRows: [row] });

    const fromPage = resolver.getMediaStateHit(row);
    const key = getMediaStateRecordKey(row);
    expect(fromPage).toEqual(hitMapOf([row]).get(key));
  });

  it('既没有 id 也没有番号（无法归一）→ 不查表，直接 null', () => {
    const keyless = { id: '', videoCode: '', status: 'viewed' } as unknown as VideoRecord;
    const { resolver, getHitsForRecords } = harness({
      serverModeActive: true,
      pageRows: [legacyRow('ABC-006', { inLibrary: true })],
    });

    expect(resolver.getMediaStateHit(keyless)).toBeNull();
    expect(getHitsForRecords).not.toHaveBeenCalled();
  });
});

describe('mediaStateChipResolver｜关掉 server 模式（全量滤）行为不变', () => {
  it('全量滤路径只查整表命中映射，不去按行现算', () => {
    const row = legacyRow('ABC-007', { inLibrary: true, realWatched: true });
    const { resolver, getHits, getHitsForRecords } = harness({
      serverModeActive: false,
      pageRows: [],
      fullRows: [row],
    });

    expect(resolver.getMediaStateHit(row)).toMatchObject({ inLibrary: true, realWatched: true });
    expect(getHits).toHaveBeenCalledTimes(1);
    expect(getHitsForRecords).not.toHaveBeenCalled();
  });

  it('全量滤路径：整表没这一条就是没命中，不会退回按当前页现算（与旧行为一致）', () => {
    const row = legacyRow('ABC-008', { inLibrary: true });
    const { resolver, getHitsForRecords } = harness({
      serverModeActive: false,
      pageRows: [row],
      fullRows: [],
    });

    expect(resolver.getMediaStateHit(row)).toBeNull();
    expect(getHitsForRecords).not.toHaveBeenCalled();
  });

  it('全量滤路径：索引未就位（整表命中映射为 null）→ 返回 null', () => {
    const row = legacyRow('ABC-009', { inLibrary: true });
    const { resolver } = harness({ serverModeActive: false, fullRows: [row], ready: false });

    expect(resolver.getMediaStateHit(row)).toBeNull();
  });
});
