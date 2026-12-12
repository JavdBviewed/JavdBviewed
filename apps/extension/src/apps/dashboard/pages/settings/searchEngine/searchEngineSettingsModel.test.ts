/**
 * @file searchEngineSettingsModel.test.ts
 * @description 搜索引擎设置模型测试
 * @module apps/dashboard/pages/settings/searchEngine
 */
import { describe, expect, it } from 'vitest';
import {
  addSearchEngine,
  applySearchEngineFormToSettings,
  buildDefaultSearchEngineForm,
  dedupeEngineList,
  getVisibleEngines,
  isEngineCustomized,
  mapSettingsToSearchEngineForm,
  normalizeEngines,
  removeEngineFromForm,
  removeEngineAt,
  restoreEngineInForm,
  SEARCH_ENGINES_REMOVED_BUNDLED_IDS_FIELD,
  updateEngineAt,
  validateNewSearchEngine,
  validateSearchEngines,
} from './searchEngineSettingsModel';
import {
  createDefaultSearchEngines,
  DEFAULT_SEARCH_ENGINES,
} from '../../../../../features/externalSearch/domain/searchEngines';

describe('searchEngineSettingsModel', () => {
  it('normalizes and filters junk engines', () => {
    const engines = normalizeEngines([
      { id: 'javdb', name: 'JavDB', urlTemplate: 'https://javdb.com/{{ID}}', icon: 'assets/javdb.ico' },
      { id: 'bad', name: 'Bad', urlTemplate: 'https://example.com/{{ID}}', icon: '' },
      { id: 'g', name: 'G', urlTemplate: 'https://x.com/{{ID}}', icon: 'https://google.com/s2/favicons?domain=x' },
    ]);
    expect(engines).toHaveLength(1);
    expect(engines[0].id).toBe('javdb');
    expect(engines[0].enabled).toBe(true);
  });

  it('maps settings and applies back', () => {
    const form = mapSettingsToSearchEngineForm({
      searchEngines: [
        { id: 'custom', name: 'C', urlTemplate: 'https://c.test/{{ID}}', category: 'subtitle' },
      ],
    } as any);
    expect(form.engines[0].category).toBe('subtitle');
    const next = applySearchEngineFormToSettings({} as any, form);
    expect((next as any).searchEngines[0].name).toBe('C');
  });

  it('filters by category', () => {
    const form = mapSettingsToSearchEngineForm({
      searchEngines: [
        { id: 'a', name: 'A', urlTemplate: 'https://a/{{ID}}', category: 'search' },
        { id: 'b', name: 'B', urlTemplate: 'https://b/{{ID}}', category: 'subtitle' },
      ],
    } as any);
    form.categoryFilter = 'subtitle';
    expect(getVisibleEngines(form)).toHaveLength(1);
    expect(getVisibleEngines(form)[0].id).toBe('b');
  });

  it('validates placeholders', () => {
    expect(validateNewSearchEngine({ name: '', urlTemplate: '' }).ok).toBe(false);
    expect(validateNewSearchEngine({ name: 'X', urlTemplate: 'https://x.com/q' }).ok).toBe(false);
    expect(validateNewSearchEngine({ name: 'X', urlTemplate: 'https://x.com/{{ID}}' }).ok).toBe(true);

    const bad = validateSearchEngines([
      { id: '1', name: 'A', urlTemplate: '', icon: '', enabled: true, category: 'search' },
      { id: '2', name: 'B', urlTemplate: 'https://b', icon: '', enabled: true, category: 'search' },
    ]);
    expect(bad.isValid).toBe(false);
    expect(bad.warnings.length).toBeGreaterThan(0);
  });

  it('lets bundled engines be edited like custom ones and keeps their id', () => {
    const engines = normalizeEngines([
      { id: 'javdb', name: 'JavDB', urlTemplate: 'https://javdb.com/{{ID}}', enabled: true },
    ]);
    const next = updateEngineAt(engines, 0, {
      name: '我的 JavDB',
      urlTemplate: 'https://mirror.test/search/{{ID}}',
      category: 'resource',
      icon: 'assets/alternate-search.png',
      enabled: false,
    });
    expect(next[0]).toEqual(expect.objectContaining({
      id: 'javdb',
      name: '我的 JavDB',
      urlTemplate: 'https://mirror.test/search/{{ID}}',
      category: 'resource',
      icon: 'assets/alternate-search.png',
      enabled: false,
    }));
  });

  it('deletes bundled engines and reports the removed bundled id', () => {
    const engines = normalizeEngines([
      { id: 'javdb', name: 'JavDB', urlTemplate: 'https://javdb.com/{{ID}}' },
      { id: 'custom', name: 'C', urlTemplate: 'https://c/{{ID}}' },
    ]);
    const removedBundled = removeEngineAt(engines, 0);
    expect(removedBundled.engines.map(engine => engine.id)).toEqual(['custom']);
    expect(removedBundled.removedBundledId).toBe('javdb');

    const removedCustom = removeEngineAt(engines, 1);
    expect(removedCustom.engines).toHaveLength(1);
    expect(removedCustom.removedBundledId).toBeNull();
  });

  it('records deleted bundled ids in the form so the store does not add them back', () => {
    const form = buildDefaultSearchEngineForm();
    const javdbIndex = form.engines.findIndex(engine => engine.id === 'javdb');
    const next = removeEngineFromForm(form, javdbIndex);

    expect(next.engines.some(engine => engine.id === 'javdb')).toBe(false);
    expect(next.removedBundledIds).toEqual(['javdb']);

    const settings = applySearchEngineFormToSettings({} as any, next);
    expect((settings as any)[SEARCH_ENGINES_REMOVED_BUNDLED_IDS_FIELD]).toEqual(['javdb']);
    const roundTrip = mapSettingsToSearchEngineForm(settings);
    expect(roundTrip.removedBundledIds).toEqual(['javdb']);
    expect(roundTrip.engines.some(engine => engine.id === 'javdb')).toBe(false);
  });

  it('flags a bundled engine as customized once name, url or category differs and clears it after restore', () => {
    const form = buildDefaultSearchEngineForm();
    const javdbIndex = form.engines.findIndex(engine => engine.id === 'javdb');
    const builtin = form.engines[javdbIndex];
    expect(isEngineCustomized(builtin)).toBe(false);

    const edited = updateEngineAt(form.engines, javdbIndex, {
      name: '我的 JavDB',
      urlTemplate: 'https://mirror.test/search/{{ID}}',
      category: 'resource',
    });
    expect(isEngineCustomized(edited[javdbIndex])).toBe(true);
    expect(edited[javdbIndex].id).toBe('javdb');

    const restored = restoreEngineInForm({ ...form, engines: edited }, javdbIndex);
    expect(restored.engines[javdbIndex].name).toBe(builtin.name);
    expect(restored.engines[javdbIndex].urlTemplate).toBe(builtin.urlTemplate);
    expect(restored.engines[javdbIndex].category).toBe(builtin.category);
    expect(isEngineCustomized(restored.engines[javdbIndex])).toBe(false);
  });

  it('never flags custom engines as customized', () => {
    const [custom] = normalizeEngines([
      { id: 'private-site', name: 'Private', urlTemplate: 'https://private.test/{{ID}}' },
    ]);
    expect(isEngineCustomized(custom)).toBe(false);
  });

  it('builds the default form straight from the shipped engine table', () => {
    const form = buildDefaultSearchEngineForm();
    const shipped = createDefaultSearchEngines();

    expect(form.engines).toHaveLength(DEFAULT_SEARCH_ENGINES.length);
    expect(form.engines).toHaveLength(shipped.length);
    expect(form.engines.map(engine => engine.id)).toEqual(shipped.map(engine => engine.id));
    expect(form.engines.map(engine => engine.name)).toEqual(shipped.map(engine => engine.name));
    expect(form.engines.map(engine => engine.urlTemplate)).toEqual(shipped.map(engine => engine.urlTemplate));
    expect(form.engines.map(engine => engine.category)).toEqual(shipped.map(engine => engine.category));
    expect(form.engines.every(engine => engine.enabled)).toBe(true);
    expect(form.removedBundledIds).toEqual([]);
  });

  it('restores every shipped engine and drops user engines when rebuilding defaults', () => {
    const edited = buildDefaultSearchEngineForm();
    const javdbIndex = edited.engines.findIndex(engine => engine.id === 'javdb');
    const withEdit = removeEngineFromForm(edited, javdbIndex);
    const withCustom = addSearchEngine(withEdit.engines, {
      name: '我的站',
      urlTemplate: 'https://mine.test/search/{{ID}}',
    });
    const brokenForm = {
      ...withEdit,
      engines: updateEngineAt(
        withCustom.engines,
        withCustom.engines.findIndex(engine => engine.id === 'google'),
        { name: '改名后的 Google', enabled: false },
      ),
    };
    expect(brokenForm.engines.some(engine => engine.name === '我的站')).toBe(true);

    const restored = buildDefaultSearchEngineForm();
    expect(restored.engines.map(engine => engine.id)).toEqual(
      DEFAULT_SEARCH_ENGINES.map(engine => String(engine.id)),
    );
    expect(restored.engines.some(engine => engine.id === 'javdb')).toBe(true);
    expect(restored.engines.some(engine => engine.name === '我的站')).toBe(false);
    expect(restored.engines.some(engine => engine.name === '改名后的 Google')).toBe(false);
    expect(restored.removedBundledIds).toEqual([]);
  });

  it('keeps the enabled switch when restoring a single engine', () => {
    const form = buildDefaultSearchEngineForm();
    const googleIndex = form.engines.findIndex(engine => engine.id === 'google');
    const engines = updateEngineAt(form.engines, googleIndex, { enabled: false, name: '改过的' });
    const restored = restoreEngineInForm({ ...form, engines }, googleIndex);
    expect(restored.engines[googleIndex].name).toBe('Google');
    expect(restored.engines[googleIndex].enabled).toBe(false);
    expect(restored.engines).toHaveLength(form.engines.length);
  });

  it('adds and dedupes engines', () => {
    const base = normalizeEngines([
      { id: 'custom', name: 'C', urlTemplate: 'https://c.test/{{ID}}' },
    ]);
    const dup = addSearchEngine(base, {
      name: 'C2',
      urlTemplate: 'https://c.test/{{ID}}',
    });
    expect(dup.duplicate).toBeTruthy();

    const added = addSearchEngine(base, {
      name: 'New',
      urlTemplate: 'https://new.test/{{ID}}',
      category: 'resource',
    });
    expect(added.engines).toHaveLength(2);

    const deduped = dedupeEngineList([
      ...added.engines,
      { id: 'custom', name: 'dup', urlTemplate: 'https://other/{{ID}}', icon: '', enabled: true, category: 'search' },
    ]);
    expect(deduped.duplicates.length).toBeGreaterThan(0);
  });
});
