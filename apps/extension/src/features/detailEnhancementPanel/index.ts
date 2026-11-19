/**
 * @file index.ts
 * @description 详情页扩展增强功能的统一承载容器
 * @module features/detailEnhancementPanel
 */

export interface DetailEnhancementInsertionTarget {
  parent: HTMLElement;
  before: ChildNode | null;
}

const DETAIL_ENHANCEMENT_PANEL_ID = 'jdb-detail-enhancement-panel';
const DETAIL_ENHANCEMENT_STYLES_ID = 'jdb-detail-enhancement-panel-styles';
const DETAIL_ENHANCEMENT_INNER_CLASS = 'jdb-detail-enhancement-panel-inner';

/** 同 id 选择器（属性形式免转义依赖，jsdom 无 CSS.escape）；库内注入 id 均为字面量常量。 */
function selectorById(id: string): string {
  return `[id="${id.replace(/"/g, '\\"')}"]`;
}

/** 自愈式唯一性：同 id 节点全页只保留第一个，移除其余重复（SPA 重挂载竞态/外部污染可致成双），返回首个；无则 null。 */
export function dedupeById(id: string): HTMLElement | null {
  const nodes = Array.from(document.querySelectorAll<HTMLElement>(selectorById(id)));
  for (const duplicate of nodes.slice(1)) duplicate.remove();
  return nodes[0] ?? null;
}

/** 注入前移除同 id 旧节点（含全部重复），防「检查后注入」间窗竞态复现。 */
export function removeAllById(id: string): void {
  document.querySelectorAll<HTMLElement>(selectorById(id)).forEach(node => node.remove());
}

export function ensureDetailEnhancementPanel(): HTMLElement | null {
  const existing = dedupeById(DETAIL_ENHANCEMENT_PANEL_ID);
  if (existing) {
    const inners = Array.from(existing.querySelectorAll<HTMLElement>(`.${DETAIL_ENHANCEMENT_INNER_CLASS}`));
    for (const extraInner of inners.slice(1)) extraInner.remove();
    const existingInner = inners[0] ?? null;
    if (existingInner) {
      injectDetailEnhancementPanelStyles();
      return existingInner;
    }

    const panel = document.createElement('nav');
    panel.className = `panel ${DETAIL_ENHANCEMENT_INNER_CLASS}`;
    panel.setAttribute('aria-label', 'JavDB 扩展增强功能');
    existing.appendChild(panel);
    injectDetailEnhancementPanelStyles();
    return panel;
  }

  const anchor = findDetailEnhancementAnchor();
  if (!anchor?.parentElement) return null;

  const container = document.createElement('div');
  container.id = DETAIL_ENHANCEMENT_PANEL_ID;
  container.className = 'jdb-detail-enhancement-panel';
  container.dataset.jdbInjectedPanel = 'detail-enhancement';

  const panel = document.createElement('nav');
  panel.className = `panel ${DETAIL_ENHANCEMENT_INNER_CLASS}`;
  panel.setAttribute('aria-label', 'JavDB 扩展增强功能');
  container.appendChild(panel);

  anchor.parentElement.insertBefore(container, anchor.nextSibling);
  injectDetailEnhancementPanelStyles();

  return panel;
}

export function findDetailEnhancementInsertionTarget(before?: ChildNode | null): DetailEnhancementInsertionTarget | null {
  const panel = ensureDetailEnhancementPanel();
  if (!panel) return null;

  return {
    parent: panel,
    before: before && before.parentNode === panel ? before : null,
  };
}

function findDetailEnhancementAnchor(): HTMLElement | null {
  const detailColumns = Array.from(document.querySelectorAll<HTMLElement>('.columns.is-desktop, .columns'))
    .find(columns => columns.querySelector('.column-video-cover') && columns.querySelector('.movie-panel-info'));
  if (detailColumns) return detailColumns;

  const moviePanel = document.querySelector<HTMLElement>('.movie-panel-info');
  if (moviePanel) return moviePanel.closest<HTMLElement>('.columns') || moviePanel;

  return null;
}

function injectDetailEnhancementPanelStyles(): void {
  if (document.getElementById(DETAIL_ENHANCEMENT_STYLES_ID)) return;

  const style = document.createElement('style');
  style.id = DETAIL_ENHANCEMENT_STYLES_ID;
  style.textContent = `
    .jdb-detail-enhancement-panel {
      clear: both;
      margin: 1rem 0;
    }

    .jdb-detail-enhancement-panel > .panel {
      margin-bottom: 1rem;
    }

    .jdb-detail-enhancement-panel .panel-block {
      min-height: 2.5rem;
    }
  `;
  document.head.appendChild(style);
}
