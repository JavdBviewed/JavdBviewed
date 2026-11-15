/**
 * @file siteRecordsModel.test.ts
 * @description W5b-WP1 合并层纯函数单测：同号匹配、独立段、徽标、筛选分页（fixture 用审计报告的 BBTU-123 形态）。
 * @module dashboard/tabs/records
 */
import { describe, expect, it } from 'vitest';
import type { SiteMovieRecord } from '../../../shared/protocols/siteMovie';
import {
  buildLegacyRowSiteBadgeHtml,
  buildSiteMergeIndex,
  collectStandaloneSiteRecords,
  filterSiteRecords,
  isSiteRowMergedIntoLegacy,
  normSiteCode,
  paginateSiteRecords,
  siteDisplayName,
  sortSiteRecordsByUpdatedDesc,
  type LegacyCodeEntry,
} from './siteRecordsModel';

function siteRecord(siteId: string, externalId: string, extra: Partial<SiteMovieRecord> = {}): SiteMovieRecord {
  return {
    key: JSON.stringify(['site', 1, siteId, 'movie', externalId]),
    schemaVersion: 1,
    ref: { siteId, kind: 'movie', externalId },
    status: 'browsed',
    updatedAt: 1000,
    bindingRevision: 3,
    ...extra,
  } as SiteMovieRecord;
}

describe('siteRecordsModel.normSiteCode', () => {
  it('trim + 大写归一，missav slug 与旧库番号可对齐', () => {
    expect(normSiteCode(' bbTU-123 ')).toBe('BBTU-123');
    expect(normSiteCode('ssis-001')).toBe('SSIS-001');
    expect(normSiteCode(undefined)).toBe('');
  });
});

describe('siteRecordsModel 同号合并', () => {
  const legacy: LegacyCodeEntry[] = [
    { id: 'https://www.javdb.com/videos/123456/', videoCode: 'BBTU-123', status: 'viewed' },
    { id: 'https://www.javdb.com/videos/654321/', videoCode: 'SSIS-001', status: 'want' },
  ];

  it('番号相同（大小写不敏感）→ 站点行判定为已并入旧库', () => {
    const row = siteRecord('javbus', 'bbtu-123');
    const index = buildSiteMergeIndex([row], legacy);
    expect(isSiteRowMergedIntoLegacy(row, index)).toBe(true);
    expect(collectStandaloneSiteRecords(index)).toHaveLength(0);
  });

  it('missav slug 形态与 javbus 同构覆盖', () => {
    const row = siteRecord('missav', 'ssis-001');
    const index = buildSiteMergeIndex([row], legacy);
    expect(isSiteRowMergedIntoLegacy(row, index)).toBe(true);
  });

  it('仅新域有 → 独立行', () => {
    const row = siteRecord('javbus', 'BBTU-999');
    const index = buildSiteMergeIndex([row], legacy);
    expect(isSiteRowMergedIntoLegacy(row, index)).toBe(false);
    expect(collectStandaloneSiteRecords(index)).toEqual([row]);
  });

  it('legacyRecordId 绑定命中也算已并入', () => {
    const row = siteRecord('javbus', 'unknown-slug', { legacyRecordId: legacy[0].id });
    const index = buildSiteMergeIndex([row], legacy);
    expect(isSiteRowMergedIntoLegacy(row, index)).toBe(true);
  });

  it('软删/无番号旧库记录不参与同号匹配', () => {
    const row = siteRecord('javbus', 'FOO-1');
    const index = buildSiteMergeIndex([row], [{ id: 'x', videoCode: '  ', status: 'viewed' }]);
    expect(isSiteRowMergedIntoLegacy(row, index)).toBe(false);
  });
});

describe('siteRecordsModel 旧库行徽标', () => {
  const legacyEntry: LegacyCodeEntry = { id: 'v1', videoCode: 'BBTU-123', status: 'viewed' };

  it('无关联站点记录 → 空串（旧库 DOM 逐字节不变）', () => {
    const index = buildSiteMergeIndex([], []);
    expect(buildLegacyRowSiteBadgeHtml({ id: 'v1', videoCode: 'BBTU-123', status: 'viewed' }, index)).toBe('');
  });

  it('同号站点记录 → 徽标含站点名与站点状态', () => {
    const index = buildSiteMergeIndex([siteRecord('javbus', 'bbtu-123', { status: 'browsed' })], [legacyEntry]);
    const html = buildLegacyRowSiteBadgeHtml({ id: 'v1', videoCode: 'BBTU-123', status: 'viewed' }, index);
    expect(html).toContain('JavBus');
    expect(html).toContain('已浏览');
    expect(html).toContain('site-source-badge');
    // 状态不一致：提示差异
    expect(html).toContain('旧库状态');
  });

  it('多站点同号 → 多个徽标按 key 去重', () => {
    const row = siteRecord('missav', 'BBTU-123');
    const index = buildSiteMergeIndex([row, siteRecord('javbus', 'BBTU-123'), row], [legacyEntry]);
    const html = buildLegacyRowSiteBadgeHtml({ id: 'v1', videoCode: 'BBTU-123', status: 'browsed' }, index);
    expect(html.match(/site-source-badge-missav/g)?.length).toBe(1);
    expect(html.match(/site-source-badge-javbus/g)?.length).toBe(1);
  });

  it('标题注入转义', () => {
    const index = buildSiteMergeIndex([siteRecord('javbus', 'BBTU-123', { title: '<script>x</script>' })], [legacyEntry]);
    const html = buildLegacyRowSiteBadgeHtml({ id: 'v1', videoCode: '<b>BBTU-123</b>', status: 'viewed' }, index);
    expect(html).not.toContain('<script>');
  });
});

describe('siteRecordsModel 筛选排序分页', () => {
  const rows = [
    siteRecord('javbus', 'BBTU-123', { title: 'Alpha', updatedAt: 3000 }),
    siteRecord('missav', 'SSIS-001', { title: 'beta', updatedAt: 2000, isFavorite: true }),
    siteRecord('javbus', 'XX-1', { title: 'Gamma', updatedAt: 1000, status: 'want' }),
  ];

  it('搜索=番号/标题子串', () => {
    expect(filterSiteRecords(rows, { searchText: 'ssis' }).map((r) => r.ref.externalId)).toEqual(['SSIS-001']);
    expect(filterSiteRecords(rows, { searchText: 'gamma' }).map((r) => r.ref.externalId)).toEqual(['XX-1']);
  });

  it('状态精确匹配 + 收藏过滤', () => {
    expect(filterSiteRecords(rows, { status: 'browsed' })).toHaveLength(2);
    expect(filterSiteRecords(rows, { favoritesActive: true }).map((r) => r.ref.externalId)).toEqual(['SSIS-001']);
  });

  it('按 updatedAt 降序 + 分页切片', () => {
    const sorted = sortSiteRecordsByUpdatedDesc(rows);
    expect(sorted.map((r) => r.ref.externalId)).toEqual(['BBTU-123', 'SSIS-001', 'XX-1']);
    const page2 = paginateSiteRecords(sorted, 2, 2);
    expect(page2.total).toBe(3);
    expect(page2.rows.map((r) => r.ref.externalId)).toEqual(['XX-1']);
  });

  it('站点显示名与兜底', () => {
    expect(siteDisplayName('javbus')).toBe('JavBus');
    expect(siteDisplayName('missav')).toBe('MissAV');
    expect(siteDisplayName('unknown_site')).toBe('unknown_site');
  });
});
