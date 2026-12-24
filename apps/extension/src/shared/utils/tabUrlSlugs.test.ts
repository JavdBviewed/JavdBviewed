/**
 * @file tabUrlSlugs.test.ts
 * @description 地址栏锚点表：双向完整、旧锚点归一、认不出原样返回
 * @module shared/utils
 */
import { describe, expect, it } from 'vitest';

import { DASHBOARD_TAB_CONTENT_IDS } from '../../dashboard/tabs/tabContentIds';
import {
  LEGACY_TAB_SLUG_ALIASES,
  SLUG_TO_TAB_ID,
  TAB_ID_TO_SLUG,
  canonicalTabHash,
  fromTabSlug,
  toTabSlug,
} from './tabUrlSlugs';

describe('地址栏锚点表', () => {
  it('每个页面容器 id 都有锚点，一张不多一张不少', () => {
    expect(Object.keys(TAB_ID_TO_SLUG).sort()).toEqual([...DASHBOARD_TAB_CONTENT_IDS].sort());
  });

  it('锚点不重复，且不带分区前缀时也不和别人撞', () => {
    const slugs = Object.values(TAB_ID_TO_SLUG);
    expect(new Set(slugs).size).toBe(slugs.length);
  });

  it('双向表一一对应：id → 锚点 → id 回到原处', () => {
    for (const tabId of DASHBOARD_TAB_CONTENT_IDS) {
      const slug = toTabSlug(tabId);
      expect(SLUG_TO_TAB_ID[slug]).toBe(tabId);
      expect(fromTabSlug(slug)).toBe(tabId);
    }
  });

  it('反向表没有多出来的键，锚点数与 id 数相等', () => {
    expect(Object.keys(SLUG_TO_TAB_ID).sort()).toEqual(Object.values(TAB_ID_TO_SLUG).sort());
  });

  it('旧锚点一律折到新锚点，且旧锚点就是改造前的 tabId', () => {
    expect(Object.keys(LEGACY_TAB_SLUG_ALIASES).length).toBeGreaterThan(0);
    for (const [legacy, canonical] of Object.entries(LEGACY_TAB_SLUG_ALIASES)) {
      // 旧锚点必须还在 id 表里（改造前地址写的正是 tabId），否则这条别名是死的
      expect(Object.prototype.hasOwnProperty.call(TAB_ID_TO_SLUG, legacy)).toBe(true);
      expect(canonical).toBe(TAB_ID_TO_SLUG[legacy as keyof typeof TAB_ID_TO_SLUG]);
      expect(fromTabSlug(legacy)).toBe(SLUG_TO_TAB_ID[canonical]);
      expect(canonicalTabHash(`#${legacy}`)).toBe(`#${canonical}`);
    }
  });

  it('用户点名的那条：#tab-sync 折到任务与备份下的数据同步', () => {
    expect(toTabSlug('tab-sync')).toBe('tab-tasks-sync');
    expect(fromTabSlug('tab-sync')).toBe('tab-sync');
    expect(canonicalTabHash('#tab-sync')).toBe('#tab-tasks-sync');
  });

  it('认不出的锚点原样返回，不抛也不改成别的页', () => {
    expect(toTabSlug('tab-not-a-page')).toBe('tab-not-a-page');
    expect(fromTabSlug('tab-not-a-page')).toBe('tab-not-a-page');
    expect(canonicalTabHash('#tab-not-a-page/x')).toBe('#tab-not-a-page/x');
    expect(canonicalTabHash('')).toBe('');
    expect(canonicalTabHash('#')).toBe('');
  });

  it('改写只动第一节，子路径原样留在后面', () => {
    expect(canonicalTabHash('#tab-sync/115')).toBe('#tab-tasks-sync/115');
    expect(canonicalTabHash('#tab-lists/sites/local%2F%E4%BD%9C%E5%93%81')).toBe('#tab-info-lists/sites/local%2F%E4%BD%9C%E5%93%81');
    expect(canonicalTabHash('#tab-settings/drive-settings/115')).toBe('#tab-settings/drive-settings/115');
    // 新锚点自己再改写一次不变（幂等）
    expect(canonicalTabHash('#tab-tasks-sync/115')).toBe('#tab-tasks-sync/115');
  });

  it('保留日志中心等深链的查询参数', () => {
    expect(canonicalTabHash('#tab-logs?category=SYNC&query=%E5%90%8C%E6%AD%A5')).toBe(
      '#tab-reports-logs?category=SYNC&query=%E5%90%8C%E6%AD%A5',
    );
    expect(canonicalTabHash('#tab-reports-logs?query=abc')).toBe('#tab-reports-logs?query=abc');
  });
});
