/**
 * @file settingsGroupCollapse.test.ts
 * @description 设置页搜索引擎面板：分组折叠与搜索命中展开（F1 设计稿）
 * @module tests/dom
 *
 * 覆盖口径（设计稿 F1·设置页·搜索与分组折叠）：
 * 1. 搜索命中即自动展开命中分组并高亮命中行（走真实 reveal 链，不手抄高亮逻辑）；
 * 2. 折叠态隐藏行容器并在分组头显示条目数（注入真实 CSS，用计算样式验证隐藏）；
 * 3. 展开/折叠切换持久于页内（重渲染后保持）。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SearchEngineSettings } from '../../apps/extension/src/dashboard/tabs/settings/searchEngine/SearchEngineSettings';
import { STATE } from '../../apps/extension/src/dashboard/state';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
import {
  revealStoredSettingsSearchTarget,
  storeSettingsSearchTarget,
} from '../../apps/extension/src/features/settingsSearch';

vi.mock('../../apps/extension/src/dashboard/logger', () => ({
  logAsync: vi.fn(),
}));

/** 命中 JavDB 行的目标选择器（与 settingsSearchExtraItems 生成口径一致） */
const JAVDB_TARGET_SELECTOR = '[data-settings-search-target="search-engine:javdb"]';

/** 面板真实 CSS：注入 jsdom 后用计算样式验证折叠隐藏与卡片语言。
 *  jsdom 环境的全局 URL 会按文档 base 解析相对地址，这里用字符串路径绕开。 */
const SEARCH_ENGINE_CSS_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../apps/extension/src/dashboard/styles/05-pages/settings/searchEngine.css',
);

function seedDom(): void {
  // 外层 #search-engine-settings 与真实页面一致：面板 CSS 全部以它作用域，折叠隐藏规则依赖该祖先
  document.body.innerHTML = `
    <div id="search-engine-settings">
      <select id="search-engine-category-filter">
        <option value="all">全部</option>
        <option value="search">搜索</option>
        <option value="resource">资源站</option>
        <option value="subtitle">字幕</option>
      </select>
      <div id="search-engine-list"></div>
      <button id="add-search-engine"></button>
    </div>
  `;
}

function seedEngines(): void {
  STATE.settings = {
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
  } as any;
}

function createPanel(): SearchEngineSettings {
  const panel = new SearchEngineSettings();
  (panel as any).initializeElements();
  (panel as any).bindEvents();
  (panel as any).renderSearchEngines();
  return panel;
}

function groupOf(category: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`.search-engine-group[data-category="${category}"]`);
}

function clickGroupHead(category: string): void {
  groupOf(category)?.querySelector<HTMLButtonElement>('.search-engine-group-head')?.click();
}

function countTextOf(category: string): string {
  return groupOf(category)?.querySelector('.search-engine-group-count')?.textContent ?? '';
}

let styleEl: HTMLStyleElement | null = null;

beforeEach(() => {
  seedDom();
  seedEngines();
  // 注入真实 CSS：折叠隐藏靠 .is-collapsed 规则，计算样式必须基于真实样式表验证
  styleEl = document.createElement('style');
  styleEl.textContent = readFileSync(SEARCH_ENGINE_CSS_PATH, 'utf-8');
  document.head.appendChild(styleEl);
});

afterEach(() => {
  styleEl?.remove();
  styleEl = null;
  document.body.innerHTML = '';
  sessionStorage.clear();
});

