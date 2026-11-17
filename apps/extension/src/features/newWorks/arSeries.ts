/**
 * @file arSeries.ts
 * @description 「不追踪 AR」判定唯一入口——云侧 JavdBviewed-Cloud f0a340b
 * internal/newworkscan/filters.go matchARSeries 口径逐字移植（11-17 取证修复），
 * collector.ts 两处过滤链（applyGlobalFilters / applyGlobalFiltersWithStats）共用。
 *
 * 旧口径 /\bAR\b/ 大小写敏感且要求两侧词边界，漏杀国产无码站方标题的
 * AR260612 / ar-0923 / AR_012 / 99AR 021 / ＡＲ１２３４ / 2-AR-123 等形态。
 * 新口径两支（与云侧逐支对齐）：
 *  1. `\bAR\b`：独立大写 AR 词，保留旧语义（兼容 "AAA-123 AR uncensored" 类英文标注）；
 *  2. `(?:^|[^0-9A-Za-z])(?:[0-9０-９]{1,3}[-–—_－ ]?)?(?:[Aa][Rr]|ＡＲ|Ａｒ|ａＲ|ａｒ)[-–—_－ ]?[0-9０-９]{2,}`：
 *     AR/ar/全角 紧邻 ≥2 位数字（半/全角）。前界=非字母数字或行首，
 *     防 ZMAR-171 / START-636 / MARX-032 / Chiar-123 误杀；
 *     允许 ≤3 位数字前缀段（2-AR-123 / 99AR 021 杀；≥4 位视为长数字串粘连不杀，
 *     1234AR-56 保留）；分隔符含 - – — _ － 空格；
 *     分隔符不含字母，"some ar film 2026" 类小写远端数字不误杀。
 *
 * JS 移植注意（保持与 Go 语义零差异）：
 *  - 不加 `u` 标志：JS `\b` 需维持 ASCII 词字符集 [0-9A-Za-z_]，与 Go regexp
 *    的 ASCII `\b` 一致（加 u 后 ＡＲ 等全角不改变 \b，但半角数字类一致路径
 *    依赖 ASCII 语义，保守禁止 unicode 模式）；
 *  - 不加 `g` 标志：`.test()` 无 lastIndex 状态，纯函数可安全复用；
 *  - 判定面=标题字符串，与云侧 applyLocalFilters 仅对 Work.Title 判定同口径
 *    （拓展端番号载体同为标题原文，DOM 不清洗形态）。
 *
 * 夹具与云仓 internal/newworkscan/filters_ar_test.go 同源，改口径必须两仓对照。
 * @module features/newWorks
 */

/** 云侧 arSeriesPattern 两支合一（逐字符移植自 filters.go，勿单独改动）。 */
const AR_SERIES_PATTERN =
  /\bAR\b|(?:^|[^0-9A-Za-z])(?:[0-9０-９]{1,3}[-–—_－ ]?)?(?:[Aa][Rr]|ＡＲ|Ａｒ|ａＲ|ａｒ)[-–—_－ ]?[0-9０-９]{2,}/;

/**
 * 判定标题是否命中国产无码 AR 系列形态。
 * 非字符串/空串一律 false（对齐 Go 空串不匹配）。
 */
export function matchARSeries(title: string): boolean {
  if (typeof title !== 'string' || title === '') return false;
  return AR_SERIES_PATTERN.test(title);
}
