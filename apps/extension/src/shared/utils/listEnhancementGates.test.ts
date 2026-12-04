/**
 * @file listEnhancementGates.test.ts
 * @description 列表增强门控单一入口的判定回归锁（子开关不越过主开关）
 * @module shared/utils
 */
import { describe, expect, it } from 'vitest';
import {
  isListEnhancementEnabled,
  isListFavoriteQuickActionEnabled,
  isListStatusQuickActionEnabled,
  isMovieCardStatusQuickActionEnabled,
} from './listEnhancementGates';

describe('listEnhancementGates', () => {
  it('主开关：存量无键 / 空 settings 视为开，仅显式 false 为关', () => {
    expect(isListEnhancementEnabled(undefined)).toBe(true);
    expect(isListEnhancementEnabled({})).toBe(true);
    expect(isListEnhancementEnabled({ userExperience: {} })).toBe(true);
    expect(isListEnhancementEnabled({ userExperience: { enableListEnhancement: false } })).toBe(false);
    // 域节镜像单独为 false 也算关（设置页保存时两处同源写入）
    expect(isListEnhancementEnabled({ listEnhancement: { enabled: false } })).toBe(false);
  });

  it('状态快捷标识：子开关开不越过关闭的主开关（主关 + 子开 ⇒ 关）', () => {
    expect(isListStatusQuickActionEnabled({
      userExperience: { enableListEnhancement: false },
      listEnhancement: { enableStatusQuickAction: true },
    })).toBe(false);
  });

  it('状态快捷标识：主开 + 子开才开，缺子键或子关都为关', () => {
    expect(isListStatusQuickActionEnabled({
      userExperience: { enableListEnhancement: true },
      listEnhancement: { enableStatusQuickAction: true },
    })).toBe(true);
    expect(isListStatusQuickActionEnabled({
      userExperience: { enableListEnhancement: true },
      listEnhancement: {},
    })).toBe(false);
    expect(isListStatusQuickActionEnabled({
      userExperience: { enableListEnhancement: true },
      listEnhancement: { enableStatusQuickAction: false },
    })).toBe(false);
  });

  it('收藏快捷按钮：同一条压制形状（主关 + 子开 ⇒ 关）', () => {
    expect(isListFavoriteQuickActionEnabled({
      userExperience: { enableListEnhancement: false },
      listEnhancement: { enableListFavoriteQuickAction: true },
    })).toBe(false);
    expect(isListFavoriteQuickActionEnabled({
      userExperience: { enableListEnhancement: true },
      listEnhancement: { enableListFavoriteQuickAction: true },
    })).toBe(true);
  });

  it('跨站卡片形状：主开关（域节 enabled）关或缺键都不出快捷按钮', () => {
    expect(isMovieCardStatusQuickActionEnabled({ enabled: false, enableStatusQuickAction: true })).toBe(false);
    expect(isMovieCardStatusQuickActionEnabled({ enableStatusQuickAction: true })).toBe(false);
    expect(isMovieCardStatusQuickActionEnabled({ enabled: true, enableStatusQuickAction: true })).toBe(true);
    expect(isMovieCardStatusQuickActionEnabled({ enabled: true, enableStatusQuickAction: false })).toBe(false);
  });
});
