import { parseSiteFavoritesHash, parseSiteListBrowserHash, SITE_FAVORITES_SUB_PATH } from '../../shared/utils/siteListNavigation';
/**
 * @file navModel.ts
 * @description Dashboard 9C 导航分组模型与 hash 解析
 * @module dashboard/tabs
 */
import { normalizeSettingsSubPath } from '../../apps/dashboard/pages/settings/shared/settingsRouteAliases';
import { canonicalTabHash, fromTabSlug, toTabSlug } from '../../shared/utils/tabUrlSlugs';

export type DashboardNavItem = {
  id: string;
  label: string;
  tabId: string;
  subPath?: string;
  /** 只保留路由可达，不在二级菜单里出现（撤下入口用，不是删页） */
  hidden?: boolean;
};

export type DashboardNavGroup = {
  id: string;
  label: string;
  defaultItemId: string;
  items: readonly DashboardNavItem[];
};

export type DashboardNavState = {
  groupId: string;
  itemId: string;
  tabId: string;
  subPath?: string;
};

export type DashboardNavHashTarget = {
  tabId: string;
  subPath?: string;
};

/**
 * 旧「来源资料」页地址的显式转发表（12-07 该页整页删除）。
 *
 * 为什么不许静默落回首页：这页的入口 12-06 就已从二级菜单撤下，之后有一批
 * 书签、别的页面上的链接和别人的笔记都直接写着 `#tab-sources/...`。若解析不到
 * 就回落首页，用户点开只会看到一个跟自己意图无关的页面，且没人知道为什么。
 * 这里按各段功能实际搬去的家逐条转，地址栏会改写成新家地址，刷新与收藏都留在新家。
 *
 * - `#tab-sources` → 番号库：这页原来唯一还被人用的
 *   "按站点看某一片记成什么"已经搬进番号库的站点字段对照。
 * - `#tab-sources/favorites` → 收藏中心的「各站的拓展收藏」：12-07 删页时这段没有界面落点，
 *   才就近指到番号库；同日补回收藏中心之后，这里改指它真正的家，书签不再落在一个没有收藏清单的页面。
 * - `#tab-sources/subscriptions` → 演员库：演员订阅的管理控件 12-06 已整段搬过去。
 * - `#tab-sources/discoveries` → 新作品：新站发现合并卡 12-06 已整段搬过去。
 * - `#tab-sources/lists/<清单>` → 收藏中心的「按站点看清单」，并带上同一份清单标识。
 * - `#tab-sources/backup` → 备份与恢复：来源资料现在随完整数据备份一起走。
 */
const LEGACY_SOURCES_TAB_ID = 'tab-sources';
const LEGACY_SOURCES_TARGETS: Readonly<Record<string, string>> = {
  '': 'tab-records',
  subscriptions: 'tab-actors',
  discoveries: 'tab-new-works',
  backup: 'tab-backup',
};

function resolveLegacySourcesNav(segments: string[]): DashboardNavState {
  const head = segments[0] ?? '';
  if (head === 'lists') {
    // 旧地址的这一段是 #tab-sources/lists/<清单标识>；新家读的是 #tab-lists/sites/<清单标识>。
    // 清单标识要过一遍新家的校验：坏标识不带过去，免得收藏中心拿到一个认不出的清单。
    const listId = segments[1];
    const subPath = listId ? `sites/${listId}` : 'sites';
    const validated = parseSiteListBrowserHash(`#${toTabSlug('tab-lists')}/${subPath}`);
    const target = findStateByTabId('tab-lists', validated ? subPath : 'sites');
    if (target) return target;
  }
  if (head === 'favorites') {
    // 收藏汇总的家是收藏中心里那一类，地址带过去才会直接落在这一类上，不落在清单默认分类。
    const target = findStateByTabId('tab-lists', SITE_FAVORITES_SUB_PATH);
    if (target) return target;
  }
  const tabId = LEGACY_SOURCES_TARGETS[head] ?? 'tab-records';
  return findStateByTabId(tabId) ?? getDefaultNavState();
}

export const DASHBOARD_NAV_GROUPS: readonly DashboardNavGroup[] = [
  {
    id: 'home',
    label: '首页',
    defaultItemId: 'home-overview',
    items: [
      { id: 'home-overview', label: '首页总览', tabId: 'tab-home' },
    ],
  },
  {
    id: 'library',
    label: '信息库',
    defaultItemId: 'records',
    items: [
      { id: 'records', label: '番号库', tabId: 'tab-records' },
      { id: 'actors', label: '演员库', tabId: 'tab-actors' },
      { id: 'new-works', label: '新作品', tabId: 'tab-new-works' },
      { id: 'lists', label: '收藏中心', tabId: 'tab-lists' },
      { id: 'recycle-bin', label: '回收站', tabId: 'tab-recycle-bin' },
    ],
  },
  {
    id: 'media',
    label: '媒体库',
    defaultItemId: 'media-library',
    items: [
      // 单一入口：来源筛选放在页面内，不再占用二级子菜单高度
      { id: 'media-library', label: '媒体库', tabId: 'tab-media' },
    ],
  },
  {
    id: 'sync',
    label: '任务与备份',
    defaultItemId: 'sync',
    items: [
      { id: 'sync', label: '数据同步', tabId: 'tab-sync' },
      { id: 'drive115-tasks', label: '下载任务', tabId: 'tab-drive115-tasks' },
      { id: 'backup', label: '备份与恢复', tabId: 'tab-backup' },
      { id: 'image-search', label: '识图', tabId: 'tab-image-search' },
    ],
  },
  {
    id: 'analysis',
    label: '报告与日志',
    defaultItemId: 'insights',
    items: [
      { id: 'insights', label: '报告', tabId: 'tab-insights' },
      { id: 'logs', label: '日志', tabId: 'tab-logs' },
    ],
  },
  {
    id: 'settings',
    label: '设置',
    defaultItemId: 'settings-center',
    items: [
      { id: 'settings-center', label: '设置中心', tabId: 'tab-settings' },
    ],
  },
];

