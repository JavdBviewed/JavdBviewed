/**
 * @file magnetFusionView.ts
 * @description 磁链区融合定稿（#61）面板渲染：工具条 / 搜索 / 来源胶囊 / 图例 / 分组卡片 / 分页 / 批量条 / 两种空态
 * @module features/magnets
 */
import { buildMagnetPaginationState } from '../application/pagination';
import {
  getMagnetFusionCounts,
  getMagnetSelectionKey,
  groupMagnetFusionResults,
  selectMagnetFusionResults,
  type MagnetFusionState,
} from '../application/magnetFusionModel';
import { HIGH_QUALITY_MIN_SIZE_BYTES, isHighQualityMagnet } from '../domain/highQualityMagnet';
import type { MagnetResult, MagnetSortMode } from '../domain/types';
import { createUnifiedMagnetItem } from './unifiedMagnetItem';

export interface MagnetFusionRenderOptions {
  openListConfigured?: boolean;
}

export interface MagnetFusionCallbacks {
  onStateChange: (patch: Partial<MagnetFusionState>) => void;
  onToggleSelect: (key: string, selected: boolean) => void;
  onClearSelection: () => void;
  onCopy: (url: string) => void | Promise<void>;
  onPush115: (button: HTMLButtonElement, url: string, name: string) => void | Promise<void>;
  onCopyBatch: (urls: string[]) => void | Promise<void>;
  onPush115Batch: (results: MagnetResult[]) => void | Promise<void>;
  onPushOpenListBatch: (urls: string[]) => void | Promise<void>;
  onLoadMagnets: () => void;
}

export interface MagnetFusionRenderResult {
  filtered: MagnetResult[];
  page: number;
}

const SORT_OPTIONS: Array<{ value: MagnetSortMode; label: string }> = [
  { value: 'default', label: '默认排序' },
  { value: 'quality', label: '画质优先' },
  { value: 'size', label: '体积优先' },
  { value: 'date', label: '最新发布' },
  { value: 'subtitle', label: '字幕优先' },
];

