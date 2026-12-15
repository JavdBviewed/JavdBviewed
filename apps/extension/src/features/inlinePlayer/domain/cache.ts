/**
 * @file cache.ts
 * @description 页内播放结果的内存缓存：成功 180s / 失败 15s（照搬 javbuddy 口径）
 * @module features/inlinePlayer
 */
import type { InlinePlayResolveResult } from './types';

export const INLINE_CACHE_SUCCESS_TTL_MS = 180_000;
export const INLINE_CACHE_FAILURE_TTL_MS = 15_000;

interface CacheEntry {
  ts: number;
  result: InlinePlayResolveResult;
}

export function inlineCacheKey(code: string, title?: string): string {
  const c = String(code || '').trim().toUpperCase();
  const t = String(title || '').slice(0, 40);
  return `${c}|${t}`;
}

export class InlinePlayCache {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly now: () => number;

  constructor(now: () => number = () => Date.now()) {
    this.now = now;
  }

  get(key: string): InlinePlayResolveResult | null {
    const hit = this.entries.get(key);
    if (!hit) return null;
    const ttl = hit.result.status === 'ok' ? INLINE_CACHE_SUCCESS_TTL_MS : INLINE_CACHE_FAILURE_TTL_MS;
    if (this.now() - hit.ts >= ttl) {
      this.entries.delete(key);
      return null;
    }
    return hit.result;
  }

  set(key: string, result: InlinePlayResolveResult): void {
    this.entries.set(key, { ts: this.now(), result });
  }

  delete(key: string): void {
    this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }
}

/** 全局内存缓存（同页内跨入口共享） */
export const inlinePlayCache = new InlinePlayCache();
