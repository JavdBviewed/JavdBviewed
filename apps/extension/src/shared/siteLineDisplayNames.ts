/**
 * @file siteLineDisplayNames.ts
 * @description 线路管理页内置域名中文显示名（显示层派生）：线路 URL 主机名命中该站点类型
 *              SITE_LINE_TYPE_META.builtinHosts 时按本表输出中文名，原 description 移至 title 悬浮；
 *              未命中（用户自定义线路）原样直出。仅显示层，线路选择/探测/网络测试逻辑零感知。
 *              线路说明里的遗留英文标签（third-party / official mirror 这一族）在**本文件一处**
 *              换成中文（行名、行副标、编辑弹窗、悬浮 title 都读这里），存储数据一个字不改。
 *              镜像序号=missav 官方族八域定罪表序（shared/siteLines.ts，7c7bcdb1d 落定：
 *              ws 主站 + ai/cm/cyou/vip/run/chat/cloud 镜像 1-7；.life/.shop/.live 非官方族
 *              不入表，判定见 domain-fix.md）。判定取表命中即改名（跨站点段不越界），
 *              防漂移=siteLineDisplayNames.test.ts 同步锁：builtinHosts 每项必须在本表
 *              或显式不映射白名单内，域名表变更漏改本表即红。
 * @module shared
 */
import type { SiteLineType } from './siteLines';
import { siteDisplayName } from './siteIdentity';

/** 线路品牌前缀（站点显示名）统一走站点身份出口，后缀（主站/镜像 N）是线路维度的功能命名 */
const brandPrefixed = (siteType: SiteLineType, suffix: string): string =>
  `${siteDisplayName(siteType)} ${suffix}`;

/**
 * 线路说明里遗留英文标签的中文口径（2026-11-20 定案，只做显示层替换）：
 * `官方镜像（third-party）`→`官方镜像（第三方）`，
 * `MissAV · https://missav.ai（official mirror）`→`MissAV · https://missav.ai（官方镜像）`。
 *
 * 顺序敏感：先整词换 `official mirror`，再换裸 `official`，否则只会换掉半句留下 mirror。
 * 匹配用词边界，`thirdparty`/`third party`/`3rd-party` 这类写法一并收。
 */
const DESCRIPTION_EN_TO_ZH: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bofficial[-\s]?mirror\b/gi, '官方镜像'],
  [/\bthird[-\s]?part(?:y|ies)\b/gi, '第三方'],
  [/\b3rd[-\s]?part(?:y|ies)\b/gi, '第三方'],
  [/\bofficial\b/gi, '官方'],
];

/**
 * 线路说明文案中文化：命中英文标签就换成中文，没命中原样返回。
 * 纯显示层函数——不改入参、不写存储，调用方拿到的只是要渲染的那句话。
 */
export function zhLocalizedLineDescription(description: string): string {
  if (!description) return description;
  let localized = description;
  for (const [pattern, zh] of DESCRIPTION_EN_TO_ZH) localized = localized.replace(pattern, zh);
  return localized;
}

/** 站点类型 → 内置域名 → 中文显示名（未登记的站点类型不做任何改名） */
export const BUILTIN_HOST_DISPLAY_NAMES: Partial<Record<SiteLineType, Record<string, string>>> = {
  javdb: {
    'javdb.com': brandPrefixed('javdb', '主站'),
    'www.javdb.com': brandPrefixed('javdb', '主站'),
    'javdb570.com': brandPrefixed('javdb', '镜像 1'),
    'javdb575.com': brandPrefixed('javdb', '镜像 2'),
  },
  missav: {
    'missav.ws': brandPrefixed('missav', '主站'),
    'missav.ai': brandPrefixed('missav', '官方镜像 1'),
    'missav.cm': brandPrefixed('missav', '官方镜像 2'),
    'missav.cyou': brandPrefixed('missav', '官方镜像 3'),
    'missav.vip': brandPrefixed('missav', '官方镜像 4'),
    'missav.run': brandPrefixed('missav', '官方镜像 5'),
    'missav.chat': brandPrefixed('missav', '官方镜像 6'),
    'missav.cloud': brandPrefixed('missav', '官方镜像 7'),
  },
  avmoo: {
    'avmoo.shop': brandPrefixed('avmoo', '主站'),
    'www.avmoo.shop': brandPrefixed('avmoo', '主站'),
    'avmoo.com': brandPrefixed('avmoo', '主站'),
    'avmoo.cyou': brandPrefixed('avmoo', '镜像 1'),
  },
  javlibrary: {
    'javlibrary.com': brandPrefixed('javlibrary', '主站'),
    'www.javlibrary.com': brandPrefixed('javlibrary', '主站'),
  },
};

/** 线路行显示名解析结果：text=渲染文本，title=命中改名时保留的原始 description（无则 null） */
export interface RouteDisplayName {
  text: string;
  title: string | null;
}

/**
 * 解析线路行的显示名：命中内置基线域 → 中文名（原 description 进 title）；
 * 未命中或 URL 不可解析 → description 直出。两条通道的说明文案都先过
 * `zhLocalizedLineDescription`，英文标签（third-party / official mirror）到不了界面。
 * 不修改任何存储数据。
 */
export function resolveRouteDisplayName(
  siteType: SiteLineType,
  url: string,
  description: string,
): RouteDisplayName {
  const localizedDescription = zhLocalizedLineDescription(description);
  const builtin = builtinLineDisplayName(siteType, url);
  if (builtin) return { text: builtin, title: localizedDescription || null };
  return { text: localizedDescription, title: null };
}

/** URL 主机名是否命中该站点类型的官方族显示名表；未命中（含坏 URL）→null 走原样直出 */
export function builtinLineDisplayName(siteType: SiteLineType, url: string): string | null {
  let host = '';
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (!host) return null;
  return BUILTIN_HOST_DISPLAY_NAMES[siteType]?.[host] ?? null;
}