const GROUP_OPTIONS: Array<{ value: MagnetFusionState['groupMode']; label: string }> = [
  { value: 'none', label: '不分组' },
  { value: 'source', label: '按来源' },
  { value: 'quality', label: '按质量' },
];

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function sourceKey(source: string): string {
  return source.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function primaryUrl(result: MagnetResult): string {
  return String(result.magnet || result.ed2k || '').trim();
}

/** 渲染完整面板；返回筛选结果与校正后的页码，供管理器同步状态 */
export function renderMagnetFusionPanel(
  container: Element,
  allResults: MagnetResult[],
  state: MagnetFusionState,
  selectedKeys: ReadonlySet<string>,
  callbacks: MagnetFusionCallbacks,
  options: MagnetFusionRenderOptions = {},
): MagnetFusionRenderResult {
  const filtered = selectMagnetFusionResults(allResults, state);
  const pagination = buildMagnetPaginationState(filtered.length, state.page);
  const pageResults = filtered.slice(pagination.startIndex, pagination.endIndex);
  const counts = getMagnetFusionCounts(allResults);
  const selectedResults = allResults.filter((result) => selectedKeys.has(getMagnetSelectionKey(result)));

  const fragment = document.createDocumentFragment();
  const panel = el('section', 'jdb-mag-panel');
  panel.setAttribute('aria-label', '磁力链接');

  // —— 标题行 ——
  const header = el('div', 'jdb-mag-head');
  const headLeft = el('div', 'jdb-mag-head-left');
  headLeft.append(el('span', 'jdb-mag-title', '磁力链接'), el('span', 'jdb-mag-total', `总数 ${allResults.length}`));
  const headRight = el('div', 'jdb-mag-head-right');

  const groupSwitch = el('div', 'jdb-mag-seg');
  GROUP_OPTIONS.forEach((option) => {
    const button = el('button', `jdb-mag-seg-item${state.groupMode === option.value ? ' is-active' : ''}`, option.label);
    button.type = 'button';
    button.addEventListener('click', () => {
      if (state.groupMode !== option.value) callbacks.onStateChange({ groupMode: option.value, page: 1 });
    });
    groupSwitch.appendChild(button);
  });

  const sortSelect = el('select', 'jdb-mag-sort');
  sortSelect.setAttribute('aria-label', '磁链排序');
  SORT_OPTIONS.forEach((option) => {
    const opt = el('option', '', option.label);
    opt.value = option.value;
    opt.selected = state.sortMode === option.value;
    sortSelect.appendChild(opt);
  });
  sortSelect.addEventListener('change', () => {
    callbacks.onStateChange({ sortMode: sortSelect.value as MagnetSortMode, page: 1 });
  });

  const subtitleLabel = el('label', 'jdb-mag-subswitch');
  const subtitleCheck = el('input', 'jdb-mag-subcheck');
  subtitleCheck.type = 'checkbox';
  subtitleCheck.checked = state.subtitleOnly;
  subtitleCheck.addEventListener('change', () => callbacks.onStateChange({ subtitleOnly: subtitleCheck.checked, page: 1 }));
  subtitleLabel.append(subtitleCheck, document.createTextNode('仅字幕'));

  headRight.append(groupSwitch, sortSelect, subtitleLabel);
  header.append(headLeft, headRight);

  // —— 搜索框 ——
  const search = el('div', 'jdb-mag-search');
  const searchIcon = el('span', 'jdb-mag-search-icon');
  searchIcon.innerHTML = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>';
  const searchInput = el('input', 'jdb-mag-search-input');
  searchInput.type = 'search';
  searchInput.placeholder = '搜索磁力链接';
  searchInput.value = state.query;
  searchInput.addEventListener('input', () => callbacks.onStateChange({ query: searchInput.value, page: 1 }));
  const hitPill = el('span', 'jdb-mag-hit', `命中 ${filtered.length} 条`);
  search.append(searchIcon, searchInput, hitPill);
  if (state.query) {
    const clear = el('button', 'jdb-mag-search-clear', '×');
    clear.type = 'button';
    clear.setAttribute('aria-label', '清空搜索');
    clear.addEventListener('click', () => callbacks.onStateChange({ query: '', page: 1 }));
    search.appendChild(clear);
  }

  // —— 来源胶囊 ——
  const sourceBar = el('div', 'jdb-mag-sources');
  const addSourceChip = (key: string, label: string, count: number) => {
    const chip = el('button', `jdb-mag-source-chip jdb-magnet-source-filter${state.sourceFilter === key ? ' is-active' : ''}`, `${label} ${count}`);
    chip.type = 'button';
    chip.dataset.jdbMagnetSourceFilter = key;
    chip.addEventListener('click', () => {
      if (state.sourceFilter !== key) callbacks.onStateChange({ sourceFilter: key, page: 1 });
    });
    sourceBar.appendChild(chip);
  };
  addSourceChip('all', '全部', counts.total);
  counts.bySource.forEach(({ source, count }) => addSourceChip(sourceKey(source), source, count));

  // —— 高质量过滤芯片（样式与来源芯片一致；判定口径见 domain/highQualityMagnet，出处 JAV-JHS）——
  const highQualityCount = allResults.filter(isHighQualityMagnet).length;
  const hqChip = el('button', `jdb-mag-source-chip jdb-mag-hq-chip${state.highQualityOnly ? ' is-active' : ''}`, `高质量 ${highQualityCount}`);
  hqChip.type = 'button';
  hqChip.title = `仅保留高质量证据的结果：体积 ≥ ${Math.round(HIGH_QUALITY_MIN_SIZE_BYTES / (1024 ** 3))}GB，或名称/标签含 4K、质量组标记（-c/-u/-uc）、字幕`;
  hqChip.addEventListener('click', () => {
    callbacks.onStateChange({ highQualityOnly: !state.highQualityOnly, page: 1 });
  });
  sourceBar.appendChild(hqChip);

  // —— 图例 ——
  const legend = el('div', 'jdb-mag-legend');
  legend.appendChild(el('span', 'jdb-mag-legend-label', '图例'));
  const addLegend = (colorClass: string, label: string) => {
    const item = el('span', 'jdb-mag-legend-item');
    item.append(el('span', `jdb-mag-dot ${colorClass}`), document.createTextNode(label));
    legend.appendChild(item);
  };
  addLegend('jdb-mag-dot--javdb', 'JavDB 原站');
  addLegend('jdb-mag-dot--sukebei', 'Sukebei 聚合');
  addLegend('jdb-mag-dot--btd', 'BTD 聚合');
  legend.appendChild(el('span', 'jdb-mag-legend-note', '来源 JavDB = 原站自带；其余为聚合搜索（增强功能）结果，按番号合并去重后展示'));

  panel.append(header, search, sourceBar, legend);

  // —— 正文：空态 / 无结果 / 列表 ——
  if (allResults.length === 0) {
    const empty = el('div', 'jdb-mag-empty');
    empty.append(
      el('div', 'jdb-mag-empty-title', '当前未读到磁链，请等待原页加载。'),
      el('div', 'jdb-mag-empty-note', '读取成功后自动填充列表，无需刷新页面'),
    );
    const loadButton = el('button', 'jdb-mag-primary-btn', '加载磁力资源');
    loadButton.type = 'button';
    loadButton.addEventListener('click', () => callbacks.onLoadMagnets());
    empty.appendChild(loadButton);
    panel.appendChild(empty);
  } else if (filtered.length === 0) {
    const empty = el('div', 'jdb-mag-empty');
    const queryText = state.query.trim();
    empty.append(el('div', 'jdb-mag-empty-title', queryText ? `没有匹配「${queryText}」的结果。` : '没有符合当前筛选的结果。'));
    const breakdown = counts.bySource.map(({ source, count }) => `${source} ${count} 条`).join('、');
    empty.append(el('div', 'jdb-mag-empty-note', `换个关键字，或切到「全部」看所有来源。当前共 ${allResults.length} 条磁链，其中 ${breakdown}。`));
    if (state.highQualityOnly) {
      empty.append(el('div', 'jdb-mag-empty-note', '高质量过滤已开启，关闭上方「高质量」芯片可看全部结果。'));
    }
    const actions = el('div', 'jdb-mag-empty-actions');
    const clearQuery = el('button', 'jdb-mag-ghost-btn', '清空关键字');
    clearQuery.type = 'button';
    clearQuery.addEventListener('click', () => callbacks.onStateChange({ query: '', subtitleOnly: false, sourceFilter: 'all', highQualityOnly: false, page: 1 }));
    const showAll = el('button', 'jdb-mag-ghost-btn', `看全部 ${allResults.length} 条`);
    showAll.type = 'button';
    showAll.addEventListener('click', () => callbacks.onStateChange({ query: '', subtitleOnly: false, sourceFilter: 'all', highQualityOnly: false, page: 1 }));
    actions.append(clearQuery, showAll);
    empty.appendChild(actions);
    panel.appendChild(empty);
  } else {
    const list = el('div', 'jdb-mag-list');
    const groups = groupMagnetFusionResults(pageResults, state.groupMode);
    let rowIndex = pagination.startIndex;
    groups.forEach((group) => {
      if (state.groupMode !== 'none') {
        const groupHead = el('div', 'jdb-mag-group');
        groupHead.append(el('span', 'jdb-mag-group-label', group.label), el('span', 'jdb-mag-group-count', `${group.items.length} 条`));
        list.appendChild(groupHead);
      }
      group.items.forEach((result) => {
        const item = createUnifiedMagnetItem(result, rowIndex, {
          copyMagnet: callbacks.onCopy,
          push115: callbacks.onPush115,
          selected: selectedKeys.has(getMagnetSelectionKey(result)),
          onToggleSelect: callbacks.onToggleSelect,
          showOpenList: options.openListConfigured === true,
          pushOpenList: (_button, url) => callbacks.onPushOpenListBatch([url]),
        });
        item.classList.add('jdb-mag-item');
        list.appendChild(item);
        rowIndex += 1;
      });
    });
    panel.appendChild(list);

    // —— 分页条 ——
    const pager = el('div', 'jdb-mag-pager');
    const prev = el('button', 'jdb-mag-pager-btn', '上一页');
    prev.type = 'button';
    prev.disabled = pagination.currentPage <= 1;
    prev.addEventListener('click', () => callbacks.onStateChange({ page: pagination.currentPage - 1 }));
    const pageInfo = el('span', 'jdb-mag-page-info', `${pagination.currentPage}/${pagination.totalPages} · 共 ${filtered.length} 条`);
    const next = el('button', 'jdb-mag-pager-btn', '下一页');
    next.type = 'button';
    next.disabled = pagination.currentPage >= pagination.totalPages;
    next.addEventListener('click', () => callbacks.onStateChange({ page: pagination.currentPage + 1 }));
    pager.append(prev, pageInfo, next);
    panel.appendChild(pager);

    // —— 批量条（常驻底部）——
    const batch = el('div', 'jdb-mag-batch');
    const batchLeft = el('div', 'jdb-mag-batch-left');
    batchLeft.append(
      el('span', 'jdb-mag-batch-count', `已选 ${selectedResults.length} 条`),
      el('span', 'jdb-mag-batch-note', '翻页、排序、分组后会按番号恢复勾选'),
    );
    const batchRight = el('div', 'jdb-mag-batch-right');
    const copyBatch = el('button', 'jdb-mag-batch-btn jdb-mag-batch-btn--copy', `复制 ${selectedResults.length} 条`);
    copyBatch.type = 'button';
    copyBatch.disabled = selectedResults.length === 0;
    copyBatch.addEventListener('click', () => {
      void callbacks.onCopyBatch(selectedResults.map(primaryUrl).filter(Boolean));
    });
    const pushBatch = el('button', 'jdb-mag-batch-btn jdb-mag-batch-btn--push', '推送 115');
    pushBatch.type = 'button';
    pushBatch.disabled = selectedResults.length === 0;
    pushBatch.addEventListener('click', () => { void callbacks.onPush115Batch(selectedResults); });
    batchRight.append(copyBatch, pushBatch);
    if (options.openListConfigured === true) {
      const openListBatch = el('button', 'jdb-mag-batch-btn jdb-mag-batch-btn--openlist', '推送 OpenList');
      openListBatch.type = 'button';
      openListBatch.disabled = selectedResults.length === 0;
      openListBatch.addEventListener('click', () => {
        void callbacks.onPushOpenListBatch(selectedResults.map(primaryUrl).filter(Boolean));
      });
      batchRight.appendChild(openListBatch);
    }
    const clearSelection = el('button', 'jdb-mag-batch-btn jdb-mag-batch-btn--clear', '取消勾选');
    clearSelection.type = 'button';
    clearSelection.disabled = selectedResults.length === 0;
    clearSelection.addEventListener('click', () => callbacks.onClearSelection());
    batchRight.appendChild(clearSelection);
    batch.append(batchLeft, batchRight);
    panel.appendChild(batch);
  }

  fragment.appendChild(panel);
  container.replaceChildren(fragment);
  return { filtered, page: pagination.currentPage };
}
