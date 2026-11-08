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

/** 只读源站文字，后续增强节点不能反向进入资料候选。 */
export function sourceText(element: Element | null | undefined): string {
  if (!element) return '';
  const source = element.cloneNode(true) as Element;
  source.querySelectorAll('[data-javdb-extension-owned]').forEach(node => node.remove());
  return source.textContent?.trim() ?? '';
}

export function pageLocale(document: Document): string {
  const lang = document.documentElement.lang.trim();
  return /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(lang) ? lang : 'und';
}
