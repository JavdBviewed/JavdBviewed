/**
 * @file av123.ts
 * @description 123AV 番号页轻量适配：路由识别 + 番号提取 + 详情快照。
 *              123av 不进站点名册（SITE_DATA_KINDS）也不进行线表（无镜像线路语义），
 *              只作为内容装配面的轻量站点登记（见 apps/shared/siteRegistry.ts）：
 *              番号页 URL 形态 https://123av.com/zh/v/<番号小写>（语言前缀可选），
 *              与 onlineAvailability 既有 123AV 探测规则（linkQuery '.detail>a[href*="v/"]'）同源。
 *              番号语义复用 shared/utils/videoCodeExtractor：URL 段整段归一优先，
 *              失败再回退页内标题文本提取；非番号 URL 段（如纯数字 ID）不产出番号。
 * @module features/siteSupport
 */
import { getFirstVideoCodeFromText } from '../../../shared/utils/videoCodeExtractor';
import { explicitCode, sourceText } from './pageValues';
import { type MovieBinding, type MovieSnapshot, type SiteAdapter, type SiteContext, type SitePage, type SiteRoute } from '../domain/types';

/** 123av 站点字面量：内容装配面与功能声明面按此字面量豁免线路表约束（installers/types.ts）。 */
export const AV123_SITE_ID = '123av';

/** 123av 官方域 origins：内容注册表直接取用，不经线路表（无镜像线路语义）。 */
export const AV123_BUILTIN_ORIGINS: readonly string[] = ['https://123av.com', 'http://123av.com'];

/** 语言前缀（两位小写字母）：/zh/v/<番号>、/zh/search 与 /v/<番号>、/search 同形态。 */
const LOCALE_SEGMENT = /^[a-z]{2}$/;
const LOCALE_FOLLOWUPS = new Set(['v', 'search', 'advanced_search']);

/**
 * 路由识别：/v/<番号> 为详情（语言前缀可选）；search/advanced_search 与首页为列表。
 * 其余路径（活动页、分类页等）返回 null → 注册表按 unsupported-route 处理，不装配。
 */
export function classify123avRoute(url: URL): SiteRoute | null {
  const segments = url.pathname.split('/').filter(Boolean);
  if (segments[0] && LOCALE_SEGMENT.test(segments[0]) && LOCALE_FOLLOWUPS.has(segments[1] ?? '')) segments.shift();
  const [first, second] = segments;
  if (first === 'v' && second) return { kind: 'detail', mainId: second };
  if (first === 'search' || first === 'advanced_search') return { kind: 'list', mainId: url.pathname + url.search };
  if (!first) return { kind: 'list', mainId: url.pathname };
  return null;
}

/** 番号解析：URL 段整段归一优先（'ssis-795'→SSIS-795、'fc2-ppv-1234567'→FC2-PPV-1234567）；
 *  失败回退 h1/标题文本首枚番号（覆盖纯数字 ID 页而番号在标题里的形态）；都失败返回 undefined。 */
function resolveDetailCode(mainId: string, document: Document): MovieSnapshot['code'] {
  const fromUrl = explicitCode(mainId);
  if (fromUrl) return fromUrl;
  const heading = getFirstVideoCodeFromText(sourceText(document.querySelector('h1')), { allowStandaloneFc2Number: false })
    ?? getFirstVideoCodeFromText(document.title, { allowStandaloneFc2Number: false });
  return heading ? { raw: heading.raw, normalized: heading.normalized } : undefined;
}

/** 详情锚点：面板容器挂到信息区内部末尾（视觉即「信息区之后」）。
 *  真站受 Cloudflare 保护无法实采，选择器按站点既有形态给回退链：
 *  .video-info → .movie-info → .detail（搜索结果容器同形态）→ h1 → body。 */
function detailAnchorRoot(document: Document): Element {
  return document.querySelector('.video-info')
    ?? document.querySelector('.movie-info')
    ?? document.querySelector('.detail')
    ?? document.querySelector('h1')
    ?? document.body;
}

function parseDetail(context: SiteContext, document: Document): SitePage {
  const ref = { siteId: context.siteId, kind: 'movie' as const, externalId: context.route.mainId };
  const code = resolveDetailCode(context.route.mainId, document);
  const movie: MovieSnapshot = { ref, url: context.url, ...(code ? { code } : {}) };
  const root = detailAnchorRoot(document);
  const binding: MovieBinding = { ref, root, badgeHost: root };
  return {
    snapshot: { kind: 'detail', context, subject: ref, movies: [movie], coverage: 'partial' },
    bindings: { movies: [binding] },
  };
}

/** 列表页（搜索/首页）：123av 结果卡不在本批适配范围，空 movies 即可——
 *  列表类增强（卡片状态/过滤）找不到宿主自然空转，详情入口面板按快照种类自行撤除。 */
function parseList(context: SiteContext): SitePage {
  return { snapshot: { kind: 'list', context, coverage: 'partial', movies: [] }, bindings: { movies: [] } };
}

export const av123Adapter: SiteAdapter = {
  siteId: AV123_SITE_ID,
  // 不声明 dataKinds：123av 不进名册，影片类数据流程（同步/演员库/新作品）按「没有这类数据」绕开。
  classifyRoute: classify123avRoute,
  parse(context, document) {
    if (context.route.kind === 'detail') return parseDetail(context, document);
    return parseList(context);
  },
};
