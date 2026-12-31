/**
 * @file magnetFusionModel.ts
 * @description 磁链区融合定稿（#61）的纯数据逻辑：分组、搜索、来源/字幕筛选、勾选键与文件数解析
 * @module features/magnets
 */
import { getResultSources } from './resultMerge';
import { sortMagnetResultsByMode } from './resultSort';
import { isHighQualityMagnet } from '../domain/highQualityMagnet';
import type { MagnetResult, MagnetSortMode } from '../domain/types';

export type MagnetGroupMode = 'none' | 'source' | 'quality';

export interface MagnetFusionState {
  groupMode: MagnetGroupMode;
  sortMode: MagnetSortMode;
  subtitleOnly: boolean;
  /** 高质量过滤开关（页内视图偏好，出处 JAV-JHS；判定见 domain/highQualityMagnet） */
  highQualityOnly: boolean;
  query: string;
  sourceFilter: string;
  page: number;
}

export interface MagnetFusionGroup {
  key: string;
  label: string;
  items: MagnetResult[];
}

export interface MagnetFusionCounts {
  total: number;
  bySource: Array<{ source: string; count: number }>;
}

/** 从资源名里抽番号，作为跨翻页/排序/分组恢复勾选的稳定键（识别不出时退回资源名） */
export function extractMagnetCode(name: string): string {
  const text = String(name || '');
  const match = text.match(/(?:FC2[-_ ]?(?:PPV[-_ ]?)?\d{4,10}|[A-Z]{2,8}[-_ ]?\d{2,6})/i);
  return match ? match[0].replace(/[\s_]+/g, '-').toUpperCase() : '';
}

/** 勾选/恢复用的行标识：番号 + 完整资源名，既能跨重渲染保持同一行，又不会把同番号不同资源混在一起 */
export function getMagnetSelectionKey(result: MagnetResult): string {
  const code = extractMagnetCode(result.name);
  return `${code || 'N/A'}::${result.name}`;
}

export function normalizeMagnetGroupMode(value: unknown): MagnetGroupMode {
  return value === 'source' || value === 'quality' ? value : 'none';
}

/** 来源展示名：JavDB 原站 / Sukebei 聚合 / BTD 聚合，其余按来源原样 */
export function getSourceGroupLabel(source: string): string {
  const key = source.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (key === 'javdb') return 'JavDB 原站';
  if (key === 'sukebei') return 'Sukebei 聚合';
  if (key === 'btdig' || key === 'bt') return 'BTD 聚合';
  return source || '其他来源';
}

function qualityGroupKey(result: MagnetResult): { key: string; label: string } {
  const quality = String(result.quality || '').toUpperCase();
  if (/4K|2160/.test(quality) || /4K|2160P/i.test(result.name)) return { key: '4k', label: '4K' };
  if (/1080|FHD|高清|HD/.test(quality) || /1080P|FHD|\bHD\b/i.test(result.name)) {
    return { key: 'fhd', label: '1080p / 高清' };
  }
  if (/720/.test(quality) || /720P/i.test(result.name)) return { key: 'hd', label: '720p' };
  if (/480|SD/.test(quality)) return { key: 'sd', label: '480p 及以下' };
  return { key: 'unknown', label: '清晰度未知' };
}

/** 按媒体源筛选（匹配 result.source / result.sources 任一来源） */
export function filterBySource(results: MagnetResult[], sourceFilter: string): MagnetResult[] {
  if (!sourceFilter || sourceFilter === 'all') return results;
  const active = sourceFilter.toLowerCase().replace(/[^a-z0-9]/g, '');
  return results.filter((result) => getResultSources(result).some(
    (source) => source.toLowerCase().replace(/[^a-z0-9]/g, '') === active,
  ));
}

/** 搜索：空格分词，每个词都要命中标题 / 来源 / 清晰度 / 子字 / 大小之一（大小写不敏感） */
export function matchesMagnetQuery(result: MagnetResult, query: string): boolean {
  const tokens = String(query || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;
  const haystack = [
    result.name,
    result.source,
    result.sources?.join(' ') || '',
    result.quality || '',
    result.size || '',
    result.hasSubtitle ? '字幕 中字' : '',
  ].join(' ').toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

/** 筛选 + 排序后的完整结果列表 */
export function selectMagnetFusionResults(results: MagnetResult[], state: MagnetFusionState): MagnetResult[] {
  let next = filterBySource(results, state.sourceFilter);
  if (state.subtitleOnly) next = next.filter((result) => result.hasSubtitle);
  if (state.highQualityOnly) next = next.filter(isHighQualityMagnet);
  if (state.query.trim()) next = next.filter((result) => matchesMagnetQuery(result, state.query));
  return sortMagnetResultsByMode(next, state.sortMode);
}

/** 统计当前所有结果的来源分布（用于来源胶囊与无结果说明） */
export function getMagnetFusionCounts(results: MagnetResult[]): MagnetFusionCounts {
  const counts = new Map<string, number>();
  results.forEach((result) => {
    getResultSources(result).forEach((source) => {
      counts.set(source, (counts.get(source) || 0) + 1);
    });
  });
  const bySource = Array.from(counts.entries())
    .map(([source, count]) => ({ source, count }))
    .sort((a, b) => b.count - a.count || a.source.localeCompare(b.source));
  return { total: results.length, bySource };
}

const SOURCE_GROUP_ORDER = ['javdb', 'sukebei', 'btdig', 'bt', 'btsow', 'torrentz2', 'javbus'];
const QUALITY_GROUP_ORDER = ['4k', 'fhd', 'hd', 'sd', 'unknown'];

function groupOrder(groupMode: MagnetGroupMode, key: string): number {
  const order = groupMode === 'source' ? SOURCE_GROUP_ORDER : QUALITY_GROUP_ORDER;
  const index = order.indexOf(key);
  return index === -1 ? order.length : index;
}

/** 按来源或质量分组；保持传入结果的原顺序，空组不输出 */
export function groupMagnetFusionResults(results: MagnetResult[], groupMode: MagnetGroupMode): MagnetFusionGroup[] {
  if (groupMode === 'none') return [{ key: 'all', label: '', items: results }];
  const groups = new Map<string, MagnetFusionGroup>();
  results.forEach((result) => {
    if (groupMode === 'source') {
      const source = getResultSources(result)[0] || result.source || '其他来源';
      const key = source.toLowerCase().replace(/[^a-z0-9]/g, '') || 'other';
      const existing = groups.get(key);
      if (existing) existing.items.push(result);
      else groups.set(key, { key, label: getSourceGroupLabel(source), items: [result] });
      return;
    }
    const quality = qualityGroupKey(result);
    const existing = groups.get(quality.key);
    if (existing) existing.items.push(result);
    else groups.set(quality.key, { key: quality.key, label: quality.label, items: [result] });
  });
  return Array.from(groups.values()).sort(
    (a, b) => groupOrder(groupMode, a.key) - groupOrder(groupMode, b.key),
  );
}

/** 从 meta 文本里取文件数（含 64 个文件 / Files: 64 等口径） */
export function parseFileCount(text: string): number | undefined {
  const raw = String(text || '');
  const zh = raw.match(/(\d+)\s*个?\s*文件/);
  if (zh) return parseInt(zh[1], 10);
  const en = raw.match(/(?:files?|文件数?)\s*[:：]?\s*(\d+)/i);
  if (en) return parseInt(en[1], 10);
  const enReverse = raw.match(/(\d+)\s*files?/i);
  if (enReverse) return parseInt(enReverse[1], 10);
  return undefined;
}
