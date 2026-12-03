/**
 * @file contentPageProfiles.test.ts
 * @description 内容页截图模糊的站点范围：站点集合派生自名册，逐站开关缺省跟随功能开关
 * @module features/privacy/domain
 */
import { describe, expect, it } from 'vitest';

import { REGISTERED_SITE_IDS } from '../../siteSupport/domain/dataKinds';
import {
  contentPageProfile,
  contentScreenshotSiteIds,
  createDefaultContentPagesSites,
  isContentScreenshotSite,
  normalizeContentPagesSites,
} from './contentPageProfiles';
import {
  contentPageKindOf,
  parseContentPageKind,
  resolveContentPageShape,
  resolveContentScreenshotSiteId,
} from './contentScreenshotScope';

describe('contentScreenshotSiteIds · 站点集合派生自名册', () => {
  it('每一站都来自站点名册，不有名册之外的站点', () => {
    for (const siteId of contentScreenshotSiteIds()) {
      expect(REGISTERED_SITE_IDS.map(String)).toContain(String(siteId));
    }
  });

  it('影片三站都在保护范围内（新增站点登记进名册并补档案就自动多一格）', () => {
    expect(contentScreenshotSiteIds().map(String).sort()).toEqual(['javbus', 'javdb', 'missav']);
  });

  it('每一站每一形态都有可用的选择器', () => {
    for (const siteId of contentScreenshotSiteIds()) {
      for (const shape of ['list', 'detail', 'actor'] as const) {
        const profile = contentPageProfile(siteId, shape);
        expect(profile, `${siteId}-${shape} 应有档案`).not.toBeNull();
        expect(profile?.full.length, `${siteId}-${shape} 全集不能为空`).toBeGreaterThan(0);
        expect(profile?.titles.length, `${siteId}-${shape} 标题组不能为空`).toBeGreaterThan(0);
        expect(profile?.images.length, `${siteId}-${shape} 图片组不能为空`).toBeGreaterThan(0);
      }
    }
  });

  it('没有内容页档案的站点不算在保护范围内', () => {
    expect(isContentScreenshotSite('stripchat')).toBe(false);
    expect(isContentScreenshotSite('whoever')).toBe(false);
    expect(isContentScreenshotSite(undefined)).toBe(false);
    expect(contentPageProfile('stripchat', 'list')).toBeNull();
  });
});

describe('逐站开关的存量口径', () => {
  it('老配置只有 javdb / javbus 两格：其余已登记站点按开处理，不静默关保护', () => {
    const legacy = { javdb: true, javbus: true };
    expect(normalizeContentPagesSites(legacy)).toEqual({ javdb: true, javbus: true, missav: true });
  });

  it('显式 false 才算关，其它脏值按开处理', () => {
    expect(normalizeContentPagesSites({ missav: false })).toEqual({ javdb: true, javbus: true, missav: false });
    expect(normalizeContentPagesSites({ javdb: undefined })).toEqual({ javdb: true, javbus: true, missav: true });
    expect(normalizeContentPagesSites(undefined)).toEqual(createDefaultContentPagesSites());
  });

  it('默认表覆盖范围内每一站，且都是开', () => {
    const defaults = createDefaultContentPagesSites();
    expect(Object.keys(defaults).sort()).toEqual(contentScreenshotSiteIds().map(String).sort());
    expect(Object.values(defaults).every((on) => on === true)).toBe(true);
  });
});

describe('页面形态判定', () => {
  it('missav 用适配器路由分形态，不在这里另写路径规则', () => {
    expect(resolveContentPageShape('missav', new URL('https://missav.ws/cn/ssis-960'))).toBe('detail');
    expect(resolveContentPageShape('missav', new URL('https://missav.ws/actresses/abc'))).toBe('actor');
    expect(resolveContentPageShape('missav', new URL('https://missav.ws/'))).toBe('list');
    // 收藏页要糊的是同一批卡片，按列表形态处理
    expect(resolveContentPageShape('missav', new URL('https://missav.ws/cn/saved'))).toBe('list');
  });

  it('javdb / javbus 的形态判定与改造前一致', () => {
    expect(resolveContentPageShape('javdb', new URL('https://javdb.com/v/abc123'))).toBe('detail');
    expect(resolveContentPageShape('javdb', new URL('https://javdb.com/actors/1'))).toBe('actor');
    expect(resolveContentPageShape('javdb', new URL('https://javdb.com/search?keyword=x'))).toBe('list');
    expect(resolveContentPageShape('javbus', new URL('https://www.javbus.com/ABP-123'))).toBe('detail');
    expect(resolveContentPageShape('javbus', new URL('https://www.javbus.com/star/55'))).toBe('actor');
    expect(resolveContentPageShape('javbus', new URL('https://www.javbus.com/')))
      .toBe('list');
  });

  it('内容页类型可以原样解回站点与形态，解不出就给 null', () => {
    expect(parseContentPageKind(contentPageKindOf('missav', 'detail'))).toEqual({ siteId: 'missav', shape: 'detail' });
    expect(parseContentPageKind('stripchat-list')).toBeNull();
    expect(parseContentPageKind('乱写的')).toBeNull();
    expect(parseContentPageKind(null)).toBeNull();
  });

  it('认不出站点时不给站点名（假 URL，不发任何请求）', () => {
    expect(resolveContentScreenshotSiteId({ hostname: 'example.com', pathname: '/v/abc' })).toBeNull();
    expect(resolveContentScreenshotSiteId({ hostname: 'missav.ws', pathname: '/' })).toBe('missav');
    // 在册但没有内容页档案的站点不算进来
    expect(resolveContentScreenshotSiteId({ hostname: 'stripchat.com', pathname: '/favorites' })).toBeNull();
  });
});
