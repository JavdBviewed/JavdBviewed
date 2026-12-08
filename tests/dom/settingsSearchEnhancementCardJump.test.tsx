/**
 * @file settingsSearchEnhancementCardJump.test.tsx
 * @description 设置搜索命中「功能增强设置」里的某条嵌套设置时，必须把**真正拥有这条设置的那张功能卡**切上屏。
 *   V4 一页只显一张卡：命中项若只按分组切换就会落到组内第一卡，用户搜到了、那条设置却仍在没上屏的卡里
 *   （12-04 复核：#previewDelay ∈ 视频预览、#veEnableExternalEntryPanel ∈ 外部入口面板，都是组内非首卡）。
 *   本文件锁三组：
 *   1. 命中非首卡的控件 ⇒ 该卡被选中上屏，命中的控件就在这张卡里；
 *   2. 跨分组的非首卡同样直达，不停在原分组第一卡；
 *   3. 旧页级 hash / 只报分组的切位事件 ⇒ 仍落该组第一卡（向后兼容口径不许坏），卡名不认识时不误跳。
 *   子设置的无障碍可达性另见 enhancementCardDetailsA11y.test.tsx。
 * @module tests/dom
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_ENHANCEMENT_SETTINGS_FORM,
} from '../../apps/extension/src/apps/dashboard/pages/settings/enhancement/enhancementSettingsModel';
import {
  loadEnhancementSettingsForm,
  loadLastAppliedActorTags,
  persistEnhancementForm,
  readAiSelectedModelLabel,
} from '../../apps/extension/src/apps/dashboard/pages/settings/enhancement/enhancementSettingsActions';
import { EnhancementSettingsPage } from '../../apps/extension/src/apps/dashboard/pages/settings/enhancement/EnhancementSettingsPage';
import {
  ENHANCEMENT_FEATURE_TREE,
  encodeFeatureHash,
  findFeatureNodeByTitle,
  toDashboardHash,
} from '../../apps/extension/src/apps/dashboard/pages/settings/enhancement/enhancementFeatureTree';
import {
  ENHANCEMENT_ACTIVATE_SUBTAB_EVENT,
} from '../../apps/extension/src/features/settingsSearch/domain/enhancementActivation';
import {
  buildSettingsSearchIndex,
  findSettingsResults,
  resolveSettingsTarget,
  revealStoredSettingsSearchTarget,
  storeSettingsSearchTarget,
} from '../../apps/extension/src/features/settingsSearch';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** 只替换加载/落盘缝，保留真实卡片与页面路由逻辑。 */
vi.mock(
  '../../apps/extension/src/apps/dashboard/pages/settings/enhancement/enhancementSettingsActions',
  async (importOriginal) => {
    const actual = await importOriginal<
      typeof import('../../apps/extension/src/apps/dashboard/pages/settings/enhancement/enhancementSettingsActions')
    >();
    return {
      ...actual,
      loadEnhancementSettingsForm: vi.fn(),
      loadLastAppliedActorTags: vi.fn(),
      readAiSelectedModelLabel: vi.fn(),
      persistEnhancementForm: vi.fn(),
    };
  },
);

let host: HTMLDivElement;
let root: Root;

/** 挂载增强设置页并等「加载表单 → loading=false」的异步链在单个 act 内 settle。 */
async function mountPageLoaded(): Promise<void> {
  await act(async () => {
    root.render(createElement(EnhancementSettingsPage));
    for (let i = 0; i < 40; i++) {
      await Promise.resolve();
    }
  });
}

/** 上屏那张卡的卡名（舞台选中类由页面按卡名打在 section 上）。 */
function stageFeatureTitle(): string | null {
  return document.querySelector('section.enh-v4-stage-active')?.getAttribute('data-enhancement-feature') ?? null;
}

/** 左树里被选中的行 slug。 */
function selectedTreeSlug(): string | null {
  return document.querySelector('.enh-v4-tree-row.is-selected')?.getAttribute('data-enh-tree-slug') ?? null;
}

/** 用真实 partial 建索引，取出用户搜某条设置时排首位的命中项。 */
function firstSearchResult(query: string) {
  const html = fs.readFileSync(
    path.resolve(process.cwd(), 'apps/extension/src/dashboard/partials/tabs/settings-enhancement.html'),
    'utf8',
  );
  const index = buildSettingsSearchIndex([
    {
      pageId: 'enhancement-settings',
      pageTitle: '功能增强设置',
      hash: '#tab-settings/enhancement-settings',
      html,
    },
  ]);
  return findSettingsResults(index, query, 5)[0];
}

/** 走「存目标 → 导航 → 页面揭示」这段（搜索侧与页面侧之间只隔 sessionStorage 与 hash）。 */
async function jumpToTarget(targetSelector: string, title: string, hash: string): Promise<void> {
  storeSettingsSearchTarget({ hash, targetSelector, title });
  window.location.hash = hash;
  await act(async () => {
    const revealed = await revealStoredSettingsSearchTarget({ waitMs: 150, highlightMs: 30 });
    expect(revealed).toBe(true);
    for (let i = 0; i < 10; i++) {
      await Promise.resolve();
    }
  });
}

/** 走一遍「搜索命中 → 存目标 → 导航 → 页面揭示」的真实链路。 */
async function jumpToSearchHit(query: string): Promise<void> {
  const result = firstSearchResult(query);
  if (!result) {
    throw new Error(`索引没有命中「${query}」`);
  }
  const target = resolveSettingsTarget(result);
  await jumpToTarget(target.targetSelector, target.title, target.hash);
}

