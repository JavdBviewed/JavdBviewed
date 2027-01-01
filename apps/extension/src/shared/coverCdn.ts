/**
 * @file coverCdn.ts
 * @description 封面 / 头像 CDN 的唯一出口：CDN 基址只在这里写一次，读取历史地址时统一归一到当前 CDN 主机。
 * @module shared
 *
 * 封面地址是采集时从页面 / 接口原样抓下来的绝对地址，源站换 CDN 子域后历史记录里的主机名会整批失效。
 * 口径：
 *  - 只换主机名，路径、查询串、哈希原样保留；
 *  - 非 jdbstatic 域、非 http(s)、空值、解析不了的值一律原样返回，由调用方兜底；
 *  - FC2 接口返回的老写法 `https://<任意主机>/rhe951l4q` 一并收进来（原各文件 updateImgServer 的等价实现）；
 *  - 由站点短 id 派生封面地址时，只有目录段取前 2 位小写，文件名保留 id 原样大小写。
 */

/** 封面 / 头像共用的 jdbstatic 根域（判定「属于该 CDN」的基准）。 */
export const COVER_CDN_DOMAIN = 'jdbstatic.com';

/** 当前生效的 CDN 基址：封面、头像与老地址替换都指向这里，改 CDN 只改这一行。 */
export const COVER_CDN_BASE = `https://c0.${COVER_CDN_DOMAIN}`;

/** 站点短 id 的形状：恰好 6 位 ASCII 字母数字，不含连字符（与 Cloud 派生封面同一口径）。 */
const SITE_SHORT_ID_PATTERN = /^[0-9A-Za-z]{6}$/;

/** 老接口地址里标记图片服务器的路径段：`https://<任意主机>/rhe951l4q`。 */
const LEGACY_IMAGE_SERVER_PATTERN = /https:\/\/.*?\/rhe951l4q/g;

/** 匹配 URL 开头的 `scheme://authority`，只替换这一段，后面的路径原样拼回。 */
const URL_ORIGIN_PATTERN = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?#]*/;

/**
 * 把主机属于 jdbstatic.com（含任意子域）的地址归一到当前 CDN 基址的主机。
 *
 * 路径、查询串、哈希都原样保留；非 http(s)、非 jdbstatic 域、空值和解析不了的地址原样返回。
 * 封面与头像（avatars）共用这一份口径。
 */
export function normalizeJdbstaticAssetUrl(url: string): string {
  if (!url) return url;
  const raw = url.trim();
  if (!raw) return url;

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return url;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return url;
  const host = parsed.hostname.toLowerCase();
  if (host !== COVER_CDN_DOMAIN && !host.endsWith(`.${COVER_CDN_DOMAIN}`)) return url;

  // 只换 authority 段，不用 URL 重新序列化 pathname，避免编码 / 尾斜杠被改写
  return raw.replace(URL_ORIGIN_PATTERN, COVER_CDN_BASE);
}

/**
 * 封面地址归一：与 {@link normalizeJdbstaticAssetUrl} 同一口径，独立导出便于调用点按语义引用。
 */
export function normalizeCoverUrl(url: string): string {
  return normalizeJdbstaticAssetUrl(url);
}

/**
 * FC2 接口封面老写法的等价实现：`https://<任意主机>/rhe951l4q` → 当前 CDN 基址，
 * 随后再按 CDN 域名口径归一（原本就指向其他 jdbstatic 子域的也一并归到当前基址）。
 */
export function normalizeLegacyCoverUrl(url: string): string {
  if (!url) return url;
  return normalizeJdbstaticAssetUrl(url.replace(LEGACY_IMAGE_SERVER_PATTERN, COVER_CDN_BASE));
}

/**
 * 由 JavDB 站点短 id 派生封面地址（页面抓不到封面时的兜底）：
 * `<CDN 基址>/covers/<id 前 2 位小写>/<id 原样大小写>.jpg`。
 *
 * 形状不合（非 6 位字母数字、含连字符、空值）返回 null；只校验形状，不校验图片是否真的在线。
 */
export function buildCoverUrlFromId(id: string): string | null {
  if (!id || !SITE_SHORT_ID_PATTERN.test(id)) return null;
  return `${COVER_CDN_BASE}/covers/${id.slice(0, 2).toLowerCase()}/${id}.jpg`;
}
