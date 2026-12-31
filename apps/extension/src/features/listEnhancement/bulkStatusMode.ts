/**
 * @file bulkStatusMode.ts
 * @description JavBus 列表页批量状态模式（设计稿 F4）：列表工具条红底白字「选择模式」进入，
 *              勾选卡红描边 + 左上红勾选块，底部动作条提供 看过/想看/加清单/复制番号/取消。
 *              状态写入复用现有状态快捷机制（dbViewedPut + setContentRecord，与 statusQuickActions 同一路径），
 *              退出模式恢复单卡布局。动作条支持 addExtraAction 注入附加动作（批量磁力提取等）。
 * @module features/listEnhancement
 */
import type { ExtensionSettings, VideoRecord, VideoStatus } from '../../types';
import { dbViewedGet, dbViewedPut } from '../../platform/storage/dbRuntimeClient';
import { showToast } from '../../platform/browser/toast';
import { VIDEO_STATUS } from '../../utils/config';
import { isListEnhancementEnabled } from '../../shared/utils/listEnhancementGates';
import { STATE, getContentRecord, setContentRecord, log } from '../contentState';

/** 提示类型（与 platform/browser/toast 的 showToast 口径一致）。 */
export type BulkNotifyType = 'info' | 'success' | 'error' | 'warning';

/** 选择模式动作条可注入的附加动作（如批量磁力提取）。 */
export interface BulkExtraAction {
  id: string;
  /** 文案；函数形式在每次选择变化时重算（如「提取磁力 n」）。 */
  label: string | ((codes: string[]) => string);
  /** 附加类名；'is-primary' 为红底白字。 */
  className?: string;
  /** 排序序号：默认 50（复制番号之后、取消之前）。 */
  order?: number;
  onClick(ctx: { codes: string[]; cards: HTMLElement[] }): void | Promise<void>;
}

export interface BulkStatusModeMountOptions {
  /** 列表卡容器（JavBus 为 #waterfall）。 */
  listRoot: HTMLElement;
  /** 工具条宿主：「选择模式」按钮追加到其末尾；缺省插入列表前。 */
  toolbarHost?: HTMLElement | null;
  /** 卡片选择器，默认 '.item'。 */
  cardSelector?: string;
  /** 门控读取的设置；缺省取 STATE.settings。 */
  settings?: ExtensionSettings | null;
  /** 状态写入；缺省复用状态快捷机制（dbViewedPut + setContentRecord）。注入便于测试。 */
  applyStatus?: (videoId: string, status: VideoStatus) => Promise<void>;
  /** 加清单回调；未注入时「加清单」按钮不出现。 */
  addToCollection?: (videoIds: string[]) => void | Promise<void>;
  /** 番号复制；缺省 navigator.clipboard（execCommand 兜底）。 */
  copyText?: (text: string) => Promise<boolean>;
  /** 提示；缺省 showToast。 */
  notify?: (message: string, type?: BulkNotifyType) => void;
  /** 进入模式回调。 */
  onEnter?: () => void;
  /** 退出模式回调。 */
  onExit?: () => void;
}

export interface BulkStatusModeMount {
  enter(): void;
  exit(): void;
  toggle(): void;
  isActive(): boolean;
  /** 已选番号（按点击顺序，去重、去空）。 */
  getSelected(): string[];
  getSelectedCards(): HTMLElement[];
  /** 底部动作条元素（未进入模式时为 null），供附加动作注入。 */
  getActionBar(): HTMLElement | null;
  /** 注入附加动作，返回注销函数。 */
  addExtraAction(action: BulkExtraAction): () => void;
  /** 工具条节点（按钮+计数）：排序行重建后可据此重挂，避免入口随旧行被移除。 */
  toolbarNodes(): { toggle: HTMLButtonElement | null; counter: HTMLElement | null };
  /** 列表变化（如翻页追加）后重同步类名、计数与动态标签。 */
  refresh(): void;
  dispose(): void;
}

/** 状态 → 徽标文案/类名映射（与 statusQuickActions 的徽标口径一致，仅用于写入后同步已有徽标）。 */
const STATUS_TAG_META: Record<string, { text: string; className: string }> = {
  [VIDEO_STATUS.BROWSED]: { text: '已浏览', className: 'is-warning' },
  [VIDEO_STATUS.WANT]: { text: '我想看', className: 'is-info' },
  [VIDEO_STATUS.VIEWED]: { text: '已观看', className: 'is-success' },
};

