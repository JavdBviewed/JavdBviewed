/**
 * @file settingsGroupCollapseReact.test.tsx
 * @description 搜索引擎设置 React 页：分组折叠与搜索命中展开（F1 设计稿）
 * @module tests/dom
 *
 * 覆盖口径（与 legacy 面板测试 tests/dom/settingsGroupCollapse.test.ts 同源）：
 * 1. 分组卡片：头部有 caret ▾/▸、分类名与条目数，折叠态隐藏行容器；
 * 2. 搜索命中：走真实 reveal 链展开命中分组并高亮命中行；
 * 3. 命中分组被分类筛选隐藏时恢复「全部」；
 * 4. 折叠态为页内内存（重渲染与组件重挂载后保持，不写存储）。
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  SearchEngineSettingsPage,
  searchEngineCollapsedGroups,
} from '../../apps/extension/src/apps/dashboard/pages/settings/searchEngine/SearchEngineSettingsPage';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
import {
  revealStoredSettingsSearchTarget,
  storeSettingsSearchTarget,
} from '../../apps/extension/src/features/settingsSearch';

const persistStub = vi.hoisted(() => ({
  getSettings: vi.fn(),
  saveSettings: vi.fn(),
  syncDashboardState: vi.fn(),
}));

const showMessageStub = vi.hoisted(() => vi.fn());

/**
 * 只替换持久化缝：真实页面逻辑（分组、折叠、命中落位）全部走真实实现。
 * 防抖保存换成同步执行，测试不必和 1s 计时器赛跑。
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

/** 命中 JavDB 行的目标选择器（与设置搜索框生成口径一致） */
const JAVDB_TARGET_SELECTOR = '[data-settings-search-target="search-engine:javdb"]';

let host: HTMLDivElement;
let root: Root;

function seedSettings(): void {
  persistStub.getSettings.mockReset();
  persistStub.saveSettings.mockReset();
  persistStub.syncDashboardState.mockReset();
  persistStub.saveSettings.mockResolvedValue(undefined);
  persistStub.syncDashboardState.mockResolvedValue(undefined);
  persistStub.getSettings.mockResolvedValue({
    ...DEFAULT_SETTINGS,
    searchEngines: [
      {
        id: 'javdb',
        name: 'JavDB',
        icon: 'assets/javdb.ico',
        urlTemplate: 'https://javdb.com/search?q={{ID}}&f=all',
        category: 'search',
      },
      {
        id: 'private-subtitle',
        name: 'Private Subtitle',
        icon: 'assets/alternate-search.png',
        urlTemplate: 'https://subtitle.test/search?q={{ID}}',
        category: 'subtitle',
      },
    ],
  });
}

/** 让已排队的微任务（读设置、保存）全部落定 */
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

function groupOf(category: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-search-engine-group="${category}"]`);
}

function headOf(category: string): HTMLButtonElement | null {
  return groupOf(category)?.querySelector<HTMLButtonElement>('button[aria-expanded]') ?? null;
}

function caretOf(category: string): string {
  return groupOf(category)?.querySelector('[data-search-engine-group-caret]')?.textContent ?? '';
}

function countTextOf(category: string): string {
  return groupOf(category)?.querySelector('[data-search-engine-group-count]')?.textContent ?? '';
}

function rowOf(engineId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`#search-engine-list [data-engine-id="${engineId}"]`);
}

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

beforeEach(() => {
  searchEngineCollapsedGroups.clear();
  seedSettings();
  showMessageStub.mockReset();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  host.remove();
  document.body.innerHTML = '';
  sessionStorage.clear();
});

