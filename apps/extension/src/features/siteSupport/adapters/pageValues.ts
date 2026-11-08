/**
 * @file pageValues.ts
 * @description 显式番号字段与页面资源 URL 的共同校验
 * @module features/siteSupport
 */
import { extractVideoCodesFromText, normalizeVideoCodeCandidate } from '../../../shared/utils/videoCodeExtractor';
import type { MovieSnapshot } from '../domain/types';

export function explicitCode(raw: string | undefined): MovieSnapshot['code'] {
  const text = raw?.trim();
  if (!text) return undefined;
  const candidates = extractVideoCodesFromText(text, { allowStandaloneFc2Number: false });
  if (candidates.length !== 1 || candidates[0].raw.replace(/\s/g, '') !== text.replace(/\s/g, '')) return undefined;
  const normalized = normalizeVideoCodeCandidate(text, { allowStandaloneFc2Number: false });
  return normalized ? { raw: text, normalized } : undefined;
}

export function safeHttpUrl(raw: string | null | undefined, origin: string): URL | null {
  if (!raw) return null;
  try {
    const url = new URL(raw, origin);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url : null;
  } catch { return null; }
}
