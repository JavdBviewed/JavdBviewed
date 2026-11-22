/**
 * 内置升格 9 项门控单一入口测试（2026-11-19 Batch B）。
 *
 * 三态锁定：存量无键=开（`!== false` 语义，零迁移）/ 显式 false=关 / 显式 true=开；
 * 右键后台开新标签读 listEnhancement 域（既有键新增门函数）。
 * 例外：来源资料面板 2026-11-22 改默认关闭（`=== true`：无键=关 / 显式 true=开），
 * 单列锁定，不进 ALL_GATES。
 */

import { describe, expect, it } from 'vitest';
import {
  isActorSubscriptionPanelEnabled,
  isEntityQuickCollectionEnabled,
  isFavoriteImportPanelEnabled,
  isInsightsCollectionEnabled,
  isNavbarBadgeEnabled,
  isPageExportToolbarEnabled,
  isRightClickBackgroundEnabled,
  isSourceInfoPanelEnabled,
  isStatusTitleSuffixEnabled,
} from './builtinPromoteGates';

const ALL_GATES = [
  ['isStatusTitleSuffixEnabled', isStatusTitleSuffixEnabled],
  ['isNavbarBadgeEnabled', isNavbarBadgeEnabled],
  ['isEntityQuickCollectionEnabled', isEntityQuickCollectionEnabled],
  ['isActorSubscriptionPanelEnabled', isActorSubscriptionPanelEnabled],
  ['isFavoriteImportPanelEnabled', isFavoriteImportPanelEnabled],
  ['isPageExportToolbarEnabled', isPageExportToolbarEnabled],
  ['isInsightsCollectionEnabled', isInsightsCollectionEnabled],
] as const;

describe('来源资料面板门控（2026-11-22 默认关闭例外）', () => {
  it('无 settings / 缺键 = 关', () => {
    expect(isSourceInfoPanelEnabled(undefined)).toBe(false);
    expect(isSourceInfoPanelEnabled(null)).toBe(false);
    expect(isSourceInfoPanelEnabled({})).toBe(false);
    expect(isSourceInfoPanelEnabled({ userExperience: {} })).toBe(false);
    expect(isSourceInfoPanelEnabled({ userExperience: { enableStatusTitleSuffix: false } })).toBe(false);
  });

  it('显式 false = 关 / 显式 true = 开', () => {
    expect(isSourceInfoPanelEnabled({ userExperience: { enableSourceInfoPanel: false } })).toBe(false);
    expect(isSourceInfoPanelEnabled({ userExperience: { enableSourceInfoPanel: true } })).toBe(true);
  });
});

describe('内置升格门控：存量无键=开（零迁移语义）', () => {
  it.each(ALL_GATES)('%s 缺 settings 仍开', (_name, gate) => {
    expect(gate(undefined)).toBe(true);
    expect(gate(null)).toBe(true);
  });

  it.each(ALL_GATES)('%s 存量对象无键读为开', (_name, gate) => {
    expect(gate({})).toBe(true);
    expect(gate({ userExperience: { enableSuperRanking: false } })).toBe(true);
  });
});

describe('内置升格门控：显式 false=关 / 显式 true=开', () => {
  it.each(ALL_GATES)('%s 显式 false 关', (_name, gate) => {
    expect(gate({ userExperience: { [gateKeyOf(_name)]: false } })).toBe(false);
  });

  it.each(ALL_GATES)('%s 显式 true 开', (_name, gate) => {
    expect(gate({ userExperience: { [gateKeyOf(_name)]: true } })).toBe(true);
  });
});

function gateKeyOf(name: string): string {
  return 'enable' + name.replace(/^is/, '').replace(/Enabled$/, '');
}

describe('右键后台开新标签门控（listEnhancement 既有键）', () => {
  it('存量无键=开', () => {
    expect(isRightClickBackgroundEnabled(undefined)).toBe(true);
    expect(isRightClickBackgroundEnabled(null)).toBe(true);
    expect(isRightClickBackgroundEnabled({})).toBe(true);
    expect(isRightClickBackgroundEnabled({ listEnhancement: {} })).toBe(true);
  });

  it('显式 false=关 / 显式 true=开', () => {
    expect(isRightClickBackgroundEnabled({ listEnhancement: { enableRightClickBackground: false } })).toBe(false);
    expect(isRightClickBackgroundEnabled({ listEnhancement: { enableRightClickBackground: true } })).toBe(true);
  });
});
