/**
 * @file crosslineHostShape.ts
 * @description 跨线路的 JavDB 主机名形态判定（单一事实源，页面与后台共用）
 * @module features/routeManagement
 */

/**
 * 主机形态：把 `.javdb.com` / `www.javdb575.com` 这类写法收敛成 `javdb.com` / `javdb575.com`。
 * 只认 `javdb` + 可选编号 + `.com`；真正的线路资格仍由已启用线路的交集决定，这里不做权限判断。
 */
export function crosslineMirrorHost(domain: string): string | null {
  const host = domain.toLowerCase().replace(/^\./, '').replace(/^www\./, '');
  return /^javdb(?:\d+)?\.com$/.test(host) ? host : null;
}
