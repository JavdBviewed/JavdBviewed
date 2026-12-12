/**
 * @file settingsRouteAliases.test.ts
 * @description 设置子页旧路由 id 归一化纯函数测试（2026-10-03 IA 合并/改名线）
 * @module apps/dashboard/pages/settings/shared
 */
import { describe, expect, it } from 'vitest';
import {
  LEGACY_SETTINGS_SUBSECTION_ALIASES,
  normalizeSettingsSubPath,
  normalizeSettingsSubSectionId,
} from './settingsRouteAliases';

describe('legacy settings route aliases', () => {
  it('maps the retired route ids to their surviving pages', () => {
    // 全局操作并入高级配置；emby-settings 改名 media-library-settings
    expect(normalizeSettingsSubSectionId('global-actions')).toBe('advanced-settings');
    expect(normalizeSettingsSubSectionId('emby-settings')).toBe('media-library-settings');
    expect(normalizeSettingsSubSectionId('drive115-settings')).toBe('drive-settings');
    // 12-13：同一页被两个 id 指着的两组，canonical 分别是 update-settings / log-settings
    expect(normalizeSettingsSubSectionId('about-settings')).toBe('update-settings');
    expect(normalizeSettingsSubSectionId('logging-settings')).toBe('log-settings');
  });

  it('keeps the alias table to the retired ids', () => {
    expect(Object.keys(LEGACY_SETTINGS_SUBSECTION_ALIASES).sort()).toEqual([
      'about-settings',
      'drive115-settings',
      'emby-settings',
      'global-actions',
      'logging-settings',
    ]);
  });

  it('leaves surviving ids and the display-settings special case untouched', () => {
    // display-settings 走 mount 层自身的整页迁移分支（带子标签目标），不入本表
    for (const id of [
      'advanced-settings',
      'media-library-settings',
      'enhancement-settings',
      'display-settings',
    ]) {
      expect(normalizeSettingsSubSectionId(id), id).toBe(id);
    }
  });

  it('两个重复 id 归一后都落在 React 全页名单里的那个 id 上', () => {
    // about-settings 只是旧 partial 的 panelId，update-settings 才是 React 全页；
    // 归一之后两个旧 id 不会再绕到遗留壳，也不会复活同名按钮。
    expect(normalizeSettingsSubPath('about-settings')).toBe('update-settings');
    expect(normalizeSettingsSubPath('logging-settings')).toBe('log-settings');
    // 已经有标题表条目的旧 id 仍能解析出页面名（存量 lastPage 记录用）
    expect(normalizeSettingsSubSectionId('about-settings/sub')).toBe('about-settings/sub');
  });

  it('tolerates missing values like the React full-page predicate does', () => {
    expect(normalizeSettingsSubSectionId(undefined)).toBe('');
    expect(normalizeSettingsSubSectionId(null)).toBe('');
    expect(normalizeSettingsSubSectionId('')).toBe('');
  });

  it('trims surrounding whitespace before lookup', () => {
    expect(normalizeSettingsSubSectionId('  emby-settings  ')).toBe('media-library-settings');
  });

  it('normalizes the retired drive hash without dropping the selected tab', () => {
    expect(normalizeSettingsSubPath('drive115-settings')).toBe('drive-settings/115');
    expect(normalizeSettingsSubPath('drive115-settings/115')).toBe('drive-settings/115');
    expect(normalizeSettingsSubPath('drive115-settings/openlist')).toBe('drive-settings/openlist');
    expect(normalizeSettingsSubPath('drive-settings')).toBe('drive-settings/115');
    expect(normalizeSettingsSubPath('drive-settings/openlist')).toBe('drive-settings/openlist');
    expect(normalizeSettingsSubPath('emby-settings')).toBe('media-library-settings');
    expect(normalizeSettingsSubPath('enhancement-settings/list')).toBe('enhancement-settings/list');
  });
});
