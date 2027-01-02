/**
 * @file messageCenterAllView.ts
 * @description 「查看全部消息」全屏视图：同来源筛选、搜索、今天/昨天/更早分组、已读与删除、展开正文、返回
 * @module features/messageCenter
 */
import {
  countForChip,
  countUnread,
  filterMessages,
  formatBadgeText,
  formatPanelSubtitle,
  groupMessagesByDay,
  isMessageRead,
  isMessageUnread,
  isMessageVisible,
} from '../domain/messageQueries';
import type {
  ClientMessage,
  MessageCenterSnapshot,
  MessageFilterChip,
} from '../domain/types';
import {
  loadMessageCenterSnapshot,
  markAllMessagesRead,
  markMessageRead,
  markMessageUnread,
  deleteMessageLocally,
  refreshMessageCenter,
} from '../application/messageCenterState';
import type { MessageCenterPanelDeps } from './messageCenterPanel';
import { ensureMessageCenterStyles } from './messageCenterStyles';
import {
  renderMessageItem,
  renderMessageStateBlock,
} from './messageItemView';

export interface MessageCenterAllViewOptions {
  deps?: Partial<MessageCenterPanelDeps>;
  /** 视图内已读/删除/刷新完成时回调，用于同步铃铛角标 */
  onSnapshot?: ((snapshot: MessageCenterSnapshot) => void) | null;
  /** 视图关闭时回调 */
  onClose?: (() => void) | null;
  /** 关闭后把焦点还回去的元素（一般是铃铛或面板触发点） */
  returnFocus?: HTMLElement | null;
}

export interface MessageCenterAllViewController {
  open(): Promise<void>;
  close(): void;
  isOpen(): boolean;
  getSnapshot(): MessageCenterSnapshot | null;
  /** 其他标签页改了存储：原地换快照并重绘，保持滚动位置 */
  applySnapshot(snapshot: MessageCenterSnapshot): void;
  refresh(): Promise<void>;
  destroy(): void;
}

const ALL_OVERLAY_ID = 'jdb-msgc-all-overlay';
const ALL_VIEW_ID = 'jdb-msgc-all';

const DEFAULT_DEPS: MessageCenterPanelDeps = {
  loadSnapshot: () => loadMessageCenterSnapshot(),
  refresh: () => refreshMessageCenter(),
  markRead: (key) => markMessageRead(key),
  markUnread: (key) => markMessageUnread(key),
  markAllRead: () => markAllMessagesRead(),
  deleteLocal: (key) => deleteMessageLocally(key),
  now: () => Date.now(),
};

const CHIPS: ReadonlyArray<{ chip: MessageFilterChip; label: string }> = [
  { chip: 'all', label: '全部' },
  { chip: 'unread', label: '未读' },
  { chip: 'official', label: '官方' },
  { chip: 'cloud', label: '我的云' },
  { chip: 'local', label: '本机' },
];

