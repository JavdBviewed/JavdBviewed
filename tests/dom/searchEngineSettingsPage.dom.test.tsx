/**
 * @file searchEngineSettingsPage.dom.test.tsx
 * @description 搜索引擎设置页：内置项可改可删、改过标「已改」、可单条还原、可整体恢复系统默认
 * @module tests/dom
 *
 * 立约原因（12-12 用户要求）：内置搜索引擎原来被锁成只读，删除还会弹「内置搜索引擎暂不支持删除」。
 * 现在内置项与自定义项同一套编辑/删除规则，另加「恢复系统默认」——它必须整体回到代码里的出厂表，
 * 所以本用例直接拿 DEFAULT_SEARCH_ENGINES 逐项比对，页面里再抄一份默认值的偷懒写法会被这条钉住。
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SearchEngineSettingsPage } from '../../apps/extension/src/apps/dashboard/pages/settings/searchEngine/SearchEngineSettingsPage';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
import { DEFAULT_SEARCH_ENGINES } from '../../apps/extension/src/features/externalSearch/domain/searchEngines';
import { SEARCH_ENGINE_CATEGORY_OPTIONS, type SearchEngineRow } from '../../apps/extension/src/apps/dashboard/pages/settings/searchEngine/searchEngineSettingsModel';

const persistStub = vi.hoisted(() => ({
  getSettings: vi.fn(),
  saveSettings: vi.fn(),
  syncDashboardState: vi.fn(),
}));

const showMessageStub = vi.hoisted(() => vi.fn());

/**
 * 只替换持久化缝：真实页面逻辑（表单、校验、去重、出厂比对）全部走真实实现。
 * 防抖保存换成同步执行，测试就不必和 1s 计时器赛跑。
 */
vi.mock('../../apps/extension/src/apps/dashboard/pages/settings/shared/settingsPersist', () => ({
  getSettings: persistStub.getSettings,
  saveSettings: persistStub.saveSettings,
  syncDashboardState: persistStub.syncDashboardState,
  useDebouncedSettingsSave: <T,>(options: { persist: (value: T) => Promise<unknown> }) => ({
    scheduleSave: (value: T) => {
      void options.persist(value);
    },
    flush: (value: T) => options.persist(value),
  }),
}));

