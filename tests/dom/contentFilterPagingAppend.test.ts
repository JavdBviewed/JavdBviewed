/**
 * @file contentFilterPagingAppend.test.ts
 * @description 自动翻页追加后的内容过滤增量扫描回归：
 *              JavBus 向 #waterfall 追加新卡时，列表功能的 appendObserver 显式通知内容过滤引擎
 *              （notifyItemsAppended），发行日期超过一年的旧卡追加后被隐藏、一年内的新卡保留；
 *              同一张卡二次 append 幂等（不重复处理、不抛错）；内容过滤子开关关闭时引擎
 *              内部短路（未装配即返回），追加卡不隐藏。
 * @module tests/dom
 */
import { afterEach, describe, expect, it } from 'vitest';
import { contentFilterManager } from '../../apps/extension/src/features/contentFilter';
import { createJavbusListFeatures } from '../../apps/extension/src/features/listEnhancement/content/javbusListFeatures';
import { STATE } from '../../apps/extension/src/features/contentState';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
import type { KeywordFilterRule } from '../../apps/extension/src/types';
import type { SitePage } from '../../apps/extension/src/features/siteSupport';
import type { InstallerContext } from '../../apps/extension/src/apps/content/installers/types';

/** 发行日期规则：隐藏「早于距今一年」的卡片（relative 日期按浏览器本地今天动态计算）。 */
function oldDateRule(): KeywordFilterRule {
  return {
    id: 'paging-old-date',
    name: '早于一年前',
    keyword: '',
    isRegex: false,
    caseSensitive: false,
    action: 'hide',
    enabled: true,
    fields: ['release-date'],
    releaseDateRange: { enabled: true, comparison: 'before', relative: { amount: 1, unit: 'year' } },
  };
}

/** 构造距今 yearsAgo 年前的日期（YYYY-MM-DD），保证规则命中不随用例运行日期漂移。 */
function shiftedDate(yearsAgo: number): string {
  const date = new Date();
  date.setFullYear(date.getFullYear() - yearsAgo);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

/** JavBus 列表卡形态：.photo-info 内含 <date>，引擎日期提取读 '.photo-info date'。 */
function dateCard(code: string, date: string): HTMLElement {
  const card = document.createElement('div');
  card.className = 'item';
  card.dataset.testId = code;
  card.innerHTML = `<a href="/${code}"><div class="photo-info"><span>${code}</span><date>${date}</date></div></a>`;
  return card;
}

function makeContext(): InstallerContext {
  return {
    siteId: 'javbus',
    pageInstanceId: 'paging-append-test',
    stateControlsEnabled: true,
    getCollectionRegistry: (() => []) as unknown as InstallerContext['getCollectionRegistry'],
    refreshStatuses: () => {},
  };
}

function makeListPage(root: HTMLElement): SitePage {
  return {
    snapshot: { kind: 'list', movies: [], coverage: 'partial' },
    bindings: { list: { root, filterExempt: false }, movies: [] },
  } as unknown as SitePage;
}

async function waitFor(fn: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!fn()) {
    if (Date.now() > deadline) throw new Error('waitFor timeout');
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}

async function tick(ms: number): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, ms));
}

describe('自动翻页追加后的内容过滤增量扫描', () => {
  afterEach(() => {
    contentFilterManager.destroy();
    document.body.innerHTML = '';
    STATE.settings = null;
  });

  it('JavBus 路径：追加的旧日期卡片被隐藏，新日期卡片保留', async () => {
    STATE.settings = { contentFilter: { keywordRules: [oldDateRule()] } } as any;
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.userExperience.enableContentFilter = true;
    const waterfall = document.createElement('div');
    waterfall.id = 'waterfall';
    document.body.appendChild(waterfall);
    await contentFilterManager.initialize();

    const handle = createJavbusListFeatures(makeContext(), settings);
    handle.update(makeListPage(waterfall));

    const oldCard = dateCard('OLD-1', shiftedDate(2));
    waterfall.appendChild(oldCard);
    await waitFor(() => oldCard.hasAttribute('data-filter-processed'));
    expect(oldCard.dataset.filterApplied).toBe('hide');
    expect(oldCard.style.display).toBe('none');
    expect(oldCard.classList.contains('content-filter-hidden')).toBe(true);

    const newCard = dateCard('NEW-1', shiftedDate(0));
    waterfall.appendChild(newCard);
    await waitFor(() => newCard.hasAttribute('data-filter-processed'));
    expect(newCard.style.display).not.toBe('none');
    expect(newCard.classList.contains('content-filter-hidden')).toBe(false);

    handle.dispose();
  });

  it('同一张卡二次 append 幂等：不重复处理、不抛错、隐藏态保持', async () => {
    STATE.settings = { contentFilter: { keywordRules: [oldDateRule()] } } as any;
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.userExperience.enableContentFilter = true;
    const waterfall = document.createElement('div');
    waterfall.id = 'waterfall';
    document.body.appendChild(waterfall);
    await contentFilterManager.initialize();

    const handle = createJavbusListFeatures(makeContext(), settings);
    handle.update(makeListPage(waterfall));

    const card = dateCard('DUP-1', shiftedDate(2));
    waterfall.appendChild(card);
    await waitFor(() => card.hasAttribute('data-filter-processed'));
    expect(card.style.display).toBe('none');

    // 二次 append 是「移除 + 插入」的移动：引擎已检守卫跳过，notifyItemsAppended 不再入队
    expect(() => waterfall.appendChild(card)).not.toThrow();
    await tick(80);
    expect(card.style.display).toBe('none');
    expect(card.classList.contains('content-filter-hidden')).toBe(true);
    expect(waterfall.querySelectorAll('[data-test-id="DUP-1"]')).toHaveLength(1);

    handle.dispose();
  });

  it('内容过滤子开关关闭：引擎内部短路，追加的旧卡不隐藏', async () => {
    STATE.settings = {
      contentFilter: { keywordRules: [oldDateRule()] },
      userExperience: { enableContentFilter: false },
    } as any;
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.userExperience.enableContentFilter = false;
    const waterfall = document.createElement('div');
    waterfall.id = 'waterfall';
    document.body.appendChild(waterfall);
    // 子开关关闭 = 引擎未装配（JavBus 侧 destroy / JAVDB 侧不 initialize），isInitialized=false

    const handle = createJavbusListFeatures(makeContext(), settings);
    handle.update(makeListPage(waterfall));

    const oldCard = dateCard('OFF-1', shiftedDate(2));
    waterfall.appendChild(oldCard);
    await tick(80);
    expect(oldCard.hasAttribute('data-filter-processed')).toBe(false);
    expect(oldCard.style.display).not.toBe('none');
    expect(oldCard.classList.contains('content-filter-hidden')).toBe(false);

    handle.dispose();
  });
});