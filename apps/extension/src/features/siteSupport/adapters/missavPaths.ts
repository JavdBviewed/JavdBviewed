/**
 * @file missavPaths.ts
 * @description MissAV 路径形态单一口径：locale/dmNN 镜像前缀均为可选白名单段，番号 slug 提取、保留词与形态校验共用一份实现
 * @module features/siteSupport
 *
 * 背景（2026-11-17 locale 无关化）：MissAV 支持多语言（/cn/、/ja/、/en/ 等），且主站默认形态不带 locale 段；
 * 证据为 2026-10-31 存档（.trellis/tasks/archive/2026-10/10-31-ext-missav-multi-version/evidence/）：
 * 详情主形态 https://missav.ws/fthtd-243/（finalUrl 带尾斜杠、canonical 无）、收藏 /saved、首页 /dmNN?keyword=…（HTTP200）。
 * （2026-11-20 复勘修正：finalUrl 现与 canonical 同为无尾斜杠形态，2026-10-31 存档描述已过时；
 *   正则同时容忍两种形态，行为无需变化，见 11-20-cloud-2-0-plan/research/2026-11-20-missav-recon.md §6#4。）
 * 因此任何页型路径都不得要求 locale 段；locale 一律写成整段可选组 `(?:(?:${missavLocales})/)?`——
 * 禁止裸 [a-z]{2} 泛匹配（防与番号/厂牌段误撞），且 alternation 必须被外层 `(?:.../)?` 包裹，否则整式退化（WP-C 2026-11-16 教训）。
 * dmNN 镜像前缀位于 locale 之前（存档只见 /dm817/cn/，无 /cn/dm817 反序形态）。
 * locale 白名单以存档 footer 语言菜单 12 枚为准（cn,en,ja,ko,ms,th,de,fr,vi,id,fil,pt）；站点后续新增语言需补白名单（待真机补全）。
 * 番号 slug 必须含 `-`/`.`/`_` 分隔符：存档详情页折叠菜单显示 `/dmNN/<裸词>`（/dm63/madou、/dm597/fc2、/dm37/1pondo 等）
 * 是厂牌/分类列表页，不带该约束则 locale 放开后整排厂牌菜单会被误判为详情页（带 locale 形态今日同样误判，一并收紧）。
 */

export const missavLocales = 'cn|en|ja|ko|ms|th|de|fr|vi|id|fil|pt';

export const missavReserved = new Set(['undefined', 'null', 'saved', 'saved-actresses', 'login', 'logout', 'register', 'search', 'actresses', 'actors', 'genres', 'makers', 'series', 'new', 'new-release', 'today-hot', 'weekly-hot', 'monthly-hot', 'uncensored', 'uncensored-leak', 'chinese-subtitle', 'dmca', 'contact', 'faq', 'terms', 'privacy']);

// home 四形态：`/` | `/locale(/)` | `/dmNN(/)` | `/dmNN/locale(/)`；`/dm339` 无斜杠裸域是存档首页主形态（?keyword 由 classify 的 search 拦截另行处理）。
export const missavHomePath = new RegExp(`^/(?:(?:dm[0-9]+/(?:${missavLocales})?|dm[0-9]+|${missavLocales})/?|)$`);
export const missavSavedPath = new RegExp(`^/(?:dm[0-9]+/)?(?:(?:${missavLocales})/)?saved/?$`);
export const missavMoviePath = new RegExp(`^/(?:dm[0-9]+/)?(?:(?:${missavLocales})/)?([a-z0-9][a-z0-9._-]{0,511})/?$`);

/** 从 pathname 提取番号 slug：locale/dmNN 形态不参与身份（缓存键/去重键同源）；保留词与厂牌/分类裸词单段返回 null。 */
export function extractMissavMovieSlug(pathname: string): string | null {
  const match = missavMoviePath.exec(pathname);
  if (!match || missavReserved.has(match[1])) return null;
  return /[-._]/.test(match[1]) ? match[1] : null;
}
