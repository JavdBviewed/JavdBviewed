/** @file nativeMagnetResults.ts @description 适配器原生磁链进入可操作UI的共同边界 @module features/magnets */
import type { MagnetResult } from '../domain/types';
export function normalizeNativeMagnetResults(results: MagnetResult[]): MagnetResult[] {
  const seen = new Set<string>();
  return results.filter(result => {
    if (!/^magnet:\?/i.test(result.magnet)) return false;
    try {
      const values = new URL(result.magnet).searchParams.getAll('xt');
      if (values.length !== 1 || !/^urn:btih:(?:[a-f\d]{40}|[a-z2-7]{32})$/i.test(values[0])) return false;
      const identity = values[0].toLowerCase();
      if (seen.has(identity)) return false;
      seen.add(identity); return true;
    } catch { return false; }
  });
}
