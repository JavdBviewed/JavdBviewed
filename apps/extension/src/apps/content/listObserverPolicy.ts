/**
 * @file listObserverPolicy.ts
 * @description 决定列表页是否需要独立的状态处理观察器。
 *              主开关关闭时仍装观察器，保住的是状态标签与隐藏规则（见同名 test），
 *              不是给增强子开关开口子：快捷按钮一类子开关一律随主开关压制，
 *              判定收在 shared/utils/listEnhancementGates.ts（裁决 2026-11-18 :35-37）。
 */

export function shouldInstallStandaloneListObserver(listEnhancementEnabled: boolean): boolean {
  return !listEnhancementEnabled;
}