vi.mock('../../apps/extension/src/dashboard/ui/toast', () => ({
  showMessage: showMessageStub,
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

/** 厂默认引擎表（页面「恢复系统默认」必须回到这份） */
const shippedEngines: SearchEngineRow[] = DEFAULT_SEARCH_ENGINES.map(engine => ({ ...engine })) as SearchEngineRow[];

/** 分组渲染的行序：行按分类分组排布（搜索 → 资源站 → 字幕），组内保持出厂表顺序 */
function groupOrderedIds(engines: SearchEngineRow[]): string[] {
  return SEARCH_ENGINE_CATEGORY_OPTIONS.flatMap(option =>
    engines
      .filter(engine => String(engine.category || 'search') === option.value)
      .map(engine => engine.id),
  );
}

/** 让已排队的微任务（读设置、保存、toast）全部落定 */
async function settle(): Promise<void> {
  await act(async () => {
    for (let round = 0; round < 12; round++) {
      await Promise.resolve();
    }
  });
}

async function mountPage(): Promise<void> {
  await act(async () => {
    root.render(createElement(SearchEngineSettingsPage));
  });
  await settle();
}

function rowOf(engineId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`#search-engine-list [data-engine-id="${engineId}"]`);
}

function rows(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('#search-engine-list [data-engine-id]'));
}

function rowIds(): string[] {
  return rows().map(row => String(row.dataset.engineId));
}

/** React 受控输入：走原型 setter 再派发 input，绕开 React 自己的 value 追踪 */
function typeInto(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function selectValue(select: HTMLSelectElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
  setter?.call(select, value);
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

function buttonByText(scope: ParentNode, text: string): HTMLButtonElement {
  const button = Array.from(scope.querySelectorAll<HTMLButtonElement>('button'))
    .find(node => (node.textContent || '').includes(text));
  if (!button) throw new Error(`找不到按钮：${text}`);
  return button;
}

/** 最后一次保存落库的 searchEngines */
function lastSavedEngines(): SearchEngineRow[] {
  const calls = persistStub.saveSettings.mock.calls;
  expect(calls.length).toBeGreaterThan(0);
  return (calls[calls.length - 1][0] as { searchEngines: SearchEngineRow[] }).searchEngines;
}

beforeEach(() => {
  document.body.innerHTML = '<div id="messageContainer"></div>';
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  persistStub.getSettings.mockReset();
  persistStub.saveSettings.mockReset();
  persistStub.syncDashboardState.mockReset();
  persistStub.saveSettings.mockResolvedValue(undefined);
  persistStub.syncDashboardState.mockResolvedValue(undefined);
  showMessageStub.mockReset();
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  host.remove();
  document.body.innerHTML = '';
});

describe('搜索引擎设置页：内置项可编辑可删除', () => {
  it('内置项的名称、URL、分类、图标与删除按钮都不再禁用', async () => {
    persistStub.getSettings.mockResolvedValue({
      ...DEFAULT_SETTINGS,
      searchEngines: shippedEngines,
    });

    await mountPage();

    const javdb = rowOf('javdb');
    expect(javdb).not.toBeNull();
    expect(javdb?.getAttribute('data-engine-bundled')).toBe('1');
    expect(javdb?.getAttribute('data-engine-customized')).toBe('0');
    expect(javdb?.querySelector<HTMLInputElement>('.name-input')?.disabled).toBe(false);
    expect(javdb?.querySelector<HTMLSelectElement>('.category-select')?.disabled).toBe(false);
    expect(javdb?.querySelector<HTMLInputElement>('.url-template-input')?.disabled).toBe(false);
    expect(javdb?.querySelector<HTMLInputElement>('.icon-url-input')?.disabled).toBe(false);
    expect(javdb?.querySelector<HTMLButtonElement>('.delete-engine')?.disabled).toBe(false);
    expect(javdb?.querySelector<HTMLButtonElement>('.delete-engine')?.title).toBe('删除');
  });

  it('删除内置项不再弹拦截提示，确认后从列表消失并把 id 记进删除清单', async () => {
    persistStub.getSettings.mockResolvedValue({
      ...DEFAULT_SETTINGS,
      searchEngines: shippedEngines,
    });

    await mountPage();
    const before = rowIds();
    expect(before).toContain('javdb');

    await act(async () => {
      rowOf('javdb')?.querySelector<HTMLButtonElement>('.delete-engine')?.click();
    });
    await settle();

    expect(rowOf('javdb')).toBeNull();
    expect(rowIds()).toEqual(before.filter(id => id !== 'javdb'));
    expect(
      showMessageStub.mock.calls.some(([message]) => String(message).includes('内置搜索引擎暂不支持删除')),
    ).toBe(false);

    const settings = persistStub.saveSettings.mock.calls.at(-1)?.[0] as {
      searchEnginesRemovedBundledIds: string[];
    };
    expect(settings.searchEnginesRemovedBundledIds).toEqual(['javdb']);
    expect(lastSavedEngines().some(engine => engine.id === 'javdb')).toBe(false);
  });

  it('改过字段的内置项标出「已改」，点「还原此项」回到代码默认且保留启用状态', async () => {
    persistStub.getSettings.mockResolvedValue({
      ...DEFAULT_SETTINGS,
      searchEngines: shippedEngines,
    });

    await mountPage();
    const javdb = rowOf('javdb');
    if (!javdb) throw new Error('缺少 javdb 行');

    await act(async () => {
      typeInto(javdb.querySelector<HTMLInputElement>('.name-input') as HTMLInputElement, '我的 JavDB');
    });
    await act(async () => {
      typeInto(
        javdb.querySelector<HTMLInputElement>('.url-template-input') as HTMLInputElement,
        'https://mirror.test/search/{{ID}}',
      );
    });
    await act(async () => {
      selectValue(javdb.querySelector<HTMLSelectElement>('.category-select') as HTMLSelectElement, 'resource');
    });
    await settle();

    const edited = rowOf('javdb');
    expect(edited?.getAttribute('data-engine-customized')).toBe('1');
    expect(edited?.querySelector('.engine-customized-badge')?.textContent).toContain('已改');
    expect(lastSavedEngines().find(engine => engine.id === 'javdb')?.name).toBe('我的 JavDB');

    await act(async () => {
      rowOf('javdb')?.querySelector<HTMLButtonElement>('.restore-engine-default')?.click();
    });
    await settle();

    const restored = rowOf('javdb');
    const preset = shippedEngines.find(engine => engine.id === 'javdb');
    expect(restored?.getAttribute('data-engine-customized')).toBe('0');
    expect(restored?.querySelector('.engine-customized-badge')).toBeNull();
    expect(restored?.querySelector<HTMLInputElement>('.name-input')?.value).toBe(preset?.name);
    expect(restored?.querySelector<HTMLInputElement>('.url-template-input')?.value).toBe(preset?.urlTemplate);
    expect(restored?.querySelector<HTMLSelectElement>('.category-select')?.value).toBe(preset?.category);
    expect(lastSavedEngines().find(engine => engine.id === 'javdb')?.name).toBe(preset?.name);
  });
});

describe('搜索引擎设置页：恢复系统默认', () => {
  /** 现状：javdb 被删掉、google 被改名关掉、另有一条自己的站 */
  function brokenSettings(): Record<string, unknown> {
    const engines = shippedEngines
      .filter(engine => engine.id !== 'javdb')
      .map(engine => (engine.id === 'google' ? { ...engine, name: '改名后的 Google', enabled: false } : engine))
      .concat([{
        id: 'private-site',
        name: '我的站',
        urlTemplate: 'https://mine.test/search/{{ID}}',
        icon: 'assets/alternate-search.png',
        enabled: true,
        category: 'search',
      }]);
    return {
      ...DEFAULT_SETTINGS,
      searchEngines: engines,
      searchEnginesRemovedBundledIds: ['javdb'],
    };
  }

  it('确认框写明会覆盖整页配置且不可撤销，取消后什么都不变', async () => {
    persistStub.getSettings.mockResolvedValue(brokenSettings());

    await mountPage();
    const before = rowIds();
    expect(before).not.toContain('javdb');
    expect(before).toContain('private-site');

    await act(async () => {
      document.querySelector<HTMLButtonElement>('#restore-search-engine-defaults')?.click();
    });

    const dialog = document.getElementById('restore-search-engine-defaults-modal');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain('会把本页所有搜索引擎配置恢复为系统内置默认，此操作不可撤销');

    await act(async () => {
      buttonByText(dialog as HTMLElement, '取消').click();
    });
    await settle();

    expect(document.getElementById('restore-search-engine-defaults-modal')).toBeNull();
    expect(rowIds()).toEqual(before);
    expect(persistStub.saveSettings).not.toHaveBeenCalled();
  });

  it('确认后列表整体回到代码里的出厂表，删掉的内置项回来、自定义项清掉', async () => {
    persistStub.getSettings.mockResolvedValue(brokenSettings());

    await mountPage();

    await act(async () => {
      document.querySelector<HTMLButtonElement>('#restore-search-engine-defaults')?.click();
    });
    await act(async () => {
      document.querySelector<HTMLButtonElement>('#confirm-restore-search-engine-defaults')?.click();
    });
    await settle();

    expect(rowIds()).toEqual(groupOrderedIds(shippedEngines));
    expect(rowIds()).toHaveLength(DEFAULT_SEARCH_ENGINES.length);
    expect(rowOf('javdb')).not.toBeNull();
    expect(rowOf('private-site')).toBeNull();

    const saved = lastSavedEngines();
    expect(saved.map(engine => engine.id)).toEqual(shippedEngines.map(engine => engine.id));
    expect(saved.map(engine => engine.name)).toEqual(shippedEngines.map(engine => engine.name));
    expect(saved.map(engine => engine.urlTemplate)).toEqual(shippedEngines.map(engine => engine.urlTemplate));
    expect(saved.map(engine => engine.category)).toEqual(shippedEngines.map(engine => engine.category));
    expect(saved.every(engine => engine.enabled !== false)).toBe(true);

    const savedSettings = persistStub.saveSettings.mock.calls.at(-1)?.[0] as {
      searchEnginesRemovedBundledIds: string[];
    };
    expect(savedSettings.searchEnginesRemovedBundledIds).toEqual([]);
    expect(showMessageStub).toHaveBeenCalledWith('搜索引擎已恢复为系统默认', 'success');
  });
});
