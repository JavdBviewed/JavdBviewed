/**
 * @file listEnhancementGates.ts
 * @description 「列表增强」主开关与列表卡快捷按钮子开关判定的单一入口。
 *              两个执行面都从这里取结论：JavDB 遗留列表管线
 *              （features/listEnhancement/content/statusQuickActions.ts / favoriteQuickAction.ts）
 *              与跨站卡片控制器（features/workMetadata/content/movieStatusCards.ts）。
 *              执行点禁止绕过本模块直读开关字段，也禁止各自写一份「主开关 && 子开关」——
 *              同一个开关在两条路径上含义不一致，就是这次修掉的缺陷本身。
 *
 *              口径（沿用既有裁决，不是本次新定）：主开关是总闸，子开关随主开关压制——
 *              主开关关闭时子开关无论真假都不生效，子开关单独打开也不复活主开关关掉的行为。
 *              裁决原文：.trellis/tasks/10-24-site-multisite-design/research/2026-11-18-basic-enhance-parity.md
 *              :35-37（子开关「随主开关压制」/ 无子维度只做主开关）与 :39（「门控单一入口……禁止各处直读字段」）。
 *              实现范式同 shared/utils/basicParityGates.ts:29-32（if (!主开关) return false）。
 *              同一形状在产品自己的遥测台账里早已成立：features/telemetry/domain/featureCatalog.ts
 *              的 isListEnhancementEnabled + listStatusQuickActionEnabled / listFavoriteQuickActionEnabled 条目。
 *
 *              本模块只归一读门，不新增键、不改默认值：主开关默认开，
 *              「状态快捷标识」默认开是 2026-11-16 的用户拍板（提交 9855ccbe1），保持原样。
 * @module shared/utils
 */

/** 列表增强这一节的键位（聚合设置与域切片共用）。 */
type ListEnhancementFlags = {
  /** 主开关在域节的镜像：设置页保存时与 userExperience.enableListEnhancement 同源写入 */
  enabled?: boolean;
  enableStatusQuickAction?: boolean;
  enableListFavoriteQuickAction?: boolean;
} | null | undefined;

/** 内容脚本读到的聚合设置形状。 */
type MaybeAggregateSettings = {
  userExperience?: {
    /** 列表增强·主开关 */
    enableListEnhancement?: boolean;
  } | null;
  listEnhancement?: ListEnhancementFlags;
} | null | undefined;

/**
 * 列表增强·主开关（默认开：存量无键视为开，仅显式 false 关闭）。
 * 两处镜像任一为 false 即为关——`listEnhancement.enabled` 由设置页与主开关同源写入
 * （enhancementSettingsModel.ts:953 + :991、enhancementSettingsMerge.ts:100），
 * 与遥测台账 isListEnhancementEnabled 的取法一字不差。
 */
export function isListEnhancementEnabled(settings: MaybeAggregateSettings): boolean {
  if (settings?.userExperience?.enableListEnhancement === false) return false;
  return settings?.listEnhancement?.enabled !== false;
}

/**
 * 列表卡状态快捷标识（子开关，主开关关闭时恒关）。
 * 子开关取法保持执行点原有极性（显式 true 才开），缺键=关，不因收门而放宽。
 */
export function isListStatusQuickActionEnabled(settings: MaybeAggregateSettings): boolean {
  if (!isListEnhancementEnabled(settings)) return false;
  return settings?.listEnhancement?.enableStatusQuickAction === true;
}

/** 列表卡收藏快捷按钮（子开关，主开关关闭时恒关；默认关）。 */
export function isListFavoriteQuickActionEnabled(settings: MaybeAggregateSettings): boolean {
  if (!isListEnhancementEnabled(settings)) return false;
  return settings?.listEnhancement?.enableListFavoriteQuickAction === true;
}

/**
 * 跨站卡片控制器用的形状：它拿到的是 `ExtensionSettings['listEnhancement']` 这一节本身，
 * 没有 userExperience，主开关就是这一节的 `enabled`。
 * 保持该控制器既有极性（缺键=关，见 movieStatusCards.ts:203 的 `!settings.enabled`），
 * 收门只搬形状、不改这里的宽严。
 */
export function isMovieCardStatusQuickActionEnabled(listEnhancement: ListEnhancementFlags): boolean {
  if (listEnhancement?.enabled !== true) return false;
  return listEnhancement.enableStatusQuickAction === true;
}