function toNavState(group: DashboardNavGroup, item: DashboardNavItem, subPath?: string): DashboardNavState {
  const state: DashboardNavState = {
    groupId: group.id,
    itemId: item.id,
    tabId: item.tabId,
  };

  if (subPath) {
    state.subPath = subPath;
  }

  return state;
}

function findDefaultItem(group: DashboardNavGroup): DashboardNavItem | null {
  return group.items.find(item => item.id === group.defaultItemId) ?? group.items[0] ?? null;
}

function findGroupById(groupId: string): DashboardNavGroup | null {
  return DASHBOARD_NAV_GROUPS.find(group => group.id === groupId) ?? null;
}

function findStateByTabId(tabId: string, subPath?: string): DashboardNavState | null {
  for (const group of DASHBOARD_NAV_GROUPS) {
    const item = group.items.find(candidate => candidate.tabId === tabId);
    if (item) {
      return toNavState(group, item, subPath);
    }
  }

  return null;
}

function findMediaState(subPath?: string): DashboardNavState {
  const mediaGroup = findGroupById('media');
  if (!mediaGroup) {
    return getDefaultNavState();
  }

  const item = findDefaultItem(mediaGroup);
  if (!item) {
    return getDefaultNavState();
  }

  // 兼容旧 hash（#tab-media/emby 等）：导航高亮仍落在单一媒体库入口，subPath 留给页内筛选
  return toNavState(mediaGroup, item, subPath);
}

function normalizeHash(hash: string | null | undefined): string {
  if (!hash) {
    return '';
  }

  return hash.trim().replace(/^#/, '').replace(/^\//, '');
}

export function getDefaultNavState(): DashboardNavState {
  const homeGroup = findGroupById('home');
  if (!homeGroup) {
    return {
      groupId: 'home',
      itemId: 'home-overview',
      tabId: 'tab-home',
    };
  }

  const defaultItem = findDefaultItem(homeGroup);
  if (!defaultItem) {
    return {
      groupId: 'home',
      itemId: 'home-overview',
      tabId: 'tab-home',
    };
  }

  return toNavState(homeGroup, defaultItem);
}

export function resolveDashboardNavState(hash: string | null | undefined): DashboardNavState {
  const normalized = normalizeHash(hash);
  if (!normalized) {
    return getDefaultNavState();
  }

  // 地址栏给的是锚点 slug，内部一律折回 tabId：旧锚点（= 改造前的 tabId）经别名表折到新锚点。
  const queryIndex = normalized.indexOf('?');
  const pathOnly = queryIndex >= 0 ? normalized.slice(0, queryIndex) : normalized;
  const [rawTabHead = '', ...pathSegments] = pathOnly.split('/');
  const tabId = fromTabSlug(rawTabHead);
  // 子路径的几个判定函数读的是整段 canonical hash，这里先按新锚点拼好，别让旧锚点漏过判定。
  const canonicalHash = canonicalTabHash(`#${pathOnly}`);
  const subPath = tabId === 'tab-settings' && pathSegments.length > 0
    ? normalizeSettingsSubPath(pathSegments.join('/'))
    : pathSegments[0];
  if (!rawTabHead) {
    return getDefaultNavState();
  }

  if (tabId === LEGACY_SOURCES_TAB_ID) {
    return resolveLegacySourcesNav(pathSegments);
  }

  if (tabId === 'tab-media') {
    return findMediaState(subPath);
  }

  // 旧「设置 → 同步设置」页已并入数据同步页：旧 hash 转到数据同步页，
  // 子路径 settings 让同步页展开并滚到「同步设置」卡片（见 tabs/sync.ts）。
  if (tabId === 'tab-settings' && pathSegments[0] === 'sync-settings') {
    return findStateByTabId('tab-sync', 'settings') ?? getDefaultNavState();
  }

  if (tabId === 'tab-settings' || tabId === 'tab-drive115-tasks') {
    return findStateByTabId(tabId, subPath) ?? getDefaultNavState();
  }

  // 数据同步页的 settings 子路径是「展开同步设置卡片」的深链，保留在地址里。
  if (tabId === 'tab-sync' && subPath === 'settings') {
    return findStateByTabId(tabId, subPath) ?? getDefaultNavState();
  }

  // 收藏中心的两类来源视图都带子路径（#tab-lists/sites/<清单标识> 与 #tab-lists/favorites）：
  // 「按站点看清单」12-06 从「来源资料」页搬进来，「各站的拓展收藏」12-07 补回来，
  // 刷新后要仍停在这一类上，所以子路径得留在导航状态里，不然回写地址时会被削成 #tab-lists。
  if (tabId === 'tab-lists' && (parseSiteListBrowserHash(canonicalHash) || parseSiteFavoritesHash(canonicalHash))) {
    return findStateByTabId(tabId, pathSegments.join('/')) ?? getDefaultNavState();
  }

  return findStateByTabId(tabId) ?? getDefaultNavState();
}

export function buildDashboardNavHash(target: DashboardNavHashTarget): string {
  // 写地址栏一律用新锚点；内部 tabId 不进 URL。
  const slug = toTabSlug(target.tabId);
  if (target.subPath) {
    return `#${slug}/${target.subPath}`;
  }

  return `#${slug}`;
}
