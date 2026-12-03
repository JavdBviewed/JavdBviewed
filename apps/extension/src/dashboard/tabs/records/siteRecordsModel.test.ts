/**
 * @file siteRecordsModel.test.ts
 * @description 合并层纯函数单测：同号匹配、行上的来源牌子、筛选分页、站点行的动作能力。
 *              fixture 用审计报告的 BBTU-123 形态。
 * @module dashboard/tabs/records
 */
import { describe, expect, it } from 'vitest';
import type { SiteMovieRecord } from '../../../shared/protocols/siteMovie';
import { REGISTERED_SITE_IDS } from '../../../features/siteSupport/domain/dataKinds';
import { hasSiteDisplayName, siteDisplayName } from '../../../shared/records/siteDisplayName';
import {
  buildLegacyRowSiteBadgeHtml,
  buildSiteMergeIndex,
  collectStandaloneSiteRecords,
  filterSiteRecords,
  isSiteRowMergedIntoLegacy,
  isUnifiedSiteRowId,
  normSiteCode,
  paginateSiteRecords,
  SITE_ROW_BOUND_DELETE_REASON,
  siteRowActionCapability,
  sortSiteRecordsByUpdatedDesc,
  splitSiteRowIds,
  toUnifiedSiteRow,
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

  it('同号站点记录 → 牌子上只有站点名，状态说法在悬停里', () => {
    const index = buildSiteMergeIndex([siteRecord('javbus', 'bbtu-123', { status: 'browsed' })], [legacyEntry]);
    const html = buildLegacyRowSiteBadgeHtml({ id: 'v1', videoCode: 'BBTU-123', status: 'viewed' }, index);
    expect(html).toContain('JavBus');
    expect(html).toContain('site-source-badge');
    // 一行只说一次状态：牌子本身不带状态词，两边各记的是什么全在悬停里
    expect(html.replace(/title="[^"]*"/, '')).not.toContain('已浏览');
    expect(html).toContain('这一站（JavBus）记的是「已浏览」，本机记的是「已观看」');
  });

  it('两边记的一样 → 悬停只说这一站记的什么，不摆两句说法', () => {
    const index = buildSiteMergeIndex([siteRecord('missav', 'BBTU-123', { status: 'viewed' })], [legacyEntry]);
    const html = buildLegacyRowSiteBadgeHtml({ id: 'v1', videoCode: 'BBTU-123', status: 'viewed' }, index);
    expect(html).toContain('来自 MissAV，这一站记的是「已观看」');
    expect(html).not.toContain('本机记的是');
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

  // 番号库以前自己抄了一份站点名册（只有三站，漏了 stripchat），直播记录进来就露出原始英文键。
  it('名册里每一站都有显示名，不靠番号库再抄一份', () => {
    expect(REGISTERED_SITE_IDS.length).toBeGreaterThan(0);
    for (const siteId of REGISTERED_SITE_IDS) {
      expect(hasSiteDisplayName(siteId), `${siteId} 没有登记显示名`).toBe(true);
      expect(siteDisplayName(siteId)).not.toBe(siteId);
    }
    // 漏抄过一次的那一站单独钉住
    expect(siteDisplayName('stripchat')).toBe('StripChat');
  });
});

describe('siteRecordsModel 站点行的动作能力', () => {
  it('收藏/删除按站点写通道接线，编辑·刷新·加清单置灰并给出一句原因', () => {
    const capability = siteRowActionCapability(siteRecord('javbus', 'BBTU-999'));
    expect(capability.hostWired).toEqual(['favorite', 'delete']);
    expect(Object.keys(capability.disabledReasons || {}).sort()).toEqual(['addToList', 'edit', 'refresh']);
    for (const reason of Object.values(capability.disabledReasons || {})) {
      expect(reason.length).toBeGreaterThan(0);
    }
  });

  it('跟着本机记录的站点行没有删除入口，原因写明白', () => {
    const capability = siteRowActionCapability(siteRecord('javbus', 'BBTU-999', { legacyRecordId: 'v1' }));
    expect(capability.hostWired).toEqual(['favorite']);
    expect(capability.disabledReasons?.delete).toBe(SITE_ROW_BOUND_DELETE_REASON);
  });

  // 悬停里的原因必须点出是哪一站——只写"站点记录"用户还是看不出这条从哪来。
  it('置灰说明里带上这一站的名字', () => {
    const capability = siteRowActionCapability(siteRecord('missav', 'SSIS-900'));
    expect(capability.disabledReasons?.edit).toContain('MissAV');
    expect(capability.disabledReasons?.refresh).toContain('MissAV');
    expect(capability.disabledReasons?.addToList).toContain('MissAV');
  });
});

describe('siteRecordsModel 选中项分流', () => {
  it('带行键前缀的才算站点行：本机行 id 长得再奇怪也不受影响', () => {
    expect(isUnifiedSiteRowId('site:abc')).toBe(true);
    expect(isUnifiedSiteRowId('https://www.javdb.com/videos/1/')).toBe(false);
    expect(isUnifiedSiteRowId('media:ABC-1')).toBe(false);
    expect(isUnifiedSiteRowId(undefined)).toBe(false);
  });

  it('混合选中项各归一堆且保持原顺序（批量两侧各写各的，混过去就出事）', () => {
    const split = splitSiteRowIds(['v1', 'site:k1', 'v2', 'site:k2']);
    expect(split.siteIds).toEqual(['site:k1', 'site:k2']);
    expect(split.legacyIds).toEqual(['v1', 'v2']);
    expect(splitSiteRowIds([])).toEqual({ siteIds: [], legacyIds: [] });
  });
});

describe('siteRecordsModel.toUnifiedSiteRow 人工钉住透传（12-04 牌子）', () => {
  it('钉住字段原样搬到假行上：不透传的话站点行上钉过的牌在合并视图里会凭空失效', () => {
    const row = toUnifiedSiteRow(siteRecord('javbus', 'SSNI-123', {
      mediaStateOverrides: { inLibrary: true, realWatched: true },
    }));
    expect(row.mediaStateOverrides).toEqual({ inLibrary: true, realWatched: true });
  });

  it('没钉住时不给行添键（旧行形状逐字节不变，视图层也没另存一份）', () => {
    const row = toUnifiedSiteRow(siteRecord('javbus', 'SSNI-124'));
    expect(Object.prototype.hasOwnProperty.call(row, 'mediaStateOverrides')).toBe(false);
  });
});
