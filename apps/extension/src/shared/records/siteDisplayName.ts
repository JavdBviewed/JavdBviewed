/**
 * @file siteDisplayName.ts
 * @description 站点显示名的唯一出口：界面各处（番号库、演员库、数据同步）都读这里，不再各自抄一份名单
 * @module shared/records
 *
 * 放在 shared 的原因与 `actorSiteGroup.ts` 一样：番号库、演员库、同步页分属不同上层目录，
 * 谁都不该为了一个名字去引别人那份表；再加一遍站点名就等于多一处会漏抄的地方。
 *
 * 取名顺序（与数据同步页 `siteSyncSources.displayNameOf` 同一条口径）：
 *  1. 线路表里已登记的名字（JavDB / JavBus / MissAV）——线路管理已经在维护它，不再抄第二次；
 *  2. 没有线路登记的站点（只有主播账号的直播平台）读下面这张补充表；
 *  3. 两张表都没有：原样显示站点标识，不猜一个名字。
 *
 * 加一个站点：在①里加线路，或在②里加一行；`siteDisplayName.test.ts` 会盯住站点名册里
 * 每一站都有显示名，抄漏当场红（这次漏的 StripChat 就是这条用例要拦的形状）。
 */
import { SITE_LINE_TYPE_META } from '../siteLines';

/**
 * 没有线路登记、但确实会出现在数据里的站点显示名。
 * 线路表（`shared/siteLines.ts`）只管要配域名的站，直播平台不在这条线上，所以补在这里。
 */
const NON_LINE_SITE_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  stripchat: 'StripChat',
};

/** 站点标识 → 给用户看的名字；认不出来的原样返回，空值回落到「站点」。 */
export function siteDisplayName(siteId: unknown): string {
  const key = typeof siteId === 'string' ? siteId.trim() : '';
  if (!key) return '站点';
  const lineLabel = (SITE_LINE_TYPE_META as Record<string, { label?: string } | undefined>)[key]?.label;
  return lineLabel || NON_LINE_SITE_DISPLAY_NAMES[key] || key;
}

/** 这张出口表能不能回答这一站（用例据此要求名册里每一站都登记到名字）。 */
export function hasSiteDisplayName(siteId: unknown): boolean {
  const key = typeof siteId === 'string' ? siteId.trim() : '';
  if (!key) return false;
  return siteDisplayName(key) !== key;
}
