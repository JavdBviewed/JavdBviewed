/**
 * 内置升格 9 项门控单一入口（2026-11-19，feat/builtin-promote）。
 *
 * 背景：考证清单 2026-11-19-builtin-not-in-enhancements.md 的 9 项内置行为升格进增强设置页。
 * 口径与 basicParityGates（访问录入/网页图标）一致：`!== false` 语义——存量用户没有键也视为开启，
 * 零迁移；仅显式 false 关闭。执行点禁止绕过本模块直接读键。
 * 例外：「来源资料面板」enableSourceInfoPanel 于 2026-11-22 拍板改为默认关闭，
 * 门函数翻为 `=== true`（无键/缺 settings=关，仅显式 true 开），其余 8 项语义不变。
 *
 * 域归属：前 8 项走 userExperience；「右键后台开新标签」复用 listEnhancement 既有键
 * enableRightClickBackground（DEFAULT_SETTINGS.listEnhancement 已默认 true），本模块只做读门归一，不新增键。
 */

type BuiltinPromoteKeys =
  | 'enableStatusTitleSuffix'
  | 'enableNavbarBadge'
  | 'enableEntityQuickCollection'
  | 'enableActorSubscriptionPanel'
  | 'enableSourceInfoPanel'
  | 'enableFavoriteImportPanel'
  | 'enablePageExportToolbar'
  | 'enableInsightsCollection';

type MaybeBuiltinSettings = {
  userExperience?: Partial<Record<BuiltinPromoteKeys, boolean>> | null;
} | null | undefined;

type MaybeRightClickSettings = {
  listEnhancement?: { enableRightClickBackground?: boolean } | null;
} | null | undefined;

function readUserExperienceFlag(settings: MaybeBuiltinSettings, key: BuiltinPromoteKeys): boolean {
  return settings?.userExperience?.[key] !== false;
}

/** 标签页标题状态后缀（JavDB 详情页 [已观看]/[我想看]/[已浏览] 前缀） */
export function isStatusTitleSuffixEnabled(settings: MaybeBuiltinSettings): boolean {
  return readUserExperienceFlag(settings, 'enableStatusTitleSuffix');
}

/** 导航栏助手角标（JavDB #navbar 未读消息红点） */
export function isNavbarBadgeEnabled(settings: MaybeBuiltinSettings): boolean {
  return readUserExperienceFlag(settings, 'enableNavbarBadge');
}

/** 实体快捷收藏（JavDB 详情页标签/演员/影站/系列就地收藏钮） */
export function isEntityQuickCollectionEnabled(settings: MaybeBuiltinSettings): boolean {
  return readUserExperienceFlag(settings, 'enableEntityQuickCollection');
}

/** 演员订阅入口（演员页订阅面板；JavDB 本就无面板，键关同外站停用） */
export function isActorSubscriptionPanelEnabled(settings: MaybeBuiltinSettings): boolean {
  return readUserExperienceFlag(settings, 'enableActorSubscriptionPanel');
}

/**
 * 来源资料面板（详情/合集页「来源资料」采集面板，三站）。
 * 2026-11-22 默认关闭：不走 `!== false` 缺键=开语义，仅显式 true 开启（无键=关）。
 */
export function isSourceInfoPanelEnabled(settings: MaybeBuiltinSettings): boolean {
  return settings?.userExperience?.enableSourceInfoPanel === true;
}

/** 原站收藏导入面板（合集页「导入原站收藏」按钮） */
export function isFavoriteImportPanelEnabled(settings: MaybeBuiltinSettings): boolean {
  return readUserExperienceFlag(settings, 'enableFavoriteImportPanel');
}

/** 清单页导出工具（JavDB 清单/想看/已看页导出工具条） */
export function isPageExportToolbarEnabled(settings: MaybeBuiltinSettings): boolean {
  return readUserExperienceFlag(settings, 'enablePageExportToolbar');
}

/** 观影数据采集（JavDB 页内停留计时+标签计数上报） */
export function isInsightsCollectionEnabled(settings: MaybeBuiltinSettings): boolean {
  return readUserExperienceFlag(settings, 'enableInsightsCollection');
}

/** 右键后台开新标签（既有 listEnhancement 键的门函数：三站执行点统一读此，缺键=开） */
export function isRightClickBackgroundEnabled(settings: MaybeRightClickSettings): boolean {
  return settings?.listEnhancement?.enableRightClickBackground !== false;
}
