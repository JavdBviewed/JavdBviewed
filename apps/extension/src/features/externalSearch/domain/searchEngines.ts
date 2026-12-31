/**
 * @file searchEngines.ts
 * @description searchEngines
 * @module features/externalSearch
 */
import { siteDisplayName, siteHomeOrigin, siteIcon } from '../../../shared/siteIdentity';

export interface SearchEngineTemplate {
  id?: string;
  name?: string;
  icon?: string;
  urlTemplate?: string;
  enabled?: boolean;
  category?: SearchEngineCategory | string;
  match?: 'all' | 'fc2' | 'jav' | string;
  context?: 'all' | 'detail' | 'records' | string;
  contexts?: Array<'all' | 'detail' | 'records' | string>;
  [key: string]: any;
}

export type SearchEngineCategory = 'search' | 'resource' | 'subtitle';
export type SearchEngineCategoryFilter = SearchEngineCategory | 'all' | string;

export interface SearchEngineDuplicate {
  kept: SearchEngineTemplate;
  removed: SearchEngineTemplate;
  reason: 'id' | 'urlTemplate';
  keptName: string;
  duplicateName: string;
}

export interface DedupeSearchEnginesResult {
  engines: SearchEngineTemplate[];
  duplicates: SearchEngineDuplicate[];
}

const FALLBACK_SEARCH_ENGINE_ICON = 'assets/alternate-search.png';

/**
 * 出厂搜索引擎表：出厂设置、内置判定、图标/分类兜底、设置页「已改」比对与「恢复系统默认」
 * 全部读这一处，任何地方都不许再抄第二份。
 *
 * 名册站点（javdb / javbus / missav）的显示名、图标、站点主页从站点身份唯一出口派生；
 * 搜索路径、分类、contexts、match 是外部搜索自己的功能项，留在这里。
 */
export const DEFAULT_SEARCH_ENGINES: readonly SearchEngineTemplate[] = [
  {
    id: 'javdb',
    icon: siteIcon('javdb'),
    name: siteDisplayName('javdb'),
    urlTemplate: `${siteHomeOrigin('javdb')}/search?q={{ID}}&f=all`,
    category: 'search',
  },
  {
    id: 'javbus',
    icon: siteIcon('javbus'),
    name: siteDisplayName('javbus'),
    urlTemplate: `${siteHomeOrigin('javbus')}/search/{{ID}}&type=&parent=ce`,
    category: 'search',
  },
  {
    id: 'sehuatang',
    icon: 'assets/sehuatang.ico',
    name: '98堂',
    urlTemplate: 'https://sehuatang.net/search.php?mod=forum&srchtxt={{ID}}',
    category: 'search',
  },
  {
    id: 'btsow',
    icon: 'assets/btsow.png',
    name: 'BTSOW',
    urlTemplate: 'https://btsow.com/search/{{ID}}',
    category: 'search',
  },
  {
    id: 'javlib',
    icon: 'assets/javlibrary.ico',
    name: 'JAVLib',
    urlTemplate: 'https://www.javlibrary.com/cn/vl_searchbyid.php?keyword={{ID}}',
    category: 'search',
  },
  {
    id: 'jable',
    icon: 'assets/jable.ico',
    name: 'Jable',
    urlTemplate: 'https://jable.tv/search/{{ID}}/',
    category: 'resource',
  },
  {
    id: 'missav',
    icon: siteIcon('missav'),
    name: siteDisplayName('missav'),
    // 正站模板固定 .ws（2026-11-20 实勘定罪）；仿冒 farm=com/.asia/.com.tw/missav123.com，三分法全表见 shared/siteLines.ts
    urlTemplate: `${siteHomeOrigin('missav')}/search/{{ID}}`,
    category: 'resource',
  },
  {
    id: '123av',
    icon: 'assets/123av.png',
    name: '123AV',
    urlTemplate: 'https://123av.com/zh/search?keyword={{ID}}',
    category: 'resource',
  },
  {
    id: 'google',
    icon: 'assets/google.ico',
    name: 'Google',
    urlTemplate: 'https://www.google.com/search?q={{ID}}',
    category: 'search',
  },
  {
    id: 'dmm',
    icon: 'assets/dmm.ico',
    name: 'FANZA/DMM',
    urlTemplate: 'https://www.dmm.co.jp/search/=/searchstr={{ID}}',
    category: 'resource',
    contexts: ['detail'],
  },
  {
    id: 'sukebei',
    icon: 'assets/sukebei.png',
    name: 'Sukebei',
    urlTemplate: 'https://sukebei.nyaa.si/?f=0&c=0_0&q={{ID}}',
    category: 'resource',
    contexts: ['detail'],
  },
  {
    id: 'subtitlecat',
    icon: 'assets/subtitlecat.ico',
    name: 'SubTitleCat',
    urlTemplate: 'https://subtitlecat.com/index.php?search={{ID}}',
    category: 'subtitle',
    contexts: ['detail'],
  },
  {
    id: 'xunlei-subtitle',
    icon: 'assets/xunlei.png',
    name: '迅雷字幕',
    urlTemplate: 'https://api-shoulei-ssl.xunlei.com/oracle/subtitle?gcid=&cid=&name={{ID}}',
    category: 'subtitle',
    contexts: ['detail'],
  },
  {
    id: 'fc2ppvdb',
    icon: 'assets/fc2ppvdb.ico',
    name: 'FC2PPVDB',
    urlTemplate: 'https://fc2ppvdb.com/articles/{{FC2_ID}}',
    category: 'resource',
    match: 'fc2',
    contexts: ['detail'],
  },
  {
    id: 'fc2db',
    icon: 'assets/fc2db.png',
    name: 'FC2DB',
    urlTemplate: 'https://fc2db.net/work/{{FC2_ID}}/',
    category: 'resource',
    match: 'fc2',
    contexts: ['detail'],
  },
];

/** 出厂引擎的 id 归一化（判内置、比对默认值都用它） */
export function normalizeSearchEngineId(engineOrId: SearchEngineTemplate | string | undefined | null): string {
  const id = typeof engineOrId === 'string' ? engineOrId : engineOrId?.id;
  return String(id || '').trim().toLowerCase();
}

/** 内置引擎图标兜底表：由出厂表派生，不另抄 */
const DEFAULT_SEARCH_ENGINE_ICONS: Record<string, string> = Object.fromEntries(
  DEFAULT_SEARCH_ENGINES
    .map((engine): [string, string] => [normalizeSearchEngineId(engine), String(engine.icon || '')])
    .filter(([, icon]) => !!icon),
);

/** 内置引擎 id 集合：由出厂表派生 */
const BUNDLED_SEARCH_ENGINE_IDS = new Set(DEFAULT_SEARCH_ENGINES.map(engine => normalizeSearchEngineId(engine)));

/** 分类值归一化：认三种已知分类，其余一律视为「没写」 */
function normalizeSearchEngineCategoryValue(rawCategory: unknown): SearchEngineCategory | '' {
  const normalized = String(rawCategory || '').trim().toLowerCase();
  if (normalized === 'resource' || normalized === 'subtitle' || normalized === 'search') {
    return normalized;
  }
  return '';
}

/** 内置引擎分类兜底表：由出厂表派生，不另抄 */
const DEFAULT_SEARCH_ENGINE_CATEGORIES: Record<string, SearchEngineCategory> = Object.fromEntries(
  DEFAULT_SEARCH_ENGINES.map((engine): [string, SearchEngineCategory] => [
    normalizeSearchEngineId(engine),
    normalizeSearchEngineCategoryValue(engine.category) || 'search',
  ]),
);

/** 复制一条出厂引擎（contexts 是数组，必须深一层；没有就不写这个键） */
function cloneDefaultSearchEngine(engine: SearchEngineTemplate): SearchEngineTemplate {
  const clone: SearchEngineTemplate = { ...engine };
  if (Array.isArray(engine.contexts)) {
    clone.contexts = [...engine.contexts];
  } else {
    delete clone.contexts;
  }
  return clone;
}

/**
 * 派生一份可直接落库/可改动的出厂引擎列表（调用方拿到的是副本，改它不会污染事实源）
 */
export function createDefaultSearchEngines(): SearchEngineTemplate[] {
  return DEFAULT_SEARCH_ENGINES.map(cloneDefaultSearchEngine);
}

/**
 * 按 id 取出厂引擎定义（非内置项返回 undefined）；返回的是副本
 */
export function findDefaultSearchEngine(
  engineOrId: SearchEngineTemplate | string | undefined | null,
): SearchEngineTemplate | undefined {
  const id = normalizeSearchEngineId(engineOrId);
  if (!id) return undefined;
  const preset = DEFAULT_SEARCH_ENGINES.find(engine => normalizeSearchEngineId(engine) === id);
  if (!preset) return undefined;
  return cloneDefaultSearchEngine(preset);
}

export const SEARCH_ENGINE_CATEGORY_OPTIONS: Array<{ value: SearchEngineCategory; label: string }> = [
  { value: 'search', label: '搜索' },
  { value: 'resource', label: '资源站' },
  { value: 'subtitle', label: '字幕' },
];

export function isBundledSearchEngine(engineOrId: SearchEngineTemplate | string | undefined | null): boolean {
  return BUNDLED_SEARCH_ENGINE_IDS.has(normalizeSearchEngineId(engineOrId));
}

function getDefaultSearchEngineIcon(engine: SearchEngineTemplate | undefined | null): string {
  const id = normalizeSearchEngineId(engine);
  return id ? DEFAULT_SEARCH_ENGINE_ICONS[id] || '' : '';
}

function getDefaultSearchEngineCategory(engine: SearchEngineTemplate | undefined | null): SearchEngineCategory | '' {
  const id = normalizeSearchEngineId(engine);
  return id ? DEFAULT_SEARCH_ENGINE_CATEGORIES[id] || '' : '';
}

function isFallbackSearchEngineIcon(icon: unknown): boolean {
  const rawIcon = String(icon || '').trim();
  if (!rawIcon) return true;
  return rawIcon === FALLBACK_SEARCH_ENGINE_ICON || rawIcon.endsWith(`/${FALLBACK_SEARCH_ENGINE_ICON}`);
}

export function normalizeSearchEngineUrlTemplate(urlTemplate: unknown): string {
  return String(urlTemplate || '')
    .trim()
    .replace(/\{\{\s*fc2_id\s*\}\}/gi, '{{FC2_ID}}')
    .replace(/\{\{\s*id\s*\}\}/gi, '{{ID}}')
    .replace(/\/+$/, '')
    .toLowerCase();
}

export function buildSearchEngineUrl(urlTemplate: string, videoId: string): string {
  const fc2Id = extractFc2NumericId(videoId) || '';
  return String(urlTemplate || '')
    .replace(/\{\{\s*fc2_id\s*\}\}/gi, encodeURIComponent(fc2Id))
    .replace(/\{\{\s*id\s*\}\}/gi, encodeURIComponent(videoId));
}

export function extractFc2NumericId(videoId: string): string | null {
  const raw = String(videoId || '').trim();
  if (!raw) return null;

  const match = raw
    .toUpperCase()
    .replace(/[\s_]+/g, '-')
    .match(/^FC2-?(?:PPV-?)?(\d{5,10})$/);

  return match?.[1] || null;
}

export function isFc2VideoId(videoId: string): boolean {
  return extractFc2NumericId(videoId) !== null;
}

export function getSearchEngineCategory(engine: SearchEngineTemplate | undefined | null): SearchEngineCategory {
  const explicitCategory = normalizeSearchEngineCategoryValue(engine?.category);
  return explicitCategory || getDefaultSearchEngineCategory(engine) || 'search';
}

export function getSearchEngineCategoryLabel(category: SearchEngineCategoryFilter): string {
  const normalized = String(category || '').trim().toLowerCase();
  if (normalized === 'all') return '全部';
  return SEARCH_ENGINE_CATEGORY_OPTIONS.find(item => item.value === normalized)?.label || '搜索';
}

export function filterSearchEnginesByCategory<T extends SearchEngineTemplate>(
  searchEngines: T[],
  category: SearchEngineCategoryFilter,
): T[] {
  const normalized = String(category || 'all').trim().toLowerCase();
  if (!normalized || normalized === 'all') return searchEngines;
  return searchEngines.filter(engine => getSearchEngineCategory(engine) === normalized);
}

function supportsSearchEngineContext(
  engine: SearchEngineTemplate,
  context: 'detail' | 'records' | 'all',
): boolean {
  const rawContexts = Array.isArray(engine.contexts)
    ? engine.contexts
    : engine.context
      ? [engine.context]
      : [];

  if (rawContexts.length === 0 || context === 'all') return true;

  const contexts = rawContexts.map(item => String(item || '').trim().toLowerCase());
  return contexts.includes('all') || contexts.includes(context);
}

function matchesSearchEngineVideo(
  engine: SearchEngineTemplate,
  videoId: string,
): boolean {
  const match = String(engine.match || 'all').trim().toLowerCase();
  if (!match || match === 'all') return true;
  if (match === 'fc2') return isFc2VideoId(videoId);
  if (match === 'jav') return !isFc2VideoId(videoId);
  return true;
}

export function isSearchEngineEnabled(engine: SearchEngineTemplate | undefined | null): boolean {
  return engine?.enabled !== false && engine?.hidden !== true;
}

/**
 * 写入内置入口隐藏态：enabled 是隐藏态唯一来源（设置行开关与详情页 ✕ 共用），
 * hidden=true 即 enabled=false。返回新 engines 数组（只动内置引擎，用户新增条目不受影响）。
 */
export function setSearchEngineHidden(engines: unknown, id: string, hidden: boolean): SearchEngineTemplate[] {
  const list = Array.isArray(engines) ? [...engines] : [];
  const target = normalizeSearchEngineId(id);
  const want = !hidden;
  let changed = false;
  const next = list.map((engine) => {
    if (!isBundledSearchEngine(engine) || normalizeSearchEngineId(engine) !== target) return engine;
    if ((engine.enabled !== false) === want) return engine;
    changed = true;
    return { ...engine, enabled: want };
  });
  return changed ? next : list;
}

/** 当前处于隐藏态的内置入口（enabled=false；详情页「恢复」提示用）。 */
export function hiddenBundledSearchEngines(engines: unknown): SearchEngineTemplate[] {
  const list = Array.isArray(engines) ? engines : [];
  return list.filter((engine): engine is SearchEngineTemplate => isBundledSearchEngine(engine) && engine.enabled === false);
}

/** 一次性恢复全部隐藏内置入口。 */
export function restoreHiddenBundledSearchEngines(engines: unknown): SearchEngineTemplate[] {
  const list = Array.isArray(engines) ? [...engines] : [];
  return list.map((engine) => (isBundledSearchEngine(engine) && engine.enabled === false ? { ...engine, enabled: true } : engine));
}

export function getSearchEnginesForVideo(
  searchEngines: unknown,
  videoId: string,
  context: 'detail' | 'records' | 'all' = 'all',
): SearchEngineTemplate[] {
  const { engines } = dedupeSearchEngines(searchEngines);
  return engines.filter((engine) =>
    isSearchEngineEnabled(engine)
    && supportsSearchEngineContext(engine, context)
    && matchesSearchEngineVideo(engine, videoId),
  );
}

function resolveExtensionAssetUrl(path: string): string {
  if (path.startsWith('assets/') && typeof chrome !== 'undefined' && chrome.runtime?.getURL) {
    return chrome.runtime.getURL(path);
  }
  return path;
}

export function resolveSearchEngineIcon(engine: SearchEngineTemplate | undefined | null): string {
  const defaultIcon = getDefaultSearchEngineIcon(engine);
  const icon = isFallbackSearchEngineIcon(engine?.icon) && defaultIcon
    ? defaultIcon
    : String(engine?.icon || '').trim() || defaultIcon || FALLBACK_SEARCH_ENGINE_ICON;
  return resolveExtensionAssetUrl(icon);
}

export function migrateSearchEngineTemplateIcon(engine: SearchEngineTemplate): SearchEngineTemplate {
  const defaultIcon = getDefaultSearchEngineIcon(engine);
  if (!defaultIcon || !isFallbackSearchEngineIcon(engine.icon)) {
    return engine;
  }
  return {
    ...engine,
    icon: defaultIcon,
  };
}

export function dedupeSearchEngines(searchEngines: unknown): DedupeSearchEnginesResult {
  const engines = Array.isArray(searchEngines) ? searchEngines : [];
  const seenIds = new Map<string, SearchEngineTemplate>();
  const seenUrls = new Map<string, SearchEngineTemplate>();
  const unique: SearchEngineTemplate[] = [];
  const duplicates: SearchEngineDuplicate[] = [];

  engines.forEach((rawEngine) => {
    if (!rawEngine || typeof rawEngine !== 'object') return;

    const engine = rawEngine as SearchEngineTemplate;
    const id = String(engine.id || '').trim().toLowerCase();
    const urlKey = normalizeSearchEngineUrlTemplate(engine.urlTemplate);

    if (id && seenIds.has(id)) {
      const kept = seenIds.get(id)!;
      duplicates.push({
        kept,
        removed: engine,
        reason: 'id',
        keptName: String(kept.name || kept.id || '已存在项'),
        duplicateName: String(engine.name || engine.id || '重复项'),
      });
      return;
    }

    if (urlKey && seenUrls.has(urlKey)) {
      const kept = seenUrls.get(urlKey)!;
      duplicates.push({
        kept,
        removed: engine,
        reason: 'urlTemplate',
        keptName: String(kept.name || kept.id || '已存在项'),
        duplicateName: String(engine.name || engine.id || '重复项'),
      });
      return;
    }

    unique.push(engine);
    if (id) seenIds.set(id, engine);
    if (urlKey) seenUrls.set(urlKey, engine);
  });

  return { engines: unique, duplicates };
}
