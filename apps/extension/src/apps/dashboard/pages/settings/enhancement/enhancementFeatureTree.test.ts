/**
 * V4 功能树注册表与锚点工具单测（Batch A / P2，TDD 先红后绿）。
 * 覆盖：50 节点注册完整性（含列表增强总闸、页内播放）、slug 唯一与格式、title 与 META 对账、
 * #enh-<slug> / #orchestrator 锚点解析、优先级中文胶囊映射。
 */
import { describe, expect, it } from 'vitest';
import {
  ENHANCEMENT_FEATURE_TREE,
  ENHANCEMENT_FEATURE_TITLES,
  encodeFeatureHash,
  findFeatureNodeByTitle,
  findFeatureNodeBySlug,
  getFeaturePriorityBadge,
  ORCH_ANCHOR_HASH,
  parseEnhancementHash,
  toDashboardHash,
} from './enhancementFeatureTree';

describe('enhancementFeatureTree 注册表', () => {
  it('注册 50 张卡（含列表增强总闸、页内播放、跨线路登录态与内置升格 9 卡），title 全表与现场卡一致', () => {
    expect(ENHANCEMENT_FEATURE_TREE).toHaveLength(50);
    expect(new Set(ENHANCEMENT_FEATURE_TITLES).size).toBe(50);
    const crossline = ENHANCEMENT_FEATURE_TREE.find((n) => n.title === '跨线路登录态');
    expect(crossline).toMatchObject({ tabId: 'other', switchMode: 'external', masterKey: null });
  });

  it('slug 唯一且为 kebab-case', () => {
    const slugs = ENHANCEMENT_FEATURE_TREE.map((n) => n.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    slugs.forEach((slug) => {
      expect(slug).toMatch(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/);
    });
  });

  it('「orchestrator」与「tab-settings」是保留字，不得作为 slug', () => {
    expect(ENHANCEMENT_FEATURE_TREE.map((n) => n.slug)).not.toContain('orchestrator');
    expect(ENHANCEMENT_FEATURE_TREE.map((n) => n.slug)).not.toContain('tab-settings');
  });

  it('每节点有 tabId 分组、masterKey 或显式 switchMode', () => {
    ENHANCEMENT_FEATURE_TREE.forEach((node) => {
      expect(['list', 'video', 'actor', 'other']).toContain(node.tabId);
      // 'disabled' = 功能整体停用档（站点外观包 12-02 停用启用），形态仍由渲染层单点判定
      expect(['toggle', 'alwaysOn', 'none', 'external', 'disabled']).toContain(node.switchMode);
      if (node.switchMode === 'toggle') expect(typeof node.masterKey).toBe('string');
    });
  });

  it('Emby/Jellyfin 入库显示位于列表页分组、资源标签之后、列表增强总闸之前', () => {
    const titles = ENHANCEMENT_FEATURE_TREE.filter((n) => n.tabId === 'list').map((n) => n.title);
    const idx = titles.indexOf('Emby/Jellyfin 入库显示');
    expect(idx).toBeGreaterThan(titles.indexOf('资源标签'));
    expect(idx).toBeLessThan(titles.indexOf('列表增强总闸'));
    const node = findFeatureNodeByTitle('Emby/Jellyfin 入库显示');
    expect(node).toMatchObject({
      slug: 'emby-library-display',
      tabId: 'list',
      masterKey: 'enableEmbyLibraryDisplay',
      switchMode: 'toggle',
    });
  });

  it('高清封面为恒开遗留特例（alwaysOn，无行内开关目标）', () => {
    const node = findFeatureNodeByTitle('高清封面');
    expect(node?.switchMode).toBe('alwaysOn');
  });

  it('「列表显示控制」卡头恒开 ⇒ 树行 alwaysOn（11-20-tree-forced-toggle 用户报障修复）', () => {
    const node = findFeatureNodeBySlug('list-display-control');
    expect(node?.switchMode, '卡首行 enableListDisplayControl 为 disabled 恒开断言，树不得再登记可滑 toggle').toBe('alwaysOn');
    // 旧语义负锁：曾经 toggle 实际翻的是子选项 enableContainerExpansion（名实不符），不得回潮
    expect(node?.switchMode).not.toBe('toggle');
    // masterKey 保留仅服务变更日志字段归属（tree 行 alwaysOn 后不消费），真实存储名不得漂移
    expect(node?.masterKey).toBe('enableContainerExpansion');
  });

  it('findFeatureNodeBySlug / findFeatureNodeByTitle 正反查询一致', () => {
    const node = findFeatureNodeBySlug('content-filter');
    expect(node?.title).toBe('内容过滤');
    expect(findFeatureNodeByTitle('内容过滤')?.slug).toBe('content-filter');
    expect(findFeatureNodeBySlug('no-such-slug')).toBeUndefined();
  });
});

describe('#enh- 锚点解析与编码', () => {
  it('解析调度中心锚点', () => {
    expect(parseEnhancementHash(ORCH_ANCHOR_HASH)).toEqual({ view: 'orchestrator' });
    expect(parseEnhancementHash('#orchestrator?x=1')).toEqual({ view: 'orchestrator' });
  });

  it('解析卡片锚点并校验 slug 存在性', () => {
    expect(parseEnhancementHash('#enh-content-filter')).toEqual({ view: 'cards', slug: 'content-filter' });
    // 未知 slug：降级为 cards 视图无选中（深链打错不误跳）
    expect(parseEnhancementHash('#enh-nope-not-here')).toEqual({ view: 'cards', slug: null });
  });

  it('非本页锚点返回 null（调用方保持原逻辑）', () => {
    expect(parseEnhancementHash('#tab-settings/enhancement-settings')).toBeNull();
    expect(parseEnhancementHash('')).toBeNull();
    expect(parseEnhancementHash('#enh-')).toBeNull();
  });

  it('encode 与 parse 往返一致', () => {
    ENHANCEMENT_FEATURE_TREE.forEach((node) => {
      expect(parseEnhancementHash(encodeFeatureHash(node.slug))).toEqual({ view: 'cards', slug: node.slug });
    });
  });

  it('兼容 dashboard 前缀多段 hash（全局导航要求 tab-settings 前缀，裸锚点会被弹回首页）', () => {
    expect(parseEnhancementHash('#tab-settings/enhancement-settings/enh-content-filter')).toEqual({ view: 'cards', slug: 'content-filter' });
    expect(parseEnhancementHash('#tab-settings/enhancement-settings/orchestrator')).toEqual({ view: 'orchestrator' });
    expect(parseEnhancementHash('#tab-settings/enhancement-settings/enh-nope')).toEqual({ view: 'cards', slug: null });
    // 普通子页签第三段不受影响
    expect(parseEnhancementHash('#tab-settings/enhancement-settings/list')).toBeNull();
  });

  it('toDashboardHash 给裸锚点补 dashboard 前缀，普通 hash 原样返回', () => {
    expect(toDashboardHash('#enh-content-filter')).toBe('#tab-settings/enhancement-settings/enh-content-filter');
    expect(toDashboardHash('#orchestrator')).toBe('#tab-settings/enhancement-settings/orchestrator');
    expect(toDashboardHash('#tab-settings/enhancement-settings')).toBe('#tab-settings/enhancement-settings');
  });
});

describe('优先级中文胶囊（接真 getListCardPriority）', () => {
  it('list 卡有映射：内容过滤 idle→空闲，点击增强 high→即时', () => {
    expect(getFeaturePriorityBadge('内容过滤')).toMatchObject({ text: '空闲' });
    expect(getFeaturePriorityBadge('点击增强')).toMatchObject({ text: '即时' });
  });

  it('无任务映射的卡不显胶囊（low 不显语义=无映射不显）', () => {
    expect(getFeaturePriorityBadge('高清封面')).toBeNull();
    expect(getFeaturePriorityBadge('磁力资源搜索')).toBeNull();
  });

  it('胶囊带 tooltip 说明调度来源', () => {
    const badge = getFeaturePriorityBadge('内容过滤');
    expect(badge?.tooltip).toContain('调度');
  });
});
