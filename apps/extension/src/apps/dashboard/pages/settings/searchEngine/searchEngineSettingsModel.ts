/**
 * @file searchEngineSettingsModel.ts
 * @description 搜索引擎设置纯数据模型：过滤、校验、增删改、去重、出厂默认比对与还原
 * @module apps/dashboard/pages/settings/searchEngine
 */
import {
  createDefaultSearchEngines,
  dedupeSearchEngines,
  findDefaultSearchEngine,
  filterSearchEnginesByCategory,
  getSearchEngineCategory,
  isBundledSearchEngine,
  normalizeSearchEngineUrlTemplate,
  resolveSearchEngineIcon,
  SEARCH_ENGINE_CATEGORY_OPTIONS,
  type SearchEngineCategory,
  type SearchEngineTemplate,
} from '../../../../../features/externalSearch/domain/searchEngines';
import { readStoredSettingsSearchTarget } from '../../../../../features/settingsSearch/ui/settingsSearchHighlight';
import type { ExtensionSettings } from '../../../../../types';

export type SearchEngineRow = SearchEngineTemplate & {
  id: string;
  name: string;
  urlTemplate: string;
  icon: string;
  enabled: boolean;
  category: SearchEngineCategory | string;
};

export type SearchEngineFormState = {
  engines: SearchEngineRow[];
  categoryFilter: string;
  /**
   * 被用户删掉的内置引擎 id：读设置时据此不再把出厂条目补回来。
   * 「恢复系统默认」会清空它，自定义项则不受影响。
   */
  removedBundledIds: string[];
};

/** 分类分组桶：分类值、显示名与待渲染行（行附带其在全量表中的位置） */
export interface SearchEngineCategoryBucket {
  category: string;
  label: string;
  entries: Array<{ engine: SearchEngineRow; index: number }>;
}

/** 设置搜索命中落位结果：对齐后的表单，以及命中引擎所属分类（可解析时） */
export interface SearchHitAlignment {
  form: SearchEngineFormState;
  hitCategory?: string;
}

export const DEFAULT_SEARCH_ENGINE_FORM: SearchEngineFormState = {
  engines: [],
  categoryFilter: 'all',
  removedBundledIds: [],
};

/** 设置里记录「被删掉的内置引擎 id」的字段名 */
export const SEARCH_ENGINES_REMOVED_BUNDLED_IDS_FIELD = 'searchEnginesRemovedBundledIds';

export const SEARCH_ENGINE_FILTER_OPTIONS = [
  { value: 'all', label: '全部' },
  ...SEARCH_ENGINE_CATEGORY_OPTIONS,
] as const;

export { SEARCH_ENGINE_CATEGORY_OPTIONS, isBundledSearchEngine, resolveSearchEngineIcon, getSearchEngineCategory };

/**
 * 从设置搜索目标选择器（search-engine:<id>）中还原引擎 id。
 * 目标选择器由设置搜索框生成，id 中的引号与反斜杠已转义，这里还原后再小写比对。
 */
export function extractSearchEngineIdFromTargetSelector(selector: string): string {
  const match = /\[data-settings-search-target="search-engine:((?:\\.|[^"\\])+)"\]/.exec(selector);
  if (!match) return '';
  return (match[1] || '').replace(/\\(["\\])/g, '$1').toLowerCase();
}

/**
 * 按分类把可见行分桶：分组顺序跟随官方分类选项，空分类不渲染。
 * 条目附带其在全量表中的位置，行编辑/删除按该位置寻址。
 */
export function buildSearchEngineCategoryBuckets(
  visibleEngines: SearchEngineRow[],
  allEngines: SearchEngineRow[],
): SearchEngineCategoryBucket[] {
  const buckets: SearchEngineCategoryBucket[] = SEARCH_ENGINE_CATEGORY_OPTIONS.map(option => ({
    category: option.value,
    label: option.label,
    entries: [],
  }));
  const bucketByCategory = new Map<string, SearchEngineCategoryBucket>(
    buckets.map(bucket => [bucket.category, bucket]),
  );

  visibleEngines.forEach(engine => {
    if (!engine) return;
    const bucket = bucketByCategory.get(getSearchEngineCategory(engine));
    if (!bucket) return;
    bucket.entries.push({ engine, index: allEngines.indexOf(engine) });
  });

  return buckets.filter(bucket => bucket.entries.length > 0);
}

/**
 * 设置搜索命中落位：读与 reveal 链同一份 sessionStorage 目标，
 * 命中引擎的分类被分类筛选隐藏时恢复「全部」，保证命中行可见；
 * 命中分类一并返回，调用方据此解除其折叠态。
 */
export function alignSearchHit(form: SearchEngineFormState): SearchHitAlignment {
  const target = readStoredSettingsSearchTarget();
  if (!target) return { form };
  const engineId = extractSearchEngineIdFromTargetSelector(target.targetSelector);
  if (!engineId) return { form };
  const engine = form.engines.find(item => String(item.id || '').trim().toLowerCase() === engineId);
  if (!engine) return { form };
  const category = getSearchEngineCategory(engine);
  const nextForm =
    form.categoryFilter !== 'all' && form.categoryFilter !== category
      ? { ...form, categoryFilter: 'all' }
      : form;
  return { form: nextForm, hitCategory: category };
}

const URL_PLACEHOLDER_RE = /\{\{\s*(?:id|fc2_id)\s*\}\}/i;

/**
 * 归一化「被删掉的内置引擎 id」列表
 */
export function normalizeRemovedBundledIds(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : [];
  const seen = new Set<string>();
  const result: string[] = [];
  list.forEach((item) => {
    const id = String(item || '').trim().toLowerCase();
    if (!id || !isBundledSearchEngine(id) || seen.has(id)) return;
    seen.add(id);
    result.push(id);
  });
  return result;
}

/**
 * 规范化引擎列表
 */
export function normalizeEngines(raw: unknown): SearchEngineRow[] {
  const list = Array.isArray(raw) ? raw : [];
  return list
    .filter((item): item is SearchEngineTemplate => !!item && typeof item === 'object')
    .filter((engine) => {
      if (engine.urlTemplate && String(engine.urlTemplate).includes('example.com')) return false;
      if (engine.icon && String(engine.icon).includes('google.com/s2/favicons')) return false;
      return true;
    })
    .map((engine, index) => ({
      ...engine,
      id: String(engine.id || `engine-${index}`),
      name: String(engine.name || ''),
      urlTemplate: String(engine.urlTemplate || ''),
      icon: String(engine.icon || ''),
      enabled: engine.enabled !== false,
      category: getSearchEngineCategory(engine),
    }));
}

/**
 * 从设置映射表单
 */
export function mapSettingsToSearchEngineForm(
  settings: Partial<ExtensionSettings> | null | undefined,
  categoryFilter = 'all',
): SearchEngineFormState {
  return {
    engines: normalizeEngines((settings as any)?.searchEngines),
    categoryFilter,
    removedBundledIds: normalizeRemovedBundledIds(
      (settings as any)?.[SEARCH_ENGINES_REMOVED_BUNDLED_IDS_FIELD],
    ),
  };
}

/**
 * 合并表单回设置
 */
export function applySearchEngineFormToSettings(
  current: ExtensionSettings,
  form: SearchEngineFormState,
): ExtensionSettings {
  const { engines } = dedupeSearchEngines(form.engines);
  return {
    ...current,
    searchEngines: engines,
    [SEARCH_ENGINES_REMOVED_BUNDLED_IDS_FIELD]: normalizeRemovedBundledIds(form.removedBundledIds),
  };
}

/**
 * 出厂默认表单：引擎列表就是代码里的出厂表（条数/名称/URL/图标/分类/启用/顺序全一致）
 */
export function buildDefaultSearchEngineForm(categoryFilter = 'all'): SearchEngineFormState {
  return {
    engines: normalizeEngines(createDefaultSearchEngines()),
    categoryFilter,
    removedBundledIds: [],
  };
}

/**
 * 这条内置项相对出厂默认被改过没有（名称 / URL 模板 / 分类 / 图标任一不同即算改过）
 *
 * 只看这四项：启用开关是日常操作，改了不算「这条被改坏」。
 * 非内置项恒为 false——它本来就没有出厂值可比。
 */
export function isEngineCustomized(engine: SearchEngineRow | SearchEngineTemplate): boolean {
  const preset = findDefaultSearchEngine(engine);
  if (!preset) return false;
  const nameChanged = String(engine.name || '').trim() !== String(preset.name || '').trim();
  const urlChanged =
    normalizeSearchEngineUrlTemplate(engine.urlTemplate)
    !== normalizeSearchEngineUrlTemplate(preset.urlTemplate);
  const categoryChanged = getSearchEngineCategory(engine) !== getSearchEngineCategory(preset);
  const iconChanged = String(engine.icon || '').trim() !== String(preset.icon || '').trim();
  return nameChanged || urlChanged || categoryChanged || iconChanged;
}

/**
 * 按分类过滤可见行
 */
export function getVisibleEngines(form: SearchEngineFormState): SearchEngineRow[] {
  return filterSearchEnginesByCategory(form.engines, form.categoryFilter) as SearchEngineRow[];
}

/**
 * 校验引擎列表
 */
export function validateSearchEngines(engines: SearchEngineRow[]): {
  isValid: boolean;
  errors: string[];
  warnings: string[];
} {
  const errors: string[] = [];
  const warnings: string[] = [];

  engines.forEach((engine) => {
    const name = engine.name || '未命名';
    if (engine.name && !engine.urlTemplate) {
      errors.push(`搜索引擎 "${name}" 缺少URL模板`);
    }
    if (engine.urlTemplate && !URL_PLACEHOLDER_RE.test(engine.urlTemplate)) {
      warnings.push(`搜索引擎 "${name}" 的URL模板中缺少 {{ID}} 或 {{FC2_ID}} 占位符`);
    }
  });

  return { isValid: errors.length === 0, errors, warnings };
}

/**
 * 校验新增引擎输入
 */
export function validateNewSearchEngine(input: {
  name: string;
  urlTemplate: string;
}): { ok: boolean; message?: string } {
  const name = input.name.trim();
  const urlTemplate = input.urlTemplate.trim();
  if (!name || !urlTemplate) {
    return { ok: false, message: '请填写搜索引擎名称和 URL 模板' };
  }
  if (!URL_PLACEHOLDER_RE.test(urlTemplate)) {
    return { ok: false, message: 'URL 模板需要包含 {{ID}} 或 {{FC2_ID}} 占位符' };
  }
  return { ok: true };
}

/**
 * 更新某一引擎字段（内置项与自定义项同一套规则：id 不动，其余字段都能改）
 */
export function updateEngineAt(
  engines: SearchEngineRow[],
  index: number,
  patch: Partial<SearchEngineRow>,
): SearchEngineRow[] {
  if (index < 0 || index >= engines.length) return engines;
  const current = engines[index];
  const next = [...engines];
  next[index] = {
    ...current,
    ...patch,
    id: current.id,
    enabled: patch.enabled !== undefined ? patch.enabled !== false : current.enabled,
    category: patch.category !== undefined
      ? getSearchEngineCategory({ ...current, category: patch.category })
      : current.category,
  };
  return next;
}

/**
 * 删除引擎：内置项与自定义项都能删
 *
 * 被删的是内置项时，同时回报它的 id——调用方把它记进 removedBundledIds，
 * 否则读设置时出厂表会把这条补回来。
 */
export function removeEngineAt(
  engines: SearchEngineRow[],
  index: number,
): { engines: SearchEngineRow[]; removedBundledId: string | null } {
  if (index < 0 || index >= engines.length) return { engines, removedBundledId: null };
  const removed = engines[index];
  const next = [...engines];
  next.splice(index, 1);
  return {
    engines: next,
    removedBundledId: isBundledSearchEngine(removed) ? String(removed.id || '').trim().toLowerCase() : null,
  };
}

/**
 * 表单级删除：列表去掉该条，内置项同时登记进 removedBundledIds
 */
export function removeEngineFromForm(
  form: SearchEngineFormState,
  index: number,
): SearchEngineFormState {
  const result = removeEngineAt(form.engines, index);
  if (!result.removedBundledId) {
    return { ...form, engines: result.engines };
  }
  return {
    ...form,
    engines: result.engines,
    removedBundledIds: normalizeRemovedBundledIds([
      ...form.removedBundledIds,
      result.removedBundledId,
    ]),
  };
}

/**
 * 单条还原：把该条恢复成出厂定义，位置不变，其余条目与删除记录不动
 *
 * 启用开关不跟着回到默认：它是日常开关，「已改」本来就不看它，还原也不该顺手替用户打开。
 */
export function restoreEngineInForm(
  form: SearchEngineFormState,
  index: number,
): SearchEngineFormState {
  if (index < 0 || index >= form.engines.length) return form;
  const current = form.engines[index];
  const preset = findDefaultSearchEngine(current);
  if (!preset) return form;
  const restored = normalizeEngines([preset])[0];
  if (!restored) return form;
  const engines = [...form.engines];
  engines[index] = { ...restored, enabled: current.enabled !== false };
  return {
    ...form,
    engines,
    removedBundledIds: form.removedBundledIds.filter(
      id => id !== String(current.id || '').trim().toLowerCase(),
    ),
  };
}

/**
 * 新增引擎并去重
 */
export function addSearchEngine(
  engines: SearchEngineRow[],
  input: {
    name: string;
    urlTemplate: string;
    icon?: string;
    category?: string;
  },
): {
  engines: SearchEngineRow[];
  duplicate?: { keptName: string; duplicateName: string };
} {
  const newEngine: SearchEngineRow = {
    id: `engine-${Date.now()}`,
    name: input.name.trim(),
    urlTemplate: input.urlTemplate.trim(),
    icon: (input.icon || 'assets/alternate-search.png').trim() || 'assets/alternate-search.png',
    enabled: true,
    category: input.category || 'search',
  };

  const deduped = dedupeSearchEngines([...engines, newEngine]);
  const duplicate = deduped.duplicates.find((item) => item.removed === newEngine);
  if (duplicate) {
    return {
      engines: engines,
      duplicate: {
        keptName: duplicate.keptName,
        duplicateName: duplicate.duplicateName,
      },
    };
  }

  return {
    engines: normalizeEngines(deduped.engines),
  };
}

/**
 * 对当前列表去重
 */
export function dedupeEngineList(engines: SearchEngineRow[]): {
  engines: SearchEngineRow[];
  duplicates: { keptName: string; duplicateName: string }[];
} {
  const result = dedupeSearchEngines(engines);
  return {
    engines: normalizeEngines(result.engines),
    duplicates: result.duplicates.map((d) => ({
      keptName: d.keptName,
      duplicateName: d.duplicateName,
    })),
  };
}