describe('设置页搜索引擎分组折叠（F1）', () => {
  it('搜索命中折叠分组时自动展开命中分组并高亮命中行', async () => {
    createPanel();

    // 先折叠命中引擎所在分组
    clickGroupHead('search');
    expect(groupOf('search')?.classList.contains('is-collapsed')).toBe(true);

    // 模拟设置搜索命中：写入目标后走真实 reveal 链（等待→派发→高亮）
    storeSettingsSearchTarget({
      hash: '#tab-settings/search-engine-settings',
      targetSelector: JAVDB_TARGET_SELECTOR,
      title: 'JavDB',
    });
    await revealStoredSettingsSearchTarget({ waitMs: 300, highlightMs: 2000 });

    const group = groupOf('search');
    const row = document.querySelector<HTMLElement>(JAVDB_TARGET_SELECTOR);
    expect(group?.classList.contains('is-collapsed')).toBe(false);
    expect(row?.classList.contains('jdb-settings-search-highlight')).toBe(true);
    expect(group?.querySelector('.search-engine-group-caret')?.textContent).toBe('▾');
    expect(group?.querySelector('.search-engine-group-head')?.getAttribute('aria-expanded')).toBe('true');
    expect(countTextOf('search')).toBe('1 项');
  });

  it('折叠态隐藏行容器并在分组头显示条目数', () => {
    createPanel();

    // 展开态：条目数不带折叠后缀，行容器可见
    const searchGroup = groupOf('search');
    expect(countTextOf('search')).toBe('1 项');
    expect(searchGroup?.classList.contains('is-collapsed')).toBe(false);
    const expandedBody = searchGroup?.querySelector<HTMLElement>('.search-engine-group-body');
    expect(expandedBody).not.toBeNull();
    if (expandedBody) {
      expect(window.getComputedStyle(expandedBody).display).not.toBe('none');
    }

    clickGroupHead('search');

    // 折叠态：行容器 display:none，条目数带「已折叠」后缀，行仍保留在结构中
    const collapsedGroup = groupOf('search');
    expect(collapsedGroup?.classList.contains('is-collapsed')).toBe(true);
    expect(countTextOf('search')).toBe('1 项 · 已折叠');
    expect(collapsedGroup?.querySelector('.search-engine-group-caret')?.textContent).toBe('▸');
    expect(collapsedGroup?.querySelector('.search-engine-group-head')?.getAttribute('aria-expanded')).toBe('false');
    const collapsedBody = collapsedGroup?.querySelector<HTMLElement>('.search-engine-group-body');
    expect(collapsedBody).not.toBeNull();
    if (collapsedBody) {
      expect(window.getComputedStyle(collapsedBody).display).toBe('none');
    }
    expect(collapsedGroup?.querySelector(JAVDB_TARGET_SELECTOR)).not.toBeNull();
  });

  it('展开/折叠切换持久于页内，重渲染后保持', () => {
    const panel = createPanel();

    // 折叠后重渲染（与行隐藏/恢复、分类筛选切换同源路径），折叠态保持
    clickGroupHead('search');
    expect(groupOf('search')?.classList.contains('is-collapsed')).toBe(true);

    (panel as any).renderSearchEngines();
    expect(groupOf('search')?.classList.contains('is-collapsed')).toBe(true);
    expect(countTextOf('search')).toBe('1 项 · 已折叠');

    // 再展开后重渲染，展开态保持
    clickGroupHead('search');
    expect(groupOf('search')?.classList.contains('is-collapsed')).toBe(false);
    expect(countTextOf('search')).toBe('1 项');

    (panel as any).renderSearchEngines();
    expect(groupOf('search')?.classList.contains('is-collapsed')).toBe(false);
    expect(countTextOf('search')).toBe('1 项');
  });

  it('命中分组被分类筛选隐藏时恢复「全部」并高亮命中行', async () => {
    const filter = document.getElementById('search-engine-category-filter') as HTMLSelectElement;
    filter.value = 'subtitle';

    // 命中目标先落位，再初始化面板：渲染时读目标恢复筛选并展开命中分组
    storeSettingsSearchTarget({
      hash: '#tab-settings/search-engine-settings',
      targetSelector: JAVDB_TARGET_SELECTOR,
      title: 'JavDB',
    });
    createPanel();

    expect(filter.value).toBe('all');
    expect(groupOf('search')).not.toBeNull();
    expect(groupOf('search')?.classList.contains('is-collapsed')).toBe(false);

    await revealStoredSettingsSearchTarget({ waitMs: 300, highlightMs: 2000 });
    expect(document.querySelector(JAVDB_TARGET_SELECTOR)?.classList.contains('jdb-settings-search-highlight')).toBe(true);
  });
});