/**
 * @file contentPageProfiles.ts
 * @description 内容页截图模糊的站点档案：管哪几站、每站各形态糊哪些元素（纯数据，无 DOM 无 chrome）
 * @module features/privacy/domain
 *
 * 站点集合来自站点名册（`features/siteSupport/domain/dataKinds.ts` 的 `REGISTERED_SITE_IDS`），
 * 这里只登记「这一站的内容页长什么样、要糊哪些元素」——页面结构本来就是按站点区分的。
 * 名单不在这里写死：名册里有、这里也有档案的那些站才算数；
 * 名册里有但这里没档案的站点（例如只做账号采集的直播平台）不进保护范围，
 * 免得出一个「界面有开关、页面根本不生效」的假格子。
 */
// 站点名册叶子模块：与 apps/dashboard/pages/dataSync/siteSyncSources.ts 同样的取法，
// 只取名册本身，不把 siteSupport 的适配器桶拖进设置页与默认配置。
import { REGISTERED_SITE_IDS } from '../../siteSupport/domain/dataKinds';
import type { SiteId } from '../../siteSupport/domain/types';

/** 内容页形态：列表／搜索页、作品详情页、演员页。与站点无关。 */
export type ContentPageShape = 'list' | 'detail' | 'actor';

/** 一个形态的模糊目标：标题图片都开时的全集，以及可单独关的标题组／图片组。 */
export interface ContentPageProfile {
  /** 标题与图片都开时用的全集 */
  full: readonly string[];
  titles: readonly string[];
  images: readonly string[];
}

/** 卡片整块糊掉、拆不出标题与图片的形态：三组同值，单开与双开结果一致。 */
function cardProfile(selectors: readonly string[]): ContentPageProfile {
  return { full: selectors, titles: selectors, images: selectors };
}

/**
 * 各站内容页的模糊目标。选择器全部取自本仓已有的站点适配证据，不凭印象新写：
 * - javdb：内容脚本侧既有的卡片／作品页／演员页容器（`h2.title.is-4` 等为 10-06 核实过的活选择器）；
 * - javbus：`.movie-box`／`.movie`／`.star-box` 一组，三型都不拆（拆了反而改变现网结果）；
 * - missav：`features/siteSupport/adapters/missav.ts` 的卡片 `.thumbnail`、
 *   卡片标题 `a.text-secondary[href]`、页头 `h1.text-nord6`，
 *   加上 `missavDetail.ts` 里作品页的播放器 `video[data-poster]`。
 */
const CONTENT_PAGE_PROFILES: Readonly<Record<SiteId, Partial<Record<ContentPageShape, ContentPageProfile>>>> = {
  javdb: {
    list: {
      full: ['.movie-list .item', '.grid-item', '.search-result'],
      titles: ['.movie-list .item .video-title'],
      images: ['.movie-list .item .cover'],
    },
    detail: {
      full: ['.video-detail', '.movie-panel-info', '.preview-images', '.sample-waterfall'],
      titles: ['.movie-panel-info', 'h2.title.is-4'],
      images: ['.preview-images', '.sample-waterfall', '.video-cover'],
    },
    actor: {
      // 10-06：三个死选择器（前置核实证 no-op）替换为实活选择器
      full: ['.movie-list .item', 'h2.title.is-4'],
      titles: ['h2.title.is-4', '.movie-list .item .video-title'],
      images: ['.movie-list .item .cover'],
    },
  },
  javbus: {
    list: cardProfile(['.movie-box', '.item', '.search-result']),
    detail: cardProfile(['.movie', '.movie-box', '.sample-box']),
    actor: cardProfile(['.star-box', '.star-photo', '.star-info']),
  },
  missav: {
    list: {
      full: ['.thumbnail'],
      titles: ['.thumbnail a.text-secondary[href]'],
      images: ['.thumbnail img'],
    },
    detail: {
      full: ['h1.text-nord6', 'video[data-poster]', '.thumbnail'],
      titles: ['h1.text-nord6', '.thumbnail a.text-secondary[href]'],
      images: ['video[data-poster]', '.thumbnail img'],
    },
    actor: {
      full: ['h1.text-nord6', '.thumbnail'],
      titles: ['h1.text-nord6', '.thumbnail a.text-secondary[href]'],
      images: ['.thumbnail img'],
    },
  },
};

/**
 * 本功能保护的站点集合：站点名册 ∩ 已登记内容页档案的站点。
 * 设置页、默认配置、运行时都读这一个函数，从根上避免出现
 * 「界面上两格、实际四个站」或反过来的情况。
 */
export function contentScreenshotSiteIds(): readonly SiteId[] {
  return REGISTERED_SITE_IDS.filter((siteId) => Object.keys(CONTENT_PAGE_PROFILES[siteId] ?? {}).length > 0);
}

/** 这一站是否在本功能的保护范围内。 */
export function isContentScreenshotSite(siteId: SiteId | null | undefined): boolean {
  return typeof siteId === 'string' && contentScreenshotSiteIds().includes(siteId);
}

/** 取某站某一形态的模糊目标；没登记返回 null。 */
export function contentPageProfile(siteId: SiteId, shape: ContentPageShape): ContentPageProfile | null {
  return CONTENT_PAGE_PROFILES[siteId]?.[shape] ?? null;
}

/**
 * 逐站开关的默认表：名册里每一格都是「开」。
 * 老配置只有两键时，其余站点靠这张表补齐，行为等同「跟随功能开关」，不会静默关保护。
 */
export function createDefaultContentPagesSites(): Record<string, boolean> {
  const sites: Record<string, boolean> = {};
  for (const siteId of contentScreenshotSiteIds()) sites[siteId] = true;
  return sites;
}

/**
 * 逐站开关整表归一：按站点名册逐格取值，配置里没有这一格就是「没关」，跟随功能开关。
 *
 * 为什么写盘前必须整表回写：以前各处只写 `javdb` / `javbus` 两格，
 * 于是切一下标题或图片开关，就会把整张站点表压回两格——名册里其它站点被用户
 * 显式关掉的保护会悄悄变回开。按名册补齐之后，名册有几格就存几格。
 */
export function normalizeContentPagesSites(
  sites: Partial<Record<string, boolean>> | undefined,
): Record<string, boolean> {
  const next: Record<string, boolean> = {};
  for (const siteId of contentScreenshotSiteIds()) {
    next[siteId] = sites?.[siteId] !== false;
  }
  return next;
}
