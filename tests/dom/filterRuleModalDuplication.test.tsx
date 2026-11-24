/**
 * @file filterRuleModalDuplication.test.tsx
 * @description 关键词过滤规则编辑 modal 双份 id 回归锁（11-19-livetest-134 dupmodal 缺陷）：
 *   真机 134 实锤——bootstrap ensureModalsMounted 把整包 dashboard-modals.html（含旧版
 *   #filterRuleModal，0 尺寸隐藏但节点常驻）注入 #dashboard-modals-root；React 页
 *   （enhancement-settings ∈ reactFullPageIds，legacy 面板 init 已被跳过）打开规则编辑器后，
 *   #saveFilterRuleBtn / #modalInlineRuleFields 等 id 全页出现 2 份 → Playwright strict 歧义，
 *   G3「UI 保存→SW 广播→免刷新即时生效」链路无法自动化点保存（产品面亦为脏 DOM）。
 *   本锁断言：
 *   1) 旧版挂载彻底退场：partial 源不含 #filterRuleModal 与其字段 id（静态契约）；
 *   2) QA 自检期望表同步移除 filterRuleModal（否则缺框告警复发）；
 *   3) 模拟「legacy partial 常驻 + React 页渲染」全页 DOM：规则 modal 打开后
 *      #saveFilterRuleBtn / #modalInlineRuleFields / #modalInlineRuleName 全页唯一，
 *      且保存链路在新版节点上正常工作（行为不漂移）。
 *   页面渲染与 actions 层部分 mock 照 tests/dom/filterRuleDateValidation.test.tsx 先例。
 * @module tests/dom
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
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

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// 预热 toast 动态 import 链（actions 层 toast 内为动态 import，预载后按微任务决议）
await import('../../apps/extension/src/dashboard/ui/toast');

/** 部分 mock 动作层：仅替换加载/持久化缝，保留真实 toast（#messageContainer）。 */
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

const repoRoot = resolve(__dirname, '../..');
const modalsPartialPath = resolve(repoRoot, 'apps/extension/src/dashboard/partials/modals/dashboard-modals.html');
const selfCheckPath = resolve(repoRoot, 'apps/extension/src/dashboard/qa/selfCheck.ts');

/** 旧版 filter rule modal 独占 id（新版 React modal 语义相同但挂载不同；这些 id 必须只属于 React 一份）。 */
const LEGACY_ONLY_HOST_ID = 'filterRuleModal';
const SHARED_FIELD_IDS = [
  'saveFilterRuleBtn',
  'cancelFilterRuleBtn',
  'filterRuleModalTitle',
  'filterRuleModalClose',
  'modalInlineRuleName',
  'modalInlineRuleFields',
] as const;

let host: HTMLDivElement;
let modalsRoot: HTMLDivElement;
let root: Root;

async function mountPageLoaded(): Promise<void> {
  await act(async () => {
    root.render(createElement(EnhancementSettingsPage));
    for (let i = 0; i < 40; i++) {
      await Promise.resolve();
    }
  });
}