beforeEach(() => {
  document.body.innerHTML = '<div id="messageContainer"></div>';
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  loadEnhancementSettingsForm.mockResolvedValue(structuredClone(DEFAULT_ENHANCEMENT_SETTINGS_FORM));
  loadLastAppliedActorTags.mockResolvedValue([]);
  readAiSelectedModelLabel.mockResolvedValue('');
  persistEnhancementForm.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  act(() => {
    root.unmount();
  });
  host.remove();
  document.body.innerHTML = '';
  sessionStorage.clear();
  localStorage.clear();
  window.location.hash = '';
});

describe('设置搜索命中嵌套设置 → 真正拥有它的功能卡上屏', () => {
  it('搜「预览延迟时间」命中视频预览卡的输入框：该卡上屏，命中的控件就在这张卡里', async () => {
    await mountPageLoaded();
    // 起始态：默认落列表页分组第一卡。此时那条设置虽在 DOM 里，却不在上屏的卡里。
    // 12-08：列表页第一卡换成「列表增强总闸」，这里不写死卡名，跟功能树取组内第一卡。
    expect(stageFeatureTitle()).toBe(ENHANCEMENT_FEATURE_TREE.find((node) => node.tabId === 'list')?.title);
    expect(document.querySelector('section[data-enhancement-feature="视频预览"]')?.classList.contains('enh-v4-stage-active')).toBe(false);

    const hit = firstSearchResult('预览延迟时间');
    expect(hit?.targetSelector).toBe('#previewDelay');
    await jumpToSearchHit('预览延迟时间');

    expect(stageFeatureTitle()).toBe('视频预览');
    const stage = document.querySelector('section.enh-v4-stage-active');
    const delay = document.getElementById('previewDelay');
    expect(stage?.contains(delay ?? null)).toBe(true);
    // 卡名 → slug 由功能树派生，页面与搜索侧不各存一份映射
    expect(selectedTreeSlug()).toBe(findFeatureNodeByTitle('视频预览')?.slug);
    // 地址栏落的就是这张卡的地址（编解码走页面同一套函数，不另抄字面量）
    expect(window.location.hash).toBe(toDashboardHash(encodeFeatureHash('video-preview')));
    // 被切走的卡不再上屏
    expect(document.querySelector('section[data-enhancement-feature="内容过滤"]')?.classList.contains('enh-v4-stage-active')).toBe(false);
  });

  it('跨分组的非首卡（影片页「外部入口面板」）同样直达，不停在该组第一卡', async () => {
    await mountPageLoaded();
    const firstOfVideo = ENHANCEMENT_FEATURE_TREE.find((node) => node.tabId === 'video');
    expect(firstOfVideo?.title).toBe('详情页增强');

    await jumpToTarget('#veEnableExternalEntryPanel', '启用外部入口面板', '#tab-settings/enhancement-settings');

    expect(stageFeatureTitle()).toBe('外部入口面板');
    expect(selectedTreeSlug()).toBe('external-entry-panel');
    expect(window.location.hash).toBe(toDashboardHash(encodeFeatureHash('external-entry-panel')));
    const stage = document.querySelector('section.enh-v4-stage-active');
    expect(stage?.contains(document.getElementById('veEnableExternalEntryPanel') ?? null)).toBe(true);
  });
});

describe('旧页级口径向后兼容（只报分组仍落组内第一卡）', () => {
  it('挂载前地址栏是 #tab-settings/enhancement-settings/video → 落到影片页分组第一卡', async () => {
    window.location.hash = '#tab-settings/enhancement-settings/video';
    await mountPageLoaded();

    const firstOfVideo = ENHANCEMENT_FEATURE_TREE.find((node) => node.tabId === 'video');
    expect(firstOfVideo).toBeTruthy();
    expect(stageFeatureTitle()).toBe(firstOfVideo?.title);
    expect(selectedTreeSlug()).toBe(firstOfVideo?.slug);
  });

  it('切位事件只带分组（旧跨页跳转）→ 该组第一卡，不因带卡名的新口径而改变', async () => {
    await mountPageLoaded();
    expect(stageFeatureTitle()).toBe(ENHANCEMENT_FEATURE_TREE.find((node) => node.tabId === 'list')?.title);

    await act(async () => {
      window.dispatchEvent(new CustomEvent(ENHANCEMENT_ACTIVATE_SUBTAB_EVENT, { detail: { subtab: 'other' } }));
      for (let i = 0; i < 10; i++) {
        await Promise.resolve();
      }
    });

    const firstOfOther = ENHANCEMENT_FEATURE_TREE.find((node) => node.tabId === 'other');
    expect(stageFeatureTitle()).toBe(firstOfOther?.title);
    expect(selectedTreeSlug()).toBe(firstOfOther?.slug);
    // 旧口径写的还是分组记忆（enhancementSubtab 键值口径不变）
    expect(localStorage.getItem('enhancementSubtab')).toBe(firstOfOther?.tabId);
  });

  it('切位事件带不认识的卡名且没有分组 → 原地不动，不误跳', async () => {
    await mountPageLoaded();
    const before = stageFeatureTitle();

    await act(async () => {
      window.dispatchEvent(new CustomEvent(ENHANCEMENT_ACTIVATE_SUBTAB_EVENT, { detail: { enhancementFeature: '没这张卡' } }));
      for (let i = 0; i < 10; i++) {
        await Promise.resolve();
      }
    });

    expect(stageFeatureTitle()).toBe(before);
  });
});
