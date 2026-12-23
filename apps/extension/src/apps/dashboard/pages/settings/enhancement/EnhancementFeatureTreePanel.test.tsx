/**
 * @vitest-environment jsdom
 * @file EnhancementFeatureTreePanel.test.tsx
 * @description V4 左树行内开关：滑块形态（role=switch/aria-checked）、Space 原生切换、
 *              Enter 键盘切换不冒泡选中、非可切行占位「—」、行内元素顺序（图标+名称+胶囊+开关右对齐）
 * @module apps/dashboard/pages/settings/enhancement
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EnhancementFeatureTreePanel } from './EnhancementFeatureTreePanel';
import { ENHANCEMENT_FEATURE_TREE, findFeatureNodeBySlug } from './enhancementFeatureTree';
import type { EnhancementSettingsFormState } from './enhancementSettingsModel';

const switchableNode = ENHANCEMENT_FEATURE_TREE.find(
  (n) => n.switchMode !== 'alwaysOn' && n.switchMode !== 'external' && !!n.masterKey,
)!;
const alwaysOnNode = ENHANCEMENT_FEATURE_TREE.find((n) => n.switchMode === 'alwaysOn')!;

let root: Root | null = null;
let container: HTMLElement;

function mountPanel(form: Partial<Record<string, boolean>>, handlers: {
  onSelect?: (slug: string) => void;
  onToggle?: (masterKey: string, value: boolean) => void;
}, options: { expandAll?: boolean } = {}) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(
      createElement(EnhancementFeatureTreePanel, {
        form: form as EnhancementSettingsFormState,
        selectedSlug: switchableNode.slug,
        onSelect: handlers.onSelect ?? (() => {}),
        onToggle: handlers.onToggle ?? (() => {}),
      }),
    );
  });
  if (options.expandAll !== false) {
    for (const head of Array.from(container.querySelectorAll<HTMLButtonElement>('.enh-v4-tree-group-head'))) {
      if (head.getAttribute('aria-expanded') === 'false') {
        act(() => head.click());
      }
    }
  }
}

function rowOf(node: (typeof ENHANCEMENT_FEATURE_TREE)[number]): HTMLElement {
  const row = container.querySelector(`[data-enh-tree-slug="${node.slug}"]`);
  if (!row) throw new Error(`树行缺失：${node.slug}`);
  return row as HTMLElement;
}

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
});

describe('EnhancementFeatureTreePanel 行内滑块开关', () => {
  it('可切换行渲染 role=switch 滑块（非原生 checkbox 方框），aria-checked 跟随表单值', () => {
    mountPanel({ [switchableNode.masterKey!]: true }, {});
    const row = rowOf(switchableNode);
    expect(row.querySelector('input.enh-v4-mini-switch')).toBeNull();
    const sw = row.querySelector('.enh-v4-tree-switch input[role="switch"]') as HTMLInputElement | null;
    expect(sw, '行内开关应为 Toggle 滑块（role=switch）').not.toBeNull();
    expect(sw!.checked).toBe(true);
    expect(sw!.getAttribute('aria-label')).toContain(switchableNode.title);
    // 滑块轨道+拇指结构存在（与卡片区同款 Toggle 形态）
    expect(row.querySelectorAll('.enh-v4-tree-switch span').length).toBeGreaterThanOrEqual(2);
  });

  it('行内元素顺序：图标 → 名称 → 胶囊 → 开关（开关列右对齐）', () => {
    mountPanel({ [switchableNode.masterKey!]: false }, {});
    const row = rowOf(switchableNode);
    const classes = Array.from(row.children)
      .map((el) => (el as HTMLElement).className.replace('enh-v4-tree-', ''))
      .join(',');
    expect(classes).toBe('icon,name,badges,switch');
  });

  it('鼠标点击滑块：onChange 携带 masterKey 与新值，且不改选中舞台', () => {
    const onToggle = vi.fn();
    const onSelect = vi.fn();
    mountPanel({ [switchableNode.masterKey!]: false }, { onToggle, onSelect });
    const sw = rowOf(switchableNode).querySelector('input[role="switch"]') as HTMLInputElement;
    act(() => {
      sw.click();
    });
    expect(onToggle).toHaveBeenCalledWith(switchableNode.masterKey, true);
    expect(onSelect, '点击开关不应触发行选中').not.toHaveBeenCalled();
  });

  it('键盘：滑块聚焦 Enter 等价切换（阻止冒泡不选中）；Space 走原生 click 路径', () => {
    const onToggle = vi.fn();
    const onSelect = vi.fn();
    mountPanel({ [switchableNode.masterKey!]: true }, { onToggle, onSelect });
    const sw = rowOf(switchableNode).querySelector('input[role="switch"]') as HTMLInputElement;
    act(() => {
      sw.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(onToggle).toHaveBeenCalledWith(switchableNode.masterKey, false);
    expect(onSelect, 'Enter 切开关不应冒泡为行选中').not.toHaveBeenCalled();

    onToggle.mockClear();
    act(() => {
      sw.dispatchEvent(
        new MouseEvent('click', { bubbles: true }),
      );
    });
    expect(onToggle, 'Space/点击共用 click→change 切换路径').toHaveBeenCalledWith(switchableNode.masterKey, !true);
  });

  it('恒开/后端态项渲染占位「—」，不出滑块（全量遍历，防个例假绿）', () => {
    mountPanel({}, {});
    const naNodes = ENHANCEMENT_FEATURE_TREE.filter(
      (n) => n.switchMode === 'alwaysOn' || n.switchMode === 'external' || !n.masterKey,
    );
    expect(naNodes.length).toBeGreaterThanOrEqual(3);
    for (const node of naNodes) {
      const row = rowOf(node);
      expect(row.querySelector('input[role="switch"]'), `${node.slug}：不可切行不应出滑块`).toBeNull();
      expect(row.querySelector('.enh-v4-switch-na')?.textContent, `${node.slug}：应渲染「—」占位`).toBe('—');
    }
  });

  it('默认只展开列表页分组，其余分组折叠；点击分组头可展开', () => {
    mountPanel({}, {}, { expandAll: false });
    const listHead = container.querySelector<HTMLButtonElement>('[data-enh-tree-group="list"] .enh-v4-tree-group-head');
    const videoHead = container.querySelector<HTMLButtonElement>('[data-enh-tree-group="video"] .enh-v4-tree-group-head');
    expect(listHead?.getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelector('[data-enh-tree-group="list"] [data-enh-tree-slug]')).not.toBeNull();
    expect(videoHead?.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('[data-enh-tree-group="video"] [data-enh-tree-slug]')).toBeNull();
    expect(container.querySelector('[data-enh-tree-group="actor"] [data-enh-tree-slug]')).toBeNull();
    act(() => videoHead!.click());
    expect(videoHead?.getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelector('[data-enh-tree-group="video"] [data-enh-tree-slug]')).not.toBeNull();
  });

  it('「列表显示控制」行内不可滑（用户报障 11-20：卡头恒开，行内只出「—」）', () => {
    mountPanel({ enableContainerExpansion: true }, {});
    const row = rowOf(findFeatureNodeBySlug('list-display-control')!);
    expect(row.querySelector('input[role="switch"]'), '恒开卡行内不得渲染可动滑块').toBeNull();
    expect(row.querySelector('.enh-v4-switch-na')?.textContent).toBe('—');
  });

  it('可切行渲染滑块的正反集合 = 注册表 switchMode 可切口径（none 代理行也可切）', () => {
    mountPanel({}, {});
    for (const node of ENHANCEMENT_FEATURE_TREE) {
      const hasSwitch = !!rowOf(node).querySelector('input[role="switch"]');
      const switchable = node.switchMode !== 'alwaysOn' && node.switchMode !== 'external' && !!node.masterKey;
      expect(hasSwitch, `${node.slug}：可切口径与渲染不一致（switchMode=${node.switchMode}）`).toBe(switchable);
    }
  });
});
