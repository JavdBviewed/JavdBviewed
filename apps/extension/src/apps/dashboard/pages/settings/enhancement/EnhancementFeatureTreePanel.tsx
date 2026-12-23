/**
 * @file EnhancementFeatureTreePanel.tsx
 * @description V4 左侧全量功能树：分组可折叠，行=图标+名称+「可用」胶囊+中文优先级胶囊+行内滑块开关；
 *              关闭卡灰名；不提供组级批量开关（Batch A / P3，对齐 enhancements-layout-demo V4 形态）。
 * @module apps/dashboard/pages/settings/enhancement
 */
import { useEffect, useState } from 'react';
import { Toggle } from '../../../../../ui/primitives/Toggle/Toggle';
import { ENHANCEMENT_FEATURE_META } from './_shared';
import {
  ENHANCEMENT_FEATURE_TABS,
  ENHANCEMENT_FEATURE_TREE,
  getFeaturePriorityBadge,
  type EnhancementFeatureNode,
  type EnhancementFeatureTabId,
} from './enhancementFeatureTree';
import type { EnhancementSettingsFormState } from './enhancementSettingsModel';

type FeatureTreePanelProps = {
  form: EnhancementSettingsFormState;
  selectedSlug: string | null;
  onSelect: (slug: string) => void;
  onToggle: (masterKey: string, value: boolean) => void;
};

function isNodeOn(node: EnhancementFeatureNode, form: EnhancementSettingsFormState): boolean {
  if (node.switchMode === 'alwaysOn') return true;
  // external：主开关是跨线路会话后端态（JAVDB_CROSSLINE:SET_ENABLED），树上按可达展示、不可切换
  if (node.switchMode === 'external') return true;
  // disabled：功能整体停用（如站点外观包），树上按关闭渲染且不可切换，不留「点了没反应」的入口
  if (!node.masterKey) return false;
  return !!form[node.masterKey as keyof EnhancementSettingsFormState];
}

function TreeRow({
  node,
  form,
  selected,
  onSelect,
  onToggle,
}: {
  node: EnhancementFeatureNode;
  form: EnhancementSettingsFormState;
  selected: boolean;
  onSelect: (slug: string) => void;
  onToggle: (masterKey: string, value: boolean) => void;
}) {
  const meta = ENHANCEMENT_FEATURE_META[node.title];
  const badge = getFeaturePriorityBadge(node.title);
  const on = isNodeOn(node, form);
  const switchable = node.switchMode !== 'alwaysOn' && !!node.masterKey;
  return (
    <div
      className={`enh-v4-tree-row${selected ? ' is-selected' : ''}${on ? '' : ' is-off'}`}
      data-enh-tree-slug={node.slug}
      role="option"
      aria-selected={selected}
      tabIndex={0}
      onClick={() => onSelect(node.slug)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onSelect(node.slug);
        }
      }}
    >
      <span className="enh-v4-tree-icon" aria-hidden="true">{meta?.icon || '⚙️'}</span>
      <span className="enh-v4-tree-name">{node.title}</span>
      <span className="enh-v4-tree-badges">
        <span className={`enh-v4-pill ${meta?.tone === 'neutral' ? 'is-neutral' : 'is-available'}`}>
          {meta?.status || '可用'}
        </span>
        {badge ? (
          <span className={`enh-v4-pill ${badge.tone === 'b-high' ? 'is-high' : 'is-idle'}`} title={badge.tooltip}>
            {badge.text}
          </span>
        ) : null}
      </span>
      <span className="enh-v4-tree-switch" onClick={(event) => event.stopPropagation()}>
        {switchable ? (
          <Toggle
            size="sm"
            checked={on}
            aria-label={`开启 ${node.title}`}
            title={
              node.switchMode === 'none'
                ? `该卡无单一总开关，行内开关代理控制「${node.masterKey}」子开关`
                : undefined
            }
            onChange={(event) => onToggle(node.masterKey as string, event.currentTarget.checked)}
            onKeyDown={(event) => {
              // 滑块本体聚焦时 Enter 等价 Space 切换；阻止冒泡到行（行 Enter=选中舞台）
              if (event.key === 'Enter') {
                event.preventDefault();
                event.stopPropagation();
                onToggle(node.masterKey as string, !on);
              }
            }}
          />
        ) : (
          <span
            className="enh-v4-switch-na"
            title={
              node.switchMode === 'external'
                ? '开关由跨线路会话后端控制，请在右侧卡片内切换'
                : node.switchMode === 'disabled'
                  ? '该功能已停用，开关不再生效'
                : '该卡恒开（卡内标注「始终开启」），无行内开关'
            }
          >—</span>
        )}
      </span>
    </div>
  );
}

export function EnhancementFeatureTreePanel({ form, selectedSlug, onSelect, onToggle }: FeatureTreePanelProps) {
  // 默认只展开第一个分组「列表页」，其余分组折叠，避免整页树一次铺满。
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(
      ENHANCEMENT_FEATURE_TABS.filter(({ tabId }) => tabId !== 'list').map(({ tabId }) => [tabId, true]),
    ),
  );
  const selectedTabId = ENHANCEMENT_FEATURE_TREE.find((node) => node.slug === selectedSlug)?.tabId;
  // 搜索直达或外部切位到已折叠分组的功能时，自动展开该分组，避免选中行藏在折叠区里。
  useEffect(() => {
    if (!selectedTabId) return;
    setCollapsed((current) => (current[selectedTabId] ? { ...current, [selectedTabId]: false } : current));
  }, [selectedTabId]);
  const toggleGroup = (tabId: EnhancementFeatureTabId) =>
    setCollapsed((current) => ({ ...current, [tabId]: !current[tabId] }));

  return (
    <aside className="enh-v4-tree" data-enh-v4="tree" aria-label="功能树">
      {ENHANCEMENT_FEATURE_TABS.map(({ tabId, label }) => {
        const nodes = ENHANCEMENT_FEATURE_TREE.filter((n) => n.tabId === tabId);
        const isCollapsed = !!collapsed[tabId];
        const onCount = nodes.filter((n) => isNodeOn(n, form)).length;
        return (
          <section key={tabId} className="enh-v4-tree-group" data-enh-tree-group={tabId}>
            <button
              type="button"
              className="enh-v4-tree-group-head"
              aria-expanded={!isCollapsed}
              onClick={() => toggleGroup(tabId)}
            >
              <span className="enh-v4-tree-caret" aria-hidden="true">{isCollapsed ? '▸' : '▾'}</span>
              <span className="enh-v4-tree-label">{label}</span>
              <span className="enh-v4-tree-count">{onCount}/{nodes.length}</span>
            </button>
            {!isCollapsed ? (
              <div className="enh-v4-tree-rows" role="listbox">
                {nodes.map((node) => (
                  <TreeRow
                    key={node.slug}
                    node={node}
                    form={form}
                    selected={selectedSlug === node.slug}
                    onSelect={onSelect}
                    onToggle={onToggle}
                  />
                ))}
              </div>
            ) : null}
          </section>
        );
      })}
    </aside>
  );
}