const STYLE_ID = 'jdb-bulk-status-mode-style';

/** 番号复制：clipboard API 优先，不可用或无权限时退到 execCommand。 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 继续走 execCommand 兜底
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    textarea.remove();
    return ok;
  } catch {
    return false;
  }
}

/** 读取卡片番号：.photo-info date 优先，其次 /v/{id} 链接段，再次末段路径。 */
export function readCardCode(card: HTMLElement): string {
  const codeText = card.querySelector<HTMLElement>('.photo-info date, date')?.textContent?.trim();
  if (codeText) return codeText;
  const link = card.querySelector<HTMLAnchorElement>('a[href]');
  const href = link?.getAttribute('href') || '';
  const versionMatch = href.match(/\/v\/([^/?#]+)/);
  if (versionMatch?.[1]) return decodeURIComponent(versionMatch[1]);
  const segments = href.split('/').filter(Boolean);
  const last = segments[segments.length - 1] || '';
  return decodeURIComponent(last);
}

function ensureBulkStatusModeStyle(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .jdb-bulk-mode-toggle {
      padding: 4px 14px; border: 1px solid #d63031; border-radius: 999px;
      background: #d63031; color: #fff; font-size: 13px; line-height: 20px; cursor: pointer;
    }
    .jdb-bulk-mode-toggle[aria-pressed="true"] { background: #b71c1c; border-color: #b71c1c; }
    .jdb-bulk-count { font-size: 13px; font-weight: 600; color: #d63031; margin-left: 8px; }
    .jdb-bulk-mode .item { position: relative; cursor: pointer; }
    .jdb-bulk-mode .item[data-jdb-bulk-selected="1"] { box-shadow: inset 0 0 0 2px #d63031; }
    .jdb-bulk-mode .item[data-jdb-bulk-selected="1"]::before {
      content: '✓'; position: absolute; top: 6px; left: 6px; z-index: 20;
      width: 20px; height: 20px; border-radius: 4px; background: #d63031; color: #fff;
      font-size: 13px; font-weight: 700; line-height: 20px; text-align: center; pointer-events: none;
    }
    .jdb-bulk-action-bar {
      position: fixed; left: 50%; bottom: 16px; transform: translateX(-50%); z-index: 99998;
      display: flex; align-items: center; gap: 8px; padding: 8px 12px;
      background: #fff; border: 1px solid #d5d5d5; border-radius: 10px;
      box-shadow: 0 6px 18px rgba(15, 23, 42, 0.16);
    }
    .jdb-bulk-action {
      padding: 5px 14px; border: 1px solid #d5d5d5; border-radius: 999px;
      background: #fff; color: #333; font-size: 13px; line-height: 20px; cursor: pointer;
    }
    .jdb-bulk-action:hover { border-color: #d63031; color: #d63031; }
    .jdb-bulk-action.is-primary { background: #d63031; border-color: #d63031; color: #fff; }
    .jdb-bulk-action.is-primary:hover { background: #b71c1c; border-color: #b71c1c; color: #fff; }
  `;
  document.head.appendChild(style);
}

/**
 * 创建批量状态模式挂载器。选择状态存于页内（selectedCards 数组，点击顺序），
 * 不入 storage：选择是瞬时会话态，翻页追加后由 refresh() 清理断连卡片。
 */
export function createBulkStatusModeMount(options: BulkStatusModeMountOptions): BulkStatusModeMount {
  const listRoot = options.listRoot;
  const cardSelector = options.cardSelector ?? '.item';
  const notify = options.notify ?? ((message: string, type: BulkNotifyType = 'info') => showToast(message, type));
  const copyText = options.copyText ?? copyTextToClipboard;
  const extraActions = new Map<string, BulkExtraAction>();

  let active = false;
  let disposed = false;
  let selectedCards: HTMLElement[] = [];
  let toggleButton: HTMLButtonElement | null = null;
  let counterElement: HTMLElement | null = null;
  let actionBar: HTMLElement | null = null;

  function masterEnabled(): boolean {
    const settings = options.settings !== undefined ? options.settings : STATE.settings;
    return isListEnhancementEnabled(settings);
  }

  function findCardByCode(videoId: string): HTMLElement | null {
    for (const card of listRoot.querySelectorAll<HTMLElement>(cardSelector)) {
      if (readCardCode(card) === videoId) return card;
    }
    return null;
  }

  /** 默认状态写入：与 statusQuickActions.updateListItemStatus 同一路径（读取旧记录 → 合并 → dbViewedPut → 缓存 → 卡片同步）。 */
  async function writeSingleStatus(videoId: string, status: VideoStatus): Promise<'ok' | 'skipped'> {
    const previous = getContentRecord(videoId) || (await dbViewedGet(videoId));
    const now = Date.now();
    const card = findCardByCode(videoId);
    const record: VideoRecord = {
      ...(previous || {}),
      id: videoId,
      title: previous?.title || readCardTitle(card, videoId),
      status,
      tags: previous?.tags || [],
      createdAt: previous?.createdAt || now,
      updatedAt: now,
    };
    const link = card?.querySelector<HTMLAnchorElement>('a[href]');
    if (!record.javdbUrl && link?.href) record.javdbUrl = link.href;
    const cover = card?.querySelector<HTMLImageElement>('.photo-frame img, img');
    if (!record.coverImage && cover?.src) record.coverImage = cover.src;
    if (!record.javdbImage && cover?.src) record.javdbImage = cover.src;

    const result = await dbViewedPut(record);
    if (result.skipped) return 'skipped';
    setContentRecord(record);
    syncCardAfterStatusWrite(card, status);
    return 'ok';
  }

  function readCardTitle(card: HTMLElement | null, videoId: string): string {
    if (!card) return videoId;
    const imgTitle = card.querySelector<HTMLImageElement>('.photo-frame img[title], img[title]')?.getAttribute('title')?.trim();
    if (imgTitle) return imgTitle;
    const spanText = card.querySelector<HTMLElement>('.photo-info > span, .photo-info span')?.textContent?.trim();
    if (spanText) return spanText;
    return videoId;
  }

  /** 写入成功后同步卡片上的状态快捷按钮与已有徽标（与单卡机制的视觉一致）。 */
  function syncCardAfterStatusWrite(card: HTMLElement | null, status: VideoStatus): void {
    if (!card) return;
    card.querySelectorAll<HTMLElement>('.jdb-list-status-action').forEach(button => {
      button.classList.toggle('is-active', button.dataset.status === status);
    });
    const meta = STATUS_TAG_META[status];
    const badge = card.querySelector<HTMLElement>('.custom-status-tag');
    if (badge && meta) {
      badge.textContent = meta.text;
      badge.className = `tag ${meta.className} is-light custom-status-tag`;
    }
  }

  function ensureToolbar(): void {
    if (toggleButton || disposed || !masterEnabled()) return;
    ensureBulkStatusModeStyle();
    const host = options.toolbarHost ?? listRoot.parentElement;
    toggleButton = document.createElement('button');
    toggleButton.type = 'button';
    toggleButton.className = 'jdb-bulk-mode-toggle';
    toggleButton.textContent = '选择模式';
    toggleButton.setAttribute('aria-pressed', 'false');
    toggleButton.addEventListener('click', () => { toggle(); });

    counterElement = document.createElement('span');
    counterElement.className = 'jdb-bulk-count';
    counterElement.hidden = true;

    if (host) {
      host.appendChild(toggleButton);
      host.appendChild(counterElement);
    } else {
      listRoot.parentElement?.insertBefore(toggleButton, listRoot);
      listRoot.parentElement?.insertBefore(counterElement, listRoot);
    }
  }

  function handleCardClick(event: Event): void {
    if (!active) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    const card = target?.closest<HTMLElement>(cardSelector);
    if (!card || !listRoot.contains(card)) return;
    // 选择模式下卡片点击只切换勾选，不触发链接导航与预览
    event.preventDefault();
    event.stopPropagation();
    const index = selectedCards.indexOf(card);
    if (index >= 0) selectedCards.splice(index, 1);
    else selectedCards.push(card);
    applySelectionClasses();
    syncCounter();
    syncExtraActionLabels();
  }

  function applySelectionClasses(): void {
    for (const card of listRoot.querySelectorAll<HTMLElement>(cardSelector)) {
      if (selectedCards.includes(card)) card.setAttribute('data-jdb-bulk-selected', '1');
      else card.removeAttribute('data-jdb-bulk-selected');
    }
  }

  function syncCounter(): void {
    if (!counterElement) return;
    counterElement.hidden = !active;
    counterElement.textContent = `已选 ${selectedCards.length}`;
  }

  function resolveExtraLabel(action: BulkExtraAction): string {
    return typeof action.label === 'function' ? action.label(getSelected()) : action.label;
  }

  function makeActionButton(name: string, label: string, onClick: () => void, className?: string): HTMLElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'jdb-bulk-action';
    if (className) {
      for (const token of className.split(/\s+/)) {
        if (token) button.classList.add(token);
      }
    }
    button.textContent = label;
    button.dataset.bulkAction = name;
    button.addEventListener('click', () => { void onClick(); });
    return button;
  }

  function renderActionBar(): void {
    actionBar?.remove();
    const bar = document.createElement('div');
    bar.className = 'jdb-bulk-action-bar';
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', '批量操作');
    actionBar = bar;
    document.body.appendChild(bar);
    renderActionBarButtons();
  }

  function renderActionBarButtons(): void {
    const bar = actionBar;
    if (!bar) return;
    bar.textContent = '';
    const entries: Array<{ element: HTMLElement; order: number }> = [];

    entries.push({ element: makeActionButton('viewed', '看过', () => { void handleBuiltInAction('viewed'); }), order: 10 });
    entries.push({ element: makeActionButton('want', '想看', () => { void handleBuiltInAction('want'); }), order: 20 });
    if (options.addToCollection) {
      entries.push({ element: makeActionButton('collection', '加清单', () => { void handleBuiltInAction('collection'); }), order: 25 });
    }
    entries.push({ element: makeActionButton('copy', '复制番号', () => { void handleBuiltInAction('copy'); }), order: 30 });

    for (const action of extraActions.values()) {
      const button = makeActionButton(
        action.id,
        resolveExtraLabel(action),
        () => { void action.onClick({ codes: getSelected(), cards: getSelectedCards() }); },
        action.className,
      );
      button.dataset.jdbExtraId = action.id;
      entries.push({ element: button, order: action.order ?? 50 });
    }

    entries.push({ element: makeActionButton('cancel', '取消', () => { exit(); }), order: 900 });
    entries.sort((a, b) => a.order - b.order);
    for (const entry of entries) bar.appendChild(entry.element);
  }

  /** 选择变化后刷新附加动作的动态文案（如「提取磁力 n」）。 */
  function syncExtraActionLabels(): void {
    if (!actionBar) return;
    for (const action of extraActions.values()) {
      const button = actionBar.querySelector<HTMLElement>(`[data-jdb-extra-id="${action.id}"]`);
      if (button) button.textContent = resolveExtraLabel(action);
    }
  }

  async function handleBuiltInAction(name: string): Promise<void> {
    const codes = getSelected();
    if (codes.length === 0) {
      notify(name === 'copy' ? '未选择番号' : '请先勾选影片', 'info');
      return;
    }
    if (name === 'viewed') {
      await applyBulkStatus(codes, VIDEO_STATUS.VIEWED, '已观看');
      return;
    }
    if (name === 'want') {
      await applyBulkStatus(codes, VIDEO_STATUS.WANT, '我想看');
      return;
    }
    if (name === 'collection') {
      await handleAddToCollection(codes);
      return;
    }
    if (name === 'copy') {
      await handleCopyCodes(codes);
      return;
    }
    if (name === 'cancel') exit();
  }

  async function applyBulkStatus(codes: string[], status: VideoStatus, label: string): Promise<void> {
    let ok = 0;
    let skipped = 0;
    let failed = 0;
    for (const code of codes) {
      try {
        if (options.applyStatus) {
          await options.applyStatus(code, status);
          ok += 1;
        } else {
          const outcome = await writeSingleStatus(code, status);
          if (outcome === 'skipped') skipped += 1;
          else ok += 1;
        }
      } catch (error) {
        failed += 1;
        log('[bulk-status] 状态写入失败:', code, error);
      }
    }
    const details: string[] = [];
    if (skipped > 0) details.push(`${skipped} 部在回收站中已跳过`);
    if (failed > 0) details.push(`${failed} 部写入失败`);
    if (details.length === 0) {
      notify(`已将 ${ok} 部标记为${label}`, 'success');
    } else if (ok > 0) {
      notify(`已标记 ${ok} 部${label}；${details.join('；')}`, 'warning');
    } else {
      notify(details.join('；'), 'error');
    }
  }

  async function handleAddToCollection(codes: string[]): Promise<void> {
    const addToCollection = options.addToCollection;
    if (!addToCollection) return;
    try {
      await addToCollection(codes);
      notify(`已加入清单（${codes.length} 个番号）`, 'success');
    } catch (error) {
      log('[bulk-status] 加入清单失败:', error);
      notify('加入清单失败', 'error');
    }
  }

  async function handleCopyCodes(codes: string[]): Promise<void> {
    const copied = await copyText(codes.join('\n'));
    notify(copied ? `已复制 ${codes.length} 个番号` : '复制失败', copied ? 'success' : 'error');
  }

  function enter(): void {
    if (active || disposed || !masterEnabled()) return;
    ensureToolbar();
    active = true;
    listRoot.classList.add('jdb-bulk-mode');
    listRoot.addEventListener('click', handleCardClick, true);
    applySelectionClasses();
    renderActionBar();
    if (toggleButton) toggleButton.setAttribute('aria-pressed', 'true');
    syncCounter();
    syncExtraActionLabels();
    options.onEnter?.();
  }

  function exit(): void {
    if (!active) return;
    active = false;
    listRoot.removeEventListener('click', handleCardClick, true);
    listRoot.classList.remove('jdb-bulk-mode');
    selectedCards = [];
    applySelectionClasses();
    actionBar?.remove();
    actionBar = null;
    if (toggleButton) toggleButton.setAttribute('aria-pressed', 'false');
    syncCounter();
    options.onExit?.();
  }

  function toggle(): void {
    if (active) exit();
    else enter();
  }

  function getSelected(): string[] {
    const codes: string[] = [];
    const seen = new Set<string>();
    for (const card of selectedCards) {
      const code = readCardCode(card);
      if (code && !seen.has(code)) {
        seen.add(code);
        codes.push(code);
      }
    }
    return codes;
  }

  function getSelectedCards(): HTMLElement[] {
    return [...selectedCards];
  }

  function refresh(): void {
    if (disposed) return;
    if (!active) return;
    // 翻页追加或卡片重建后：清掉断连卡片，重同步类名、计数与动态标签
    selectedCards = selectedCards.filter(card => card.isConnected);
    listRoot.classList.add('jdb-bulk-mode');
    applySelectionClasses();
    syncCounter();
    syncExtraActionLabels();
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    exit();
    toggleButton?.remove();
    toggleButton = null;
    counterElement?.remove();
    counterElement = null;
    actionBar?.remove();
    actionBar = null;
    extraActions.clear();
  }

  function addExtraAction(action: BulkExtraAction): () => void {
    extraActions.set(action.id, action);
    if (active && actionBar) renderActionBarButtons();
    return () => {
      extraActions.delete(action.id);
      if (active && actionBar) renderActionBarButtons();
    };
  }

  // 入口按钮在创建时就位（未激活）：enter() 只负责激活，按钮本身不能等 enter 才创建，
  // 否则工具条上永远没有「选择模式」入口（鸡生蛋）。masterEnabled 关时 ensureToolbar 内部跳过。
  ensureToolbar();

  return {
    enter,
    exit,
    toggle,
    isActive: () => active,
    getSelected,
    getSelectedCards,
    /** 工具条节点（按钮+计数）：排序行重建后可据此重挂，避免入口随旧行被移除。 */
    toolbarNodes: () => ({ toggle: toggleButton, counter: counterElement }),
    getActionBar: () => actionBar,
    addExtraAction,
    refresh,
    dispose,
  };
}