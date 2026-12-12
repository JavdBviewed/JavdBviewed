/**
 * @file model.test.ts
 * @description 上次页面模型单元测试
 * @module dashboard/lastPage
 */
import { describe, expect, it } from 'vitest';
import {
  buildLastPageRecord,
  normalizeDashboardHash,
  parseLastPageRecord,
  resolveLastPageTitle,
  shouldShowLastPageResume,
} from './model';

describe('dashboard last page model', () => {
  it('normalizes empty hash to default home', () => {
    expect(normalizeDashboardHash('')).toBe('#tab-home');
    expect(normalizeDashboardHash('#')).toBe('#tab-home');
    expect(normalizeDashboardHash('tab-new-works')).toBe('#tab-info-new-works');
  });

  it('resolves readable titles for nav and settings subpages', () => {
    expect(resolveLastPageTitle('#tab-new-works')).toBe('信息库 · 新作品');
    expect(resolveLastPageTitle('#tab-settings/drive-settings/115')).toBe('设置 · 网盘设置 · 115');
    expect(resolveLastPageTitle('#tab-settings/drive-settings/openlist')).toBe('设置 · 网盘设置 · OpenList');
    expect(normalizeDashboardHash('#tab-settings/drive115-settings')).toBe('#tab-settings/drive-settings/115');
    expect(normalizeDashboardHash('#tab-settings/drive115-settings/openlist')).toBe('#tab-settings/drive-settings/openlist');
    expect(shouldShowLastPageResume(buildLastPageRecord('#tab-settings/drive115-settings/openlist'), '#tab-settings/drive-settings/openlist')).toBe(false);
    // 媒体库为单入口；旧 hash 子路径（如 jellyfin）规范化后仍解析为「媒体库」
    expect(resolveLastPageTitle('#tab-media')).toBe('媒体库 · 媒体库');
    expect(resolveLastPageTitle('#tab-media/jellyfin')).toBe('媒体库 · 媒体库');
    expect(resolveLastPageTitle('#tab-home')).toBe('首页总览');
  });

  it('only shows resume prompt when last page differs from current', () => {
    const record = buildLastPageRecord('#tab-new-works', 1);
    expect(shouldShowLastPageResume(record, '#tab-home')).toBe(true);
    expect(shouldShowLastPageResume(record, '#tab-new-works')).toBe(false);
    expect(shouldShowLastPageResume(null, '#tab-home')).toBe(false);
  });

  it('parses stored records and rebuilds title when missing', () => {
    expect(parseLastPageRecord({ hash: 'tab-actors' })?.title).toBe('信息库 · 演员库');
    expect(parseLastPageRecord({ foo: 1 })).toBeNull();
    expect(parseLastPageRecord(null)).toBeNull();
  });

  // 12-13 锚点改名：存量记录里存的是改造前的地址（= 当时的 tabId）。
  // 读的时候统一归一成新锚点，下一次写入落盘的就是新地址，不需要单独跑一次迁移脚本。
  it('存量记录的旧锚点读出即归一，标题照旧认得出', () => {
    const migrated = parseLastPageRecord({ hash: '#tab-sync', title: '任务与备份 · 数据同步', updatedAt: 1 });
    expect(migrated?.hash).toBe('#tab-tasks-sync');
    expect(migrated?.title).toBe('任务与备份 · 数据同步');
    expect(parseLastPageRecord({ hash: '#tab-drive115-tasks/openlist' })?.hash).toBe('#tab-tasks-115/openlist');
    expect(parseLastPageRecord({ hash: '#tab-lists/sites/local%2Fa' })?.hash).toBe('#tab-info-lists/sites/local%2Fa');
    // 新旧写法是同一页：不该因为改名就冒出一个「继续上次页面」的气泡。
    expect(shouldShowLastPageResume({ hash: '#tab-sync', title: '', updatedAt: 1 }, '#tab-tasks-sync')).toBe(false);
  });
});
