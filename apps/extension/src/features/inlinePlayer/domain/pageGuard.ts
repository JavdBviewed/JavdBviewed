/**
 * @file pageGuard.ts
 * @description 源站页面身份守卫（防错片），移植自 javbuddy `jbPageCodeOk`：
 *              有 canonical/og:url 时只认「路径段 == 番号」，搜索/列表型路径段一律判否；
 *              无身份信息时 strict 模式判否（宁可换源，也不放行错片）。
 * @module features/inlinePlayer
 */

function normalize(value: string): string {
  return String(value || '').toLowerCase().replace(/[-_\s]/g, '');
}

const LISTING_SEGMENTS = /^(search|searches|q|list|genre|genres|tag|tags|series|director|maker|makers|label)$/;

export function pageCodeOk(html: string, code: string, strict: boolean): boolean {
  try {
    const raw = String(code || '');
    if (!raw) return true;
    const text = String(html || '');
    let urlStr = '';
    let title = '';

    const canonical = text.match(/<link[^>]+rel="canonical"[^>]*>/i);
    if (canonical) {
      const href = canonical[0].match(/href="([^"]+)"/i);
      if (href) urlStr = href[1];
    }
    if (!urlStr) {
      const og = text.match(/<meta[^>]+property="og:url"[^>]+content="([^"]+)"/i);
      if (og) urlStr = og[1];
    }
    const titleMatch = text.match(/<title>([\s\S]{0,200}?)<\/title>/i);
    if (titleMatch) title = titleMatch[1];

    if (/^FC2/i.test(raw)) {
      const want = (raw.toUpperCase().match(/\d+/g) || []).join('');
      const source = urlStr || title;
      const page = (source.toUpperCase().match(/\d+/g) || []).join('');
      return Boolean(want) && page.indexOf(want) !== -1;
    }

    if (urlStr) {
      try {
        const url = new URL(urlStr, 'https://x.invalid');
        const want = normalize(raw);
        const segments = url.pathname.split('/').map((s) => normalize(s)).filter(Boolean);
        if (segments.some((s) => LISTING_SEGMENTS.test(s))) return false;
        return segments.some((s) => s === want);
      } catch {
        /* URL 解析失败退回标题判定 */
      }
    }
    if (title) {
      if (/検索|搜索|search|results|一覧|videos? found/i.test(title)) return false;
      return normalize(title).indexOf(normalize(raw)) === 0;
    }
    return !strict;
  } catch {
    return true;
  }
}
