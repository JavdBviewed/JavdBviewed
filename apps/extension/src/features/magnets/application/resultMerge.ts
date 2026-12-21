/**
 * @file resultMerge.ts
 * @description resultMerge
 * @module features/magnets
 */
import type { MagnetResult } from '../domain/types';
import { siteDisplayName } from '../../../shared/siteIdentity';

export function extractMagnetHash(magnet: string): string {
  // btih 兼容 32 位（SoKitty/BTSearch 可能出现）与 40 位十六进制
  const match = magnet.match(/xt=urn:btih:([a-fA-F0-9]{32,40})(?![a-fA-F0-9])/);
  return match ? match[1].toLowerCase() : magnet;
}

// 磁力来源的规范显示标签。键是内部数据标签（小写），值走站点身份唯一出口；
// 只有磁力专属来源（非名册站点）在这里保自己的功能命名。
const CANONICAL_SOURCE_LABELS: Record<string, string> = {
  javdb: siteDisplayName('javdb'),
  sukebei: 'Sukebei',
  btdig: 'BTdig',
  btsow: 'BTSOW',
  torrentz2: 'Torrentz2',
  javbus: siteDisplayName('javbus'),
  u9a9: 'U9A9',
  sokitty: 'SoKitty',
  btsearch: 'BTSearch',
};

function getSourceKey(source: string): string {
  return source.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function splitSourceLabel(source: string): string[] {
  return source
    .split(/\s*\/\s*/)
    .map(part => part.trim())
    .filter(Boolean);
}

export function getResultSources(result: MagnetResult): string[] {
  const labels = [
    ...(Array.isArray(result.sources) ? result.sources : []),
    result.source,
  ];
  const seen = new Set<string>();
  const sources: string[] = [];

  labels.flatMap(label => splitSourceLabel(String(label || ''))).forEach((label) => {
    const key = getSourceKey(label);
    if (!key || seen.has(key)) return;
    seen.add(key);
    sources.push(CANONICAL_SOURCE_LABELS[key] || label);
  });

  return sources;
}

function mergeSourceLabels(existing: MagnetResult, incoming: MagnetResult): string[] {
  return Array.from(new Set([...getResultSources(existing), ...getResultSources(incoming)].filter(Boolean)));
}

/**
 * 去重键：磁力条目按 btih 哈希；仅 ed2k 条目按 ed2k 链接；两者皆无返回空串（不参与合并）。
 */
export function getMagnetDedupeKey(result: MagnetResult): string {
  const magnet = String(result.magnet || '').trim();
  if (magnet) return `magnet:${extractMagnetHash(magnet)}`;
  const ed2k = String(result.ed2k || '').trim();
  if (ed2k) return `ed2k:${ed2k.toLowerCase()}`;
  return '';
}

export function appendMagnetResults(target: MagnetResult[], results: MagnetResult[]): number {
  results.forEach((result) => {
    const key = getMagnetDedupeKey(result);
    const existingIndex = key
      ? target.findIndex(item => getMagnetDedupeKey(item) === key)
      : -1;
    if (existingIndex >= 0) {
      const sources = mergeSourceLabels(target[existingIndex], result);
      target[existingIndex] = {
        ...target[existingIndex],
        ...result,
        source: sources.join(' / '),
        sources,
      };
      return;
    }
    const sources = getResultSources(result);
    target.push({ ...result, source: sources.join(' / '), sources });
  });
  return target.length;
}
