/**
 * @file missavDomainLock.test.ts
 * @description 2026-11-20 实勘定罪回归锁：missav 官方域族（八域）在内容注册表的解析 + classify 路由保守行为。
 *
 * 定罪口径（三分法与判定方法学见 .trellis/tasks/11-20-cloud-2-0-plan/research/2026-11-20-domain-fix.md）：
 * - 官方族=missav.ws + .ai/.cm/.cyou/.vip/.run/.chat/.cloud → 全部注册为 missav 身份；
 * - 仿冒 farm=missav.com/.asia/.com.tw/missav123.com（301→仿冒首页）→ 未注册 origin，不得取得站点身份；
 * - 同族掉线=life(404)/shop(523)、存疑未勘=live → 不登记（非仿冒定性），同样未注册。
 *
 * classify 缺口收录锁（recon §3：/makers/<s>、/labels/<s>、/tags/<s> 为实况路由但无 classify 分支）：
 * 现状=返回 null（unknown 保守无操作，不误判 detail/list）；实体收录是独立需求（待 WP），
 * 本用例只锁「现状不得变成误判」，不代表已支持这些页型。
 */
import { describe, expect, it } from 'vitest';

import { createContentSiteRegistry } from '../../../apps/shared/siteRegistry';
import { classifyMissavRoute } from './missav';

const MISSAV_FAMILY = ['missav.ws', 'missav.ai', 'missav.cm', 'missav.cyou', 'missav.vip', 'missav.run', 'missav.chat', 'missav.cloud'];
const UNREGISTERED_MISSAV_HOSTS = ['missav.com', 'missav.asia', 'missav.com.tw', 'missav123.com', 'missav.life', 'missav.shop', 'missav.live'];

describe('missav 内容注册表域族锁（八域全部取得 missav 身份）', () => {
  const registry = createContentSiteRegistry({});
  it.each(MISSAV_FAMILY)('https://%s 解析到 missavAdapter', (host) => {
    const match = registry.resolve(`https://${host}/cn/ssis-960`);
    expect('adapter' in match).toBe(true);
    if ('adapter' in match) expect(match.adapter.siteId).toBe('missav');
  });
  it.each(UNREGISTERED_MISSAV_HOSTS)('仿冒/掉线/存疑域 %s 未注册（unregistered-origin）', (host) => {
    const match = registry.resolve(`https://${host}/cn/ssis-960`);
    expect('adapter' in match).toBe(false);
    if (!('adapter' in match)) expect(match.snapshot.kind).toBe('unsupported');
  });
  it('仿冒域不因用户配置线路而洗白（未配置=未注册；配置线路机制本身仍按 adapted 旗标走）', () => {
    const empty = createContentSiteRegistry({});
    expect('adapter' in empty.resolve('https://missav.com/ssis-960')).toBe(false);
  });
});

describe('classifyMissavRoute 保守行为锁（makers/labels/tags 缺口=unknown，不得误判）', () => {
  // recon §3 实况路由：两段路径均不匹配单段 slug 规则 → null（收录为独立需求，待 WP，本单不实现）。
  it.each([
    '/makers/S1',
    '/labels/S1%20NO.1%20STYLE',
    '/tags/xxx',
    '/tags/beautiful-woman',
    '/directors/NABE',
    '/genres/fc2',
    '/search/ssis-960',
    '/cn/makers/S1',
  ])('实体列表路由 %s → null（unknown，非 detail/list 误判）', (path) => {
    expect(classifyMissavRoute(new URL(`https://missav.ws${path}`))).toBeNull();
  });
  // 裸单段保留词/无 [-._] 分隔符 → 不落入 slug 规则。
  it.each(['/makers', '/tags', '/labels', '/directors', '/genres'])(
    '裸实体索引路由 %s → null',
    (path) => {
      expect(classifyMissavRoute(new URL(`https://missav.ws${path}`))).toBeNull();
    },
  );
  // 正控：既有页型行为不变。
  it('既有页型判定不受域名扩族影响', () => {
    expect(classifyMissavRoute(new URL('https://missav.ws/ssis-960'))).toEqual({ kind: 'detail', mainId: 'ssis-960' });
    expect(classifyMissavRoute(new URL('https://missav.ai/cn/ssis-960'))).toEqual({ kind: 'detail', mainId: 'ssis-960' });
    expect(classifyMissavRoute(new URL('https://missav.cloud/actresses/yan-ru-ting'))).toEqual({ kind: 'actor', mainId: 'actresses/yan-ru-ting' });
    expect(classifyMissavRoute(new URL('https://missav.ws/cn'))).toEqual({ kind: 'list', mainId: 'home' });
    expect(classifyMissavRoute(new URL('https://missav.ws/saved'))).toEqual({ kind: 'collection', mainId: 'saved' });
    expect(classifyMissavRoute(new URL('https://missav.cm/actresses'))).toEqual({ kind: 'list', mainId: 'actresses' });
  });
});