async function click(el: HTMLElement): Promise<void> {
  await act(async () => {
    el.click();
    for (let i = 0; i < 12; i++) {
      await Promise.resolve();
    }
  });
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function setMultiSelectValue(select: HTMLSelectElement, values: string[]): void {
  for (const opt of Array.from(select.options)) {
    opt.selected = values.includes(opt.value);
  }
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

/** 模拟 bootstrap.ensureModalsMounted：整包 legacy partial 常驻注入 #dashboard-modals-root。 */
function mountLegacyModalsPartial(): void {
  const html = readFileSync(modalsPartialPath, 'utf8');
  modalsRoot.innerHTML = html;
}

/** 打开内容过滤规则编辑器（先启用内容过滤，默认关闭）。 */
async function openRuleEditor(): Promise<void> {
  {
    // 不依赖默认值方向：已经是「开」就不点，避免翻默认后把开关点了个反向。
    const toggle = document.getElementById('enableContentFilter') as HTMLInputElement;
    if (!toggle.checked) await click(toggle);
  }
  const btn = document.getElementById('addFilterRule');
  expect(btn).not.toBeNull();
  await click(btn as HTMLElement);
  expect(document.querySelector('[data-enhancement-filter-rule-modal]')).not.toBeNull();
}

beforeEach(() => {
  document.body.innerHTML = '<div id="messageContainer"></div>';
  modalsRoot = document.createElement('div');
  modalsRoot.id = 'dashboard-modals-root';
  document.body.appendChild(modalsRoot);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  loadEnhancementSettingsForm.mockResolvedValue(structuredClone(DEFAULT_ENHANCEMENT_SETTINGS_FORM));
  loadLastAppliedActorTags.mockResolvedValue([]);
  readAiSelectedModelLabel.mockResolvedValue('');
  persistEnhancementForm.mockReset();
  persistEnhancementForm.mockResolvedValue({ ok: true });
});

afterEach(() => {
  vi.useRealTimers();
  act(() => {
    root.unmount();
  });
  host.remove();
  modalsRoot.remove();
  document.body.innerHTML = '';
});

describe('过滤规则 modal 双份 id 回归锁（dupmodal）', () => {
  it('静态契约：dashboard-modals.html 不再含旧版 filter rule modal（宿主 id + 独占字段 id 全部退场）', () => {
    const src = readFileSync(modalsPartialPath, 'utf8');
    expect(src, `旧版 modal 宿主仍在 partial：#${LEGACY_ONLY_HOST_ID}`).not.toContain(`id="${LEGACY_ONLY_HOST_ID}"`);
    for (const id of SHARED_FIELD_IDS) {
      expect(src, `partial 仍含共享 id：#${id}`).not.toContain(`id="${id}"`);
    }
    expect(src).not.toContain('id="modalInlineRuleEnabled"');
    expect(src).not.toContain('id="modalInlineRuleKeyword"');
  });

  it('QA 自检期望表同步退场：selfCheck.ts 不再把 filterRuleModal 列为必备 modal', () => {
    const src = readFileSync(selfCheckPath, 'utf8');
    expect(src).not.toContain("'filterRuleModal'");
  });

  it('全页 DOM：legacy partial 常驻 + React 规则编辑器打开后，共享 id 全页唯一且保存链路正常', async () => {
    mountLegacyModalsPartial();
    await mountPageLoaded();
    await openRuleEditor();

    // React 新版 modal 在位且唯一
    expect(document.querySelectorAll('[data-enhancement-filter-rule-modal]')).toHaveLength(1);
    // 全页唯一性：每个共享 id 只允许命中 React 那一份
    expect(document.getElementById(LEGACY_ONLY_HOST_ID)).toBeNull();
    for (const id of SHARED_FIELD_IDS) {
      expect(document.querySelectorAll(`#${id}`), `id 不唯一：#${id}`).toHaveLength(1);
    }
    // 唯一命中的节点必须挂在 React modal 之下（不是 legacy 根的 0 尺寸分身）
    const saveBtn = document.getElementById('saveFilterRuleBtn') as HTMLElement;
    expect(saveBtn.closest('[data-enhancement-filter-rule-modal]')).not.toBeNull();

    // 行为锁：在新版节点上完成一次有效保存（名称+关键词+字段），modal 关闭且规则入列表
    act(() => setInputValue(document.getElementById('modalInlineRuleName') as HTMLInputElement, 'dup锁规则'));
    act(() => setInputValue(document.getElementById('modalInlineRuleKeyword') as HTMLInputElement, 'abc'));
    act(() => setMultiSelectValue(document.getElementById('modalInlineRuleFields') as HTMLSelectElement, ['title']));
    await click(saveBtn);
    expect(document.querySelector('[data-enhancement-filter-rule-modal]')).toBeNull();
    expect(document.getElementById('filterRulesList')!.textContent).toContain('dup锁规则');
  });
});