describe('搜索引擎设置 React 页：分组折叠（F1）', () => {
  it('行按分类分组渲染：分组头有 caret、分类名与条目数，行在分组体内', async () => {
    await mountPage();

    const searchGroup = groupOf('search');
    const subtitleGroup = groupOf('subtitle');
    expect(searchGroup).not.toBeNull();
    expect(subtitleGroup).not.toBeNull();

    expect(caretOf('search')).toBe('▾');
    expect(headOf('search')?.getAttribute('aria-expanded')).toBe('true');
    expect(countTextOf('search')).toBe('1 项');
    expect(searchGroup?.querySelector('[data-engine-id="javdb"]')).not.toBeNull();
    expect(subtitleGroup?.querySelector('[data-engine-id="private-subtitle"]')).not.toBeNull();
  });

  it('折叠态隐藏行容器，分组头显示条目数与「已折叠」后缀', async () => {
    await mountPage();

    await act(async () => {
      headOf('search')?.click();
    });
    await settle();

    expect(caretOf('search')).toBe('▸');
    expect(headOf('search')?.getAttribute('aria-expanded')).toBe('false');
    expect(countTextOf('search')).toBe('1 项 · 已折叠');
    const body = groupOf('search')?.querySelector<HTMLElement>('[data-search-engine-group-body]');
    expect(body?.classList.contains('hidden')).toBe(true);
    // 折叠只是隐藏，行仍保留在结构中
    expect(rowOf('javdb')).not.toBeNull();

    await act(async () => {
      headOf('search')?.click();
    });
    await settle();

    expect(caretOf('search')).toBe('▾');
    expect(countTextOf('search')).toBe('1 项');
    expect(groupOf('search')?.querySelector<HTMLElement>('[data-search-engine-group-body]')?.classList.contains('hidden')).toBe(false);
  });

  it('折叠态持久于页内：重渲染与组件重挂载后保持，不写存储', async () => {
    await mountPage();

    await act(async () => {
      headOf('search')?.click();
    });
    await settle();
    expect(countTextOf('search')).toBe('1 项 · 已折叠');

    // 触发行重渲染（受控输入）：折叠态保持
    await act(async () => {
      typeInto(rowOf('javdb')?.querySelector<HTMLInputElement>('.name-input') as HTMLInputElement, '我的 JavDB');
    });
    await settle();
    expect(countTextOf('search')).toBe('1 项 · 已折叠');

    // 组件重挂载（页内 hash 导航同路径）：折叠态来自模块级内存 Map，依然保持
    await act(async () => {
      root.unmount();
    });
    root = createRoot(host);
    await mountPage();
    expect(countTextOf('search')).toBe('1 项 · 已折叠');

    // 折叠态不写存储：sessionStorage/localStorage 里没有分组折叠键
    const storedKeys = [...Object.keys(sessionStorage), ...Object.keys(localStorage)];
    expect(storedKeys.some(key => key.toLowerCase().includes('collapse'))).toBe(false);
  });

  it('搜索命中折叠分组时自动展开命中分组并高亮命中行', async () => {
    await mountPage();

    // 先折叠命中引擎所在分组
    await act(async () => {
      headOf('search')?.click();
    });
    await settle();
    expect(headOf('search')?.getAttribute('aria-expanded')).toBe('false');

    // 模拟设置搜索命中：写入目标后走真实 reveal 链（等待→派发→高亮）
    storeSettingsSearchTarget({
      hash: '#tab-settings/search-engine-settings',
      targetSelector: JAVDB_TARGET_SELECTOR,
      title: 'JavDB',
    });
    await act(async () => {
      await revealStoredSettingsSearchTarget({ waitMs: 300, highlightMs: 2000 });
    });
    await settle();

    expect(headOf('search')?.getAttribute('aria-expanded')).toBe('true');
    expect(caretOf('search')).toBe('▾');
    expect(countTextOf('search')).toBe('1 项');
    const body = groupOf('search')?.querySelector<HTMLElement>('[data-search-engine-group-body]');
    expect(body?.classList.contains('hidden')).toBe(false);
    expect(rowOf('javdb')?.classList.contains('jdb-settings-search-highlight')).toBe(true);
  });

  it('命中分组被分类筛选隐藏时恢复「全部」并高亮命中行', async () => {
    storeSettingsSearchTarget({
      hash: '#tab-settings/search-engine-settings',
      targetSelector: JAVDB_TARGET_SELECTOR,
      title: 'JavDB',
    });
    await mountPage();

    // 命中目标先落位，再把分类筛选切到隐藏命中引擎的分类：落位逻辑恢复「全部」
    const filter = document.getElementById('search-engine-category-filter') as HTMLSelectElement;
    await act(async () => {
      selectValue(filter, 'subtitle');
    });
    await settle();

    expect(filter.value).toBe('all');
    expect(rowOf('javdb')).not.toBeNull();

    await act(async () => {
      await revealStoredSettingsSearchTarget({ waitMs: 300, highlightMs: 2000 });
    });
    await settle();

    expect(rowOf('javdb')?.classList.contains('jdb-settings-search-highlight')).toBe(true);
  });
});