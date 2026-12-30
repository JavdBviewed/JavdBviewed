/**
 * @file siteIdentity.ts
 * @description 站点身份的唯一出口：显示名、图标、站点主页 origin 都只在这里定义一次，
 *              界面与配置出厂值一律从这里取，不再各自抄一份（`frontend/records-derived-states.md`
 *              「只有一处定义点」口径在站点身份这一维的落点）。
 * @module shared
 *
 * 由 `shared/records/siteDisplayName.ts` 升格而来（显示名口径一字未改），并把此前散在
 * `utils/config.ts` 出厂搜索源、`features/externalSearch` 图标表、`networkTestSettingsModel`
 * 默认线路里的站点身份抄本一并收进来。**只留这一份**，旧文件只剩转出口。
 *
 * 取名顺序（原 siteDisplayName 的口径，保持不变）：
 *  1. 线路表里已登记的名字（JavDB / JavBus / MissAV）——线路管理已经在维护它，不再抄第二次；
 *  2. 没有线路登记的站点（只有主播账号的直播平台）读下面的补充表；
 *  3. 两张表都没有：原样显示站点标识，不猜一个名字。
 *
 * 加一个站点在这里改几处：
 *  - 有线路的影片站：名字与 origin 落在 `shared/siteLines.ts` 线路表那一行，本文件
 *    `SITE_DISPLAY_ICONS` 补一行图标；
 *  - 没有线路登记的站（直播平台这一类）：`NON_LINE_SITE_DISPLAY_NAMES` 补一行；
 *  - 站点名册本身（`features/siteSupport/domain/dataKinds.ts` 的 `SITE_DATA_KINDS`）登记后，
 *    `siteIdentitySingleSource.test.ts` 会盯住每一站都有显示名与图标，抄漏当场红。
 */
import { SITE_LINE_TYPES, SITE_LINE_TYPE_META } from './siteLines';

/**
 * 没有线路登记、但确实会出现在数据里的站点显示名。
 * 线路表（`shared/siteLines.ts`）只管要配域名的站，直播平台不在这条线上，所以补在这里。
 */
const NON_LINE_SITE_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  stripchat: 'StripChat',
  chaturbate: 'Chaturbate',
  bongacams: 'BongaCams',
  camsoda: 'CamSoda',
};

/**
 * 站点名册里各站的图标资产（仓内真实存在的文件，路径相对扩展根）。
 * 出厂搜索源、外部搜索图标表、搜索源设置的图标修复都读这里，不再第二处写路径。
 * 直播平台目前没有品牌图标资产：不给它编一个，落到下方通用回退图标。
 */
const SITE_DISPLAY_ICONS: Readonly<Record<string, string>> = {
  javdb: 'assets/javdb.ico',
  javbus: 'assets/javbus.ico',
  missav: 'assets/missav.ico',
  avmoo: 'assets/avmoo.ico',
  javlibrary: 'assets/javlibrary.ico',
};

/** 没有登记品牌图标的站点用的通用图标（外部搜索兜底一直就是这张）。 */
const SITE_ICON_FALLBACK = 'assets/alternate-search.png';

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

/** 线路表里的展示名（JavDB / JavBus / MissAV）；这一站没登记线路就返回空串。 */
export function siteLineLabel(siteId: unknown): string {
  const key = typeof siteId === 'string' ? siteId.trim() : '';
  if (!key) return '';
  const label = (SITE_LINE_TYPE_META as Record<string, { label?: string } | undefined>)[key]?.label;
  return typeof label === 'string' ? label : '';
}

/**
 * 站点图标资产路径（永远给得出：没登记品牌图标的站回退通用图标，界面不会出现空图）。
 * 返回值仍是 `assets/...` 相对路径，由调用方按自己的上下文 `chrome.runtime.getURL`。
 */
export function siteIcon(siteId: unknown): string {
  const key = typeof siteId === 'string' ? siteId.trim() : '';
  return SITE_DISPLAY_ICONS[key] || SITE_ICON_FALLBACK;
}

/** 品牌图标是否已为这一站登记（用例用它区分"有品牌图标"与"回退通用图标"两档口径）。 */
export function hasSiteBrandIcon(siteId: unknown): boolean {
  const key = typeof siteId === 'string' ? siteId.trim() : '';
  return Boolean(SITE_DISPLAY_ICONS[key]);
}

/**
 * 站点主页 origin（出厂搜索模板、网络测试默认线路读这里）：线路表 `defaultPrimary` 就是
 * 唯一登记点；没有线路登记的站（直播平台）返回空串，由调用方保留自己那份站点根
 * （StripChat 的主页在适配器 `STRIPCHAT_CANONICAL_ORIGIN` 那一处，shared 不反向引 features）。
 */
export function siteHomeOrigin(siteId: unknown): string {
  const key = typeof siteId === 'string' ? siteId.trim() : '';
  if (!key || !(SITE_LINE_TYPES as readonly string[]).includes(key)) return '';
  return SITE_LINE_TYPE_META[key as (typeof SITE_LINE_TYPES)[number]].defaultPrimary;
}

/** 名册三站（线路表口径）的图标映射（出厂搜索源与外部搜索图标表从这里取，不再各抄一份）。 */
export const ROSTER_SITE_ICONS: Readonly<Record<string, string>> = SITE_DISPLAY_ICONS;