export function createMessageCenterAllView(
  options: MessageCenterAllViewOptions = {},
): MessageCenterAllViewController {
  ensureMessageCenterStyles();

  const deps: MessageCenterPanelDeps = { ...DEFAULT_DEPS, ...options.deps };
  const onSnapshot = options.onSnapshot ?? null;
  const onCloseCallback = options.onClose ?? null;

  let snapshot: MessageCenterSnapshot | null = null;
  let chip: MessageFilterChip = 'all';
  let query = '';
  let expandedKey: string | null = null;
  let detailExpanded = false;
  let viewOpen = false;
  let refreshing = false;
  let destroyed = false;

  // ---------- 外壳 ----------
  const overlay = document.createElement('div');
  overlay.id = ALL_OVERLAY_ID;
  overlay.className = 'jdb-msgc-alloverlay';
  overlay.hidden = true;

  const view = document.createElement('div');
  view.id = ALL_VIEW_ID;
  view.className = 'jdb-msgc-allview';
  view.setAttribute('role', 'dialog');
  view.setAttribute('aria-modal', 'true');
  view.setAttribute('aria-label', '全部消息');
  view.setAttribute('data-msgc-all', '');
  view.tabIndex = -1;

  const head = document.createElement('div');
  head.className = 'jdb-msgc-allhead';

  const backBtn = document.createElement('button');
  backBtn.type = 'button';
  backBtn.className = 'jdb-msgc-allback';
  backBtn.textContent = '‹ 返回';
  backBtn.setAttribute('aria-label', '返回消息中心');
  backBtn.setAttribute('data-msgc-all-action', 'back');
  backBtn.setAttribute('data-msgc-focus', 'all-back');

  const headMain = document.createElement('div');
  headMain.className = 'jdb-msgc-head-main';
  const titleEl = document.createElement('div');
  titleEl.className = 'jdb-msgc-title';
  titleEl.textContent = '全部消息';
  const subtitleEl = document.createElement('div');
  subtitleEl.className = 'jdb-msgc-subtitle';
  subtitleEl.setAttribute('data-msgc-all-unread', '');
  headMain.appendChild(titleEl);
  headMain.appendChild(subtitleEl);

  const markAllBtn = document.createElement('button');
  markAllBtn.type = 'button';
  markAllBtn.className = 'jdb-msgc-linkbtn';
  markAllBtn.textContent = '全部已读';
  markAllBtn.setAttribute('data-msgc-all-action', 'mark-all');
  markAllBtn.setAttribute('data-msgc-focus', 'all-mark-all');

  head.appendChild(backBtn);
  head.appendChild(headMain);
  head.appendChild(markAllBtn);

  const chipRow = document.createElement('div');
  chipRow.className = 'jdb-msgc-chiprow';
  chipRow.setAttribute('role', 'group');
  chipRow.setAttribute('aria-label', '分类');

  const searchRow = document.createElement('div');
  searchRow.className = 'jdb-msgc-searchrow';
  const searchInput = document.createElement('input');
  searchInput.type = 'search';
  searchInput.className = 'jdb-msgc-search';
  searchInput.placeholder = '搜消息标题或正文';
  searchInput.setAttribute('aria-label', '搜消息标题或正文');
  searchInput.setAttribute('data-msgc-all-search', '');
  searchInput.setAttribute('data-msgc-focus', 'all-search');
  searchRow.appendChild(searchInput);

  const divider = document.createElement('div');
  divider.className = 'jdb-msgc-divider';

  const banner = document.createElement('div');
  banner.className = 'jdb-msgc-banner';
  banner.setAttribute('data-msgc-all-banner', 'stale');
  banner.hidden = true;
  const bannerText = document.createElement('span');
  bannerText.textContent = '刷新失败，显示的是上次的结果';
  const bannerRetry = document.createElement('button');
  bannerRetry.type = 'button';
  bannerRetry.className = 'jdb-msgc-linkbtn';
  bannerRetry.textContent = '重试';
  bannerRetry.setAttribute('data-msgc-all-action', 'retry');
  bannerRetry.setAttribute('data-msgc-focus', 'all-banner-retry');
  banner.appendChild(bannerText);
  banner.appendChild(bannerRetry);

  const hints = document.createElement('div');
  hints.className = 'jdb-msgc-hints';
  hints.hidden = true;

  const body = document.createElement('div');
  body.className = 'jdb-msgc-body jdb-msgc-allbody';
  body.setAttribute('data-msgc-all-body', '');

  view.appendChild(head);
  view.appendChild(chipRow);
  view.appendChild(searchRow);
  view.appendChild(divider);
  view.appendChild(banner);
  view.appendChild(hints);
  view.appendChild(body);
  overlay.appendChild(view);

  // ---------- 事件 ----------

  backBtn.addEventListener('click', () => {
    close();
  });

  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) close();
  });

  markAllBtn.addEventListener('click', () => {
    void (async () => {
      if (!snapshot) return;
      snapshot = await deps.markAllRead();
      notifySnapshot();
      render();
    })();
  });

  bannerRetry.addEventListener('click', () => {
    void refresh();
  });

  searchInput.addEventListener('input', () => {
    query = searchInput.value;
    renderBody();
  });

  body.addEventListener('click', (event) => {
    const target = event.target as HTMLElement | null;
    if (!target) return;

    const actionEl = target.closest<HTMLElement>('[data-msgc-action]');
    if (actionEl) {
      const item = actionEl.closest<HTMLElement>('[data-msgc-key]');
      const key = item?.getAttribute('data-msgc-key') ?? '';
      const action = actionEl.getAttribute('data-msgc-action') ?? '';
      if (action === 'retry') {
        void refresh();
        return;
      }
      if (!key) return;
      if (action === 'toggle-read') {
        void toggleRead(key);
        return;
      }
      if (action === 'copy-link') {
        void copyMessageLink(key);
        return;
      }
      if (action === 'delete') {
        void deleteLocal(key);
        return;
      }
      if (action === 'close') {
        expandedKey = null;
        detailExpanded = false;
        render();
        return;
      }
      if (action === 'expand-detail') {
        detailExpanded = !detailExpanded;
        render();
        return;
      }
      return;
    }

    const linkEl = target.closest<HTMLAnchorElement>('a[data-msgc-link]');
    if (linkEl) {
      if (linkEl.getAttribute('aria-disabled') === 'true') event.preventDefault();
      return;
    }

    const itemEl = target.closest<HTMLElement>('[data-msgc-key]');
    if (itemEl) {
      const key = itemEl.getAttribute('data-msgc-key') ?? '';
      if (key) void toggleExpand(key);
    }
  });

  body.addEventListener('keydown', (event) => {
    const items = Array.from(body.querySelectorAll<HTMLElement>('[data-msgc-key]'));
    if (!items.length) return;
    const active = document.activeElement as HTMLElement | null;
    const currentIndex = active ? items.indexOf(active) : -1;

    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      const nextIndex = currentIndex < 0
        ? (delta > 0 ? 0 : items.length - 1)
        : Math.min(Math.max(currentIndex + delta, 0), items.length - 1);
      items[nextIndex]?.focus();
      event.preventDefault();
      return;
    }

    if (event.key === 'Enter' && active) {
      const item = active.closest<HTMLElement>('[data-msgc-key]');
      if (item && active === item) {
        const key = item.getAttribute('data-msgc-key') ?? '';
        if (key) void toggleExpand(key);
        event.preventDefault();
      }
    }
  });

  const onDocumentKeydown = (event: KeyboardEvent): void => {
    if (!viewOpen) return;
    if (event.key !== 'Escape') return;
    event.preventDefault();
    close();
  };

  // ---------- 渲染 ----------

  function currentContext() {
    return {
      readKeys: snapshot?.readKeys ?? {},
      hiddenKeys: snapshot?.hiddenKeys ?? {},
    };
  }

  function visibleMessages(): ClientMessage[] {
    if (!snapshot) return [];
    const hiddenKeys = snapshot.hiddenKeys;
    return snapshot.messages.filter(message => isMessageVisible(message, hiddenKeys));
  }

  function renderChips(): void {
    const messages = snapshot?.messages ?? [];
    const context = { ...currentContext() };
    chipRow.textContent = '';
    for (const item of CHIPS) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'jdb-msgc-chip';
      button.setAttribute('data-msgc-all-chip', item.chip);
      button.setAttribute('aria-pressed', String(chip === item.chip));
      button.setAttribute('data-msgc-focus', `all-chip-${item.chip}`);
      const count = countForChip(messages, item.chip, context);
      button.textContent = `${item.label} ${count}`;
      button.addEventListener('click', () => {
        chip = item.chip;
        render();
        chipRow.querySelector<HTMLElement>(`[data-msgc-all-chip="${item.chip}"]`)?.focus();
      });
      chipRow.appendChild(button);
    }
  }

  function renderHints(): void {
    const current = snapshot;
    hints.textContent = '';
    if (!current) {
      hints.hidden = true;
      return;
    }
    const lines: string[] = [];
    if (current.sourceStatus.official === 'failed') lines.push('官方消息没取到');
    if (current.sourceStatus.cloud === 'failed') lines.push('我的云没连上');
    if (!lines.length) {
      hints.hidden = true;
      return;
    }
    for (const line of lines) {
      const row = document.createElement('div');
      row.className = 'jdb-msgc-sourcehint';
      row.textContent = line;
      hints.appendChild(row);
    }
    hints.hidden = false;
  }

  function renderBody(): void {
    body.textContent = '';
    const current = snapshot;
    if (!current) return;

    const allFailedWithoutCache = current.messages.length === 0
      && current.staleSources.length === 0
      && (current.sourceStatus.official === 'failed' || current.sourceStatus.cloud === 'failed');
    if (allFailedWithoutCache) {
      body.appendChild(renderMessageStateBlock('error', '消息没取到', '检查网络后点重试', true));
      return;
    }

    const visible = visibleMessages();
    if (!visible.length) {
      body.appendChild(renderMessageStateBlock('empty', '暂时没有消息', '有新公告时会出现在这里', false));
      return;
    }

    const now = deps.now();
    const filtered = filterMessages(current.messages, {
      readKeys: current.readKeys,
      hiddenKeys: current.hiddenKeys,
      chip,
      query,
    });
    if (!filtered.length) {
      body.appendChild(renderMessageStateBlock('filtered-empty', '没有符合条件的消息', '', false));
      return;
    }

    const context = { readKeys: current.readKeys, hiddenKeys: current.hiddenKeys };
    const groups = groupMessagesByDay(filtered, now);
    for (const group of groups) {
      const headEl = document.createElement('div');
      headEl.className = 'jdb-msgc-grouphead';
      headEl.textContent = group.label;
      body.appendChild(headEl);

      for (const message of group.messages) {
        body.appendChild(renderMessageItem(message, now, {
          readKeys: context.readKeys,
          hiddenKeys: context.hiddenKeys,
          expanded: expandedKey === message.key,
          detailExpanded,
        }));
      }
    }
  }

  function render(): void {
    if (destroyed) return;
    const active = document.activeElement as HTMLElement | null;
    const activeFocus = active && view.contains(active)
      ? active.getAttribute('data-msgc-focus')
      : null;

    const current = snapshot;
    if (current) {
      subtitleEl.textContent = formatPanelSubtitle(current.messages.length, current.unread.total);
      const hasUnread = countUnread(current.messages, currentContext()).total > 0;
      markAllBtn.disabled = !hasUnread;
      banner.hidden = current.staleSources.length === 0;
      subtitleEl.setAttribute('data-msgc-unread-count', String(current.unread.total));
      subtitleEl.setAttribute('data-msgc-badge', formatBadgeText(current.unread.total));
    } else {
      subtitleEl.textContent = '';
      markAllBtn.disabled = true;
      banner.hidden = true;
    }

    renderChips();
    renderHints();
    renderBody();

    if (activeFocus) {
      const next = view.querySelector<HTMLElement>(`[data-msgc-focus="${cssEscape(activeFocus)}"]`);
      next?.focus({ preventScroll: true });
    }
  }

  function notifySnapshot(): void {
    if (!snapshot) return;
    onSnapshot?.(snapshot);
  }

  // ---------- 行为 ----------

  async function toggleExpand(key: string): Promise<void> {
    if (expandedKey === key) {
      expandedKey = null;
      detailExpanded = false;
      render();
      return;
    }
    expandedKey = key;
    detailExpanded = false;

    const message = snapshot?.messages.find(item => item.key === key);
    if (message && snapshot && isMessageUnread(message, currentContext())) {
      snapshot = await deps.markRead(key);
      notifySnapshot();
    }
    render();
    const target = body.querySelector<HTMLElement>(`[data-msgc-key="${cssEscape(key)}"]`);
    target?.focus({ preventScroll: false });
  }

  async function toggleRead(key: string): Promise<void> {
    const message = snapshot?.messages.find(item => item.key === key);
    if (!message) return;
    const read = isMessageRead(message, snapshot?.readKeys ?? {});
    snapshot = read ? await deps.markUnread(key) : await deps.markRead(key);
    notifySnapshot();
    render();
  }

  async function copyMessageLink(key: string): Promise<void> {
    const message = snapshot?.messages.find(item => item.key === key);
    const link = message?.links[0];
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link.url);
    } catch {
      // 剪贴板不可用时不阻塞
    }
  }

  async function deleteLocal(key: string): Promise<void> {
    snapshot = await deps.deleteLocal(key);
    if (expandedKey === key) {
      expandedKey = null;
      detailExpanded = false;
    }
    notifySnapshot();
    render();
  }

  async function refresh(): Promise<void> {
    if (refreshing) return;
    refreshing = true;
    try {
      snapshot = await deps.refresh();
    } catch {
      // 刷新抛错（存储异常等）保留上一次快照
    } finally {
      refreshing = false;
      notifySnapshot();
      render();
    }
  }

  async function open(): Promise<void> {
    if (viewOpen || destroyed) return;
    viewOpen = true;
    if (!overlay.isConnected) document.body.appendChild(overlay);
    overlay.hidden = false;
    document.addEventListener('keydown', onDocumentKeydown);
    render();
    backBtn.focus({ preventScroll: true });

    try {
      const cached = await deps.loadSnapshot();
      if (destroyed || !viewOpen) return;
      if (!snapshot) {
        snapshot = cached;
        notifySnapshot();
        render();
      }
    } catch {
      // 本地快照读取异常时保留当前展示
    }
    await refresh();
  }

  function close(): void {
    if (!viewOpen) return;
    viewOpen = false;
    overlay.hidden = true;
    document.removeEventListener('keydown', onDocumentKeydown);
    onCloseCallback?.();
    options.returnFocus?.focus();
  }

  function destroy(): void {
    destroyed = true;
    if (viewOpen) {
      viewOpen = false;
      document.removeEventListener('keydown', onDocumentKeydown);
    }
    overlay.remove();
  }

  return {
    open,
    close,
    isOpen: () => viewOpen,
    getSnapshot: () => snapshot,
    applySnapshot: (next: MessageCenterSnapshot) => {
      if (destroyed) return;
      snapshot = next;
      if (!viewOpen) return;
      const scrollTop = body.scrollTop;
      render();
      body.scrollTop = scrollTop;
    },
    refresh,
    destroy,
  };
}

/** 用于 querySelector 属性值转义的兜底（key 里可能有任意字符） */
function cssEscape(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value);
  return value.replace(/["\\]/g, '\\$&');
}
