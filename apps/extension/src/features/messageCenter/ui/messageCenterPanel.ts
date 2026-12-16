/**
 * @file messageCenterPanel.ts
 * @description 消息中心面板：420 宽、分类 chip、搜索、今天/昨天/更早分组、就地展开、键盘操作、三态
 * @module features/messageCenter
 */
import {
  buildMessageSummary,
  countForChip,
  countUnread,
  filterMessages,
  formatBadgeText,
  formatMessageTime,
  formatPanelSubtitle,
  getSourceLabel,
  groupMessagesByDay,
  isMessageRead,
  isMessageUnread,
  isMessageVisible,
  splitMessageBody,
} from '../domain/messageQueries';
import type {
  ClientMessage,
  MessageCenterSnapshot,
  MessageFilterChip,
  RemoteMessageSeverity,
} from '../domain/types';
import {
  deleteMessageLocally,
  loadMessageCenterSnapshot,
  markAllMessagesRead,
  markMessageRead,
  markMessageUnread,
  refreshMessageCenter,
} from '../application/messageCenterState';
import { MESSAGE_SEVERITY_META, ensureMessageCenterStyles } from './messageCenterStyles';

export interface MessageCenterPanelDeps {
  loadSnapshot: () => Promise<MessageCenterSnapshot>;
  refresh: () => Promise<MessageCenterSnapshot>;
  markRead: (key: string) => Promise<MessageCenterSnapshot>;
  markUnread: (key: string) => Promise<MessageCenterSnapshot>;
  markAllRead: () => Promise<MessageCenterSnapshot>;
  deleteLocal: (key: string) => Promise<MessageCenterSnapshot>;
  now: () => number;
}

export interface MessageCenterPanelOptions {
  /** 铃铛按钮；用来把面板贴近铃铛下方 */
  anchor?: HTMLElement | null;
  /** 快照变化（刷新/已读/删除）时回调，用于同步角标 */
  onSnapshot?: ((snapshot: MessageCenterSnapshot) => void) | null;
  /** 面板开/关时回调，用于同步铃铛 aria-expanded */
  onOpenChange?: ((open: boolean) => void) | null;
  deps?: Partial<MessageCenterPanelDeps>;
}

export interface MessageCenterPanelController {
  open(): Promise<void>;
  close(): void;
  toggle(): void;
  isOpen(): boolean;
  isExpanded(key: string): boolean;
  getSnapshot(): MessageCenterSnapshot | null;
  /** 其他标签页改了存储：原地换快照，保持开合状态与滚动位置 */
  applySnapshot(snapshot: MessageCenterSnapshot): void;
  setFilter(chip: MessageFilterChip): void;
  setQuery(query: string): void;
  toggleExpand(key: string): Promise<void>;
  refresh(): Promise<void>;
  destroy(): void;
}

const PANEL_ID = 'jdb-msgc-panel';
const OVERLAY_ID = 'jdb-msgc-overlay';

const DEFAULT_DEPS: MessageCenterPanelDeps = {
  loadSnapshot: () => loadMessageCenterSnapshot(),
  refresh: () => refreshMessageCenter(),
  markRead: (key) => markMessageRead(key),
  markUnread: (key) => markMessageUnread(key),
  markAllRead: () => markAllMessagesRead(),
  deleteLocal: (key) => deleteMessageLocally(key),
  now: () => Date.now(),
};

/** 正文超过这个长度（或含多段）才给「展开全文」按钮，避免短消息多一个无用按钮 */
const COLLAPSE_THRESHOLD = 80;

const CHIPS: ReadonlyArray<{ chip: MessageFilterChip; label: string }> = [
  { chip: 'all', label: '全部' },
  { chip: 'unread', label: '未读' },
  { chip: 'official', label: '官方' },
  { chip: 'cloud', label: '我的云' },
];

export function createMessageCenterPanel(
  options: MessageCenterPanelOptions = {},
): MessageCenterPanelController {
  ensureMessageCenterStyles();

  const deps: MessageCenterPanelDeps = { ...DEFAULT_DEPS, ...options.deps };
  const anchor = options.anchor ?? null;
  const onSnapshot = options.onSnapshot ?? null;
  const onOpenChange = options.onOpenChange ?? null;

  let snapshot: MessageCenterSnapshot | null = null;
  let chip: MessageFilterChip = 'all';
  let query = '';
  let expandedKey: string | null = null;
  let detailExpanded = false;
  let panelOpen = false;
  let firstLoadPending = false;
  let refreshing = false;
  let destroyed = false;

  // ---------- 外壳（一次建好，后续只更新动态区） ----------
  const overlay = document.createElement('div');
  overlay.id = OVERLAY_ID;
  overlay.className = 'jdb-msgc-overlay';
  overlay.hidden = true;

  const panel = document.createElement('div');
  panel.id = PANEL_ID;
  panel.className = 'jdb-msgc-panel';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', '消息');
  panel.setAttribute('data-msgc-panel', '');
  panel.tabIndex = -1;

  const head = document.createElement('div');
  head.className = 'jdb-msgc-head';
  const headMain = document.createElement('div');
  headMain.className = 'jdb-msgc-head-main';
  const titleEl = document.createElement('div');
  titleEl.className = 'jdb-msgc-title';
  titleEl.textContent = '消息';
  const subtitleEl = document.createElement('div');
  subtitleEl.className = 'jdb-msgc-subtitle';
  subtitleEl.setAttribute('data-msgc-unread', '');
  headMain.appendChild(titleEl);
  headMain.appendChild(subtitleEl);
  const markAllBtn = document.createElement('button');
  markAllBtn.type = 'button';
  markAllBtn.className = 'jdb-msgc-linkbtn';
  markAllBtn.textContent = '全部已读';
  markAllBtn.setAttribute('data-msgc-action', 'mark-all');
  markAllBtn.setAttribute('data-msgc-focus', 'mark-all');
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
  searchInput.setAttribute('data-msgc-focus', 'search');
  searchRow.appendChild(searchInput);

  const dividerTop = document.createElement('div');
  dividerTop.className = 'jdb-msgc-divider';

  const banner = document.createElement('div');
  banner.className = 'jdb-msgc-banner';
  banner.setAttribute('data-msgc-banner', 'stale');
  banner.hidden = true;
  const bannerText = document.createElement('span');
  bannerText.textContent = '刷新失败，显示的是上次的结果';
  const bannerRetry = document.createElement('button');
  bannerRetry.type = 'button';
  bannerRetry.className = 'jdb-msgc-linkbtn';
  bannerRetry.textContent = '重试';
  bannerRetry.setAttribute('data-msgc-action', 'retry');
  bannerRetry.setAttribute('data-msgc-focus', 'banner-retry');
  banner.appendChild(bannerText);
  banner.appendChild(bannerRetry);

  const hints = document.createElement('div');
  hints.className = 'jdb-msgc-hints';
  hints.hidden = true;

  const body = document.createElement('div');
  body.className = 'jdb-msgc-body';

  panel.appendChild(head);
  panel.appendChild(chipRow);
  panel.appendChild(searchRow);
  panel.appendChild(dividerTop);
  panel.appendChild(banner);
  panel.appendChild(hints);
  panel.appendChild(body);
  overlay.appendChild(panel);

  // ---------- 事件 ----------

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
        close();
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
    if (!panelOpen) return;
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
      button.setAttribute('data-msgc-chip', item.chip);
      button.setAttribute('aria-pressed', String(chip === item.chip));
      button.setAttribute('data-msgc-focus', `chip-${item.chip}`);
      const count = countForChip(messages, item.chip, context);
      button.textContent = `${item.label} ${count}`;
      button.addEventListener('click', () => {
        chip = item.chip;
        render();
        const next = chipRow.querySelector<HTMLElement>(`[data-msgc-focus="chip-${item.chip}"]`);
        next?.focus();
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
    if (current.sourceStatus.official === 'failed') {
      lines.push('官方消息没取到');
    }
    if (current.sourceStatus.cloud === 'failed') {
      lines.push('我的云没连上');
    }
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

    const allFailedWithoutCache = Boolean(snapshot)
      && (snapshot?.messages.length === 0)
      && snapshot.staleSources.length === 0
      && (snapshot.sourceStatus.official === 'failed' || snapshot.sourceStatus.cloud === 'failed');

    if (!snapshot || (firstLoadPending && snapshot.messages.length === 0 && !snapshot.hasCache)) {
      // 首次拉取中：保持空容器，不画骨架屏
      return;
    }

    if (allFailedWithoutCache) {
      body.appendChild(buildStateBlock('error', '消息没取到', '检查网络后点重试', true));
      return;
    }

    const visible = visibleMessages();
    if (!visible.length) {
      body.appendChild(buildStateBlock('empty', '暂时没有消息', '有新公告时会出现在这里', false));
      return;
    }

    const now = deps.now();
    const filtered = filterMessages(snapshot.messages, {
      readKeys: snapshot.readKeys,
      hiddenKeys: snapshot.hiddenKeys,
      chip,
      query,
    });

    if (!filtered.length) {
      body.appendChild(buildStateBlock('filtered-empty', '没有符合条件的消息', '', false));
      return;
    }

    const context = { readKeys: snapshot.readKeys, hiddenKeys: snapshot.hiddenKeys };
    const groups = groupMessagesByDay(filtered, now);
    for (const group of groups) {
      const headEl = document.createElement('div');
      headEl.className = 'jdb-msgc-grouphead';
      headEl.textContent = group.label;
      body.appendChild(headEl);

      for (const message of group.messages) {
        body.appendChild(renderItem(message, now, context));
      }
    }
  }

  function buildStateBlock(
    state: 'empty' | 'error' | 'filtered-empty',
    mainText: string,
    subText: string,
    withRetry: boolean,
  ): HTMLElement {
    const block = document.createElement('div');
    block.className = 'jdb-msgc-state';
    block.setAttribute('data-msgc-state', state);

    const main = document.createElement('div');
    main.className = 'jdb-msgc-state-main';
    main.textContent = mainText;
    block.appendChild(main);

    if (subText) {
      const sub = document.createElement('div');
      sub.className = 'jdb-msgc-state-sub';
      sub.textContent = subText;
      block.appendChild(sub);
    }

    if (withRetry) {
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'jdb-msgc-retry';
      retry.textContent = '重试';
      retry.setAttribute('data-msgc-action', 'retry');
      retry.setAttribute('data-msgc-focus', 'state-retry');
      block.appendChild(retry);
    }
    return block;
  }

  function renderItem(
    message: ClientMessage,
    now: number,
    context: { readKeys: Record<string, number>; hiddenKeys: Record<string, number> },
  ): HTMLElement {
    const item = document.createElement('article');
    item.className = 'jdb-msgc-item';
    item.setAttribute('data-msgc-key', message.key);
    item.setAttribute('data-msgc-source', message.source);
    item.setAttribute('tabindex', '0');
    item.setAttribute('role', 'group');
    item.setAttribute('aria-label', message.title);
    item.setAttribute('data-msgc-focus', `item:${message.key}`);

    const expanded = expandedKey === message.key;
    item.setAttribute('aria-expanded', String(expanded));
    const severity = resolveSeverityKey(message.severity);
    const severityMeta = MESSAGE_SEVERITY_META[severity];
    const important = severity === 'important';
    const downgraded = message.recall === 'void' || message.expired;
    item.setAttribute('data-msgc-severity', severity);
    item.classList.add(`jdb-msgc-sev-${severity}`);
    if (important) item.classList.add('jdb-msgc-itemimportant');
    // 作废/过期的消息不铺严重度浅底，避免看起来仍然醒目
    if (!downgraded) item.classList.add('jdb-msgc-itembg');
    if (message.recall === 'void') item.classList.add('jdb-msgc-itemrecall-void');
    if (message.expired) item.classList.add('jdb-msgc-itemexpired');

    const unread = isMessageUnread(message, context);
    if (unread) item.classList.add('jdb-msgc-itemunread');

    const bar = document.createElement('span');
    bar.className = 'jdb-msgc-itembar';
    bar.setAttribute('data-msgc-severity-bar', severity);
    bar.setAttribute('aria-hidden', 'true');
    item.appendChild(bar);

    const main = document.createElement('div');
    main.className = 'jdb-msgc-itemmain';

    const top = document.createElement('div');
    top.className = 'jdb-msgc-itemtop';

    if (unread) {
      const dot = document.createElement('span');
      dot.className = 'jdb-msgc-dot';
      dot.setAttribute('data-msgc-dot', '');
      dot.setAttribute('aria-label', '未读');
      top.appendChild(dot);
    }

    const title = document.createElement('span');
    title.className = 'jdb-msgc-itemtitle';
    title.textContent = message.title;
    top.appendChild(title);

    const badge = document.createElement('span');
    badge.className = downgraded
      ? `jdb-msgc-severitybadge jdb-msgc-severitybadge-${severity} jdb-msgc-severitybadge-muted`
      : `jdb-msgc-severitybadge jdb-msgc-severitybadge-${severity}`;
    badge.textContent = severityMeta.label;
    badge.setAttribute('data-msgc-severity-badge', severity);
    top.appendChild(badge);

    const sourceTag = document.createElement('span');
    sourceTag.className = 'jdb-msgc-srctag';
    sourceTag.textContent = getSourceLabel(message.source);
    sourceTag.setAttribute('data-msgc-source-tag', message.source);
    top.appendChild(sourceTag);

    const time = document.createElement('span');
    time.className = 'jdb-msgc-itemtime';
    time.textContent = formatMessageTime(message.publishedAt, now);
    top.appendChild(time);

    main.appendChild(top);

    const summaryText = buildMessageSummary(message.body);
    if (summaryText) {
      const summary = document.createElement('p');
      summary.className = 'jdb-msgc-summary';
      summary.textContent = summaryText;
      main.appendChild(summary);
    }

    const statusLabel = resolveItemStatusLabel(message);
    if (statusLabel) {
      const status = document.createElement('div');
      status.className = 'jdb-msgc-itemstatus';
      status.setAttribute('data-msgc-item-status', message.recall === 'void' ? 'void' : message.expired ? 'expired' : 'maybe-expired');
      status.textContent = statusLabel;
      main.appendChild(status);
    }

    if (expanded) {
      main.appendChild(renderDetail(message));
    }

    item.appendChild(main);
    return item;
  }

  function renderDetail(message: ClientMessage): HTMLElement {
    const detail = document.createElement('div');
    detail.className = 'jdb-msgc-detail';
    detail.setAttribute('data-msgc-detail', message.key);

    const linksDisabled = message.recall === 'void' || message.expired;
    const read = isMessageRead(message, snapshot?.readKeys ?? {});

    if (message.expired && message.expiresAt) {
      const note = document.createElement('div');
      note.className = 'jdb-msgc-expirednote';
      note.textContent = `此消息已于 ${formatExpiredDate(message.expiresAt)} 过期`;
      detail.appendChild(note);
    }

    const paragraphs = splitMessageBody(message.body);
    const flatLength = paragraphs.join('').length;
    const collapsible = paragraphs.length > 1 || flatLength > COLLAPSE_THRESHOLD;

    const bodyEl = document.createElement('div');
    bodyEl.className = 'jdb-msgc-detailbody';
    bodyEl.setAttribute('data-collapsed', String(collapsible && !detailExpanded));
    for (const paragraph of paragraphs) {
      const p = document.createElement('p');
      p.textContent = paragraph;
      bodyEl.appendChild(p);
    }
    detail.appendChild(bodyEl);

    if (collapsible) {
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'jdb-msgc-detailtoggle';
      toggle.textContent = detailExpanded ? '收起' : '展开全文';
      toggle.setAttribute('data-msgc-action', 'expand-detail');
      toggle.setAttribute('data-msgc-focus', `expand-detail:${message.key}`);
      detail.appendChild(toggle);
    }

    if (message.links.length) {
      const linkRow = document.createElement('div');
      linkRow.className = 'jdb-msgc-links';
      for (const link of message.links) {
        const a = document.createElement('a');
        a.className = 'jdb-msgc-link';
        a.setAttribute('data-msgc-link', '');
        a.textContent = link.label;
        if (linksDisabled) {
          a.setAttribute('aria-disabled', 'true');
          a.setAttribute('href', '#');
          a.setAttribute('title', message.recall === 'void' ? '该消息已作废，链接已禁用' : '链接已禁用');
          a.setAttribute('data-msgc-focus', `link:${message.key}`);
        } else {
          a.setAttribute('href', link.url);
          a.setAttribute('target', '_blank');
          a.setAttribute('rel', 'noopener noreferrer');
          a.setAttribute('data-msgc-focus', `link:${message.key}`);
        }
        linkRow.appendChild(a);
      }
      detail.appendChild(linkRow);

      if (linksDisabled) {
        const hint = document.createElement('div');
        hint.className = 'jdb-msgc-linkhint';
        hint.textContent = '链接已禁用，不可点';
        detail.appendChild(hint);
      }
    }

    const actions = document.createElement('div');
    actions.className = 'jdb-msgc-actions';

    const readToggle = document.createElement('button');
    readToggle.type = 'button';
    readToggle.className = 'jdb-msgc-action';
    readToggle.textContent = read ? '标记未读' : '标记已读';
    readToggle.setAttribute('data-msgc-action', 'toggle-read');
    readToggle.setAttribute('data-msgc-focus', `toggle-read:${message.key}`);
    actions.appendChild(readToggle);

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'jdb-msgc-action';
    copyBtn.textContent = '复制链接';
    copyBtn.setAttribute('data-msgc-action', 'copy-link');
    copyBtn.setAttribute('data-msgc-focus', `copy-link:${message.key}`);
    if (!message.links.length || linksDisabled) {
      copyBtn.disabled = true;
    }
    actions.appendChild(copyBtn);

    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'jdb-msgc-action jdb-msgc-action-danger';
    deleteBtn.textContent = '删除本地';
    deleteBtn.setAttribute('data-msgc-action', 'delete');
    deleteBtn.setAttribute('data-msgc-focus', `delete:${message.key}`);
    actions.appendChild(deleteBtn);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'jdb-msgc-action';
    closeBtn.textContent = '关闭';
    closeBtn.setAttribute('data-msgc-action', 'close');
    closeBtn.setAttribute('data-msgc-focus', `close:${message.key}`);
    actions.appendChild(closeBtn);

    detail.appendChild(actions);
    return detail;
  }

  function resolveItemStatusLabel(message: ClientMessage): string {
    if (message.recall === 'void') return '该消息已作废';
    if (message.expired) return '已过期';
    if (message.recall === 'possibly-expired') return '可能已过期';
    return '';
  }

  function render(): void {
    if (destroyed) return;
    const activeFocus = (document.activeElement as HTMLElement | null)?.getAttribute?.('data-msgc-focus') ?? null;

    const current = snapshot;
    if (current) {
      subtitleEl.textContent = formatPanelSubtitle(current.messages.length, current.unread.total);
      const hasUnread = countUnread(current.messages, currentContext()).total > 0;
      markAllBtn.disabled = !hasUnread;
      banner.hidden = current.staleSources.length === 0;
      syncUnreadAttrs();
    } else {
      subtitleEl.textContent = '';
      markAllBtn.disabled = true;
      banner.hidden = true;
    }

    renderChips();
    renderHints();
    renderBody();

    if (activeFocus) {
      const next = panel.querySelector<HTMLElement>(`[data-msgc-focus="${cssEscape(activeFocus)}"]`);
      if (next) next.focus();
    } else if (panelOpen) {
      // 无焦点锚点时把焦点放到面板本身，保证 Esc/方向键可用
      panel.focus({ preventScroll: true });
    }
  }

  /** 把未读数写到副标题的 data 属性上，便于端到端读取与角标同步 */
  function syncUnreadAttrs(): void {
    if (!snapshot) return;
    const badgeText = formatBadgeText(snapshot.unread.total);
    subtitleEl.setAttribute('data-msgc-unread-count', String(snapshot.unread.total));
    subtitleEl.setAttribute('data-msgc-badge', badgeText);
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
      // 剪贴板不可用时不阻塞面板
    }
  }

  async function deleteLocal(key: string): Promise<void> {
    snapshot = await deps.deleteLocal(key);
    if (expandedKey === key) expandedKey = null;
    notifySnapshot();
    render();
  }

  async function refresh(): Promise<void> {
    if (refreshing) return;
    refreshing = true;
    firstLoadPending = true;
    try {
      snapshot = await deps.refresh();
    } catch {
      // 刷新自身抛错（存储异常等）不应卡死面板：保留上一次快照
    } finally {
      refreshing = false;
      firstLoadPending = false;
      notifySnapshot();
      render();
    }
  }

  function positionPanel(): void {
    const rect = anchor?.getBoundingClientRect();
    if (rect && rect.width > 0) {
      const panelWidth = 420;
      const viewportWidth = window.innerWidth || panelWidth + 32;
      const left = Math.min(
        Math.max(8, rect.right - panelWidth),
        Math.max(8, viewportWidth - panelWidth - 8),
      );
      panel.style.top = `${Math.round(rect.bottom + 8)}px`;
      panel.style.left = `${left}px`;
      panel.style.right = 'auto';
    } else {
      panel.style.top = '64px';
      panel.style.left = 'auto';
      panel.style.right = '16px';
    }
  }

  async function open(): Promise<void> {
    if (panelOpen) return;
    panelOpen = true;
    if (!overlay.isConnected) document.body.appendChild(overlay);
    overlay.hidden = false;
    positionPanel();
    document.addEventListener('keydown', onDocumentKeydown);
    onOpenChange?.(true);

    // 先出本地缓存（不联网），随后拉一次最新
    render();
    const cachedPromise = deps.loadSnapshot().then((next) => {
      if (destroyed) return;
      if (!snapshot) {
        snapshot = next;
        notifySnapshot();
        render();
      }
    }).catch(() => {});
    await cachedPromise;
    await refresh();
  }

  function close(): void {
    if (!panelOpen) return;
    panelOpen = false;
    overlay.hidden = true;
    document.removeEventListener('keydown', onDocumentKeydown);
    onOpenChange?.(false);
    anchor?.focus();
  }

  function toggle(): void {
    if (panelOpen) {
      close();
      return;
    }
    void open();
  }

  function destroy(): void {
    destroyed = true;
    close();
    overlay.remove();
  }

  return {
    open,
    close,
    toggle,
    isOpen: () => panelOpen,
    isExpanded: (key: string) => expandedKey === key,
    getSnapshot: () => snapshot,
    applySnapshot: (next: MessageCenterSnapshot) => {
      if (destroyed) return;
      snapshot = next;
      if (!panelOpen) return;
      // 重绘会清空列表容器，先把滚动位置记下来，重绘后再放回去
      const scrollTop = body.scrollTop;
      render();
      body.scrollTop = scrollTop;
    },
    setFilter: (next: MessageFilterChip) => {
      chip = next;
      render();
    },
    setQuery: (next: string) => {
      query = next;
      searchInput.value = next;
      renderBody();
    },
    toggleExpand,
    refresh,
    destroy,
  };
}

/** 过期日期：MM-DD */
function formatExpiredDate(expiresAt: number): string {
  const date = new Date(expiresAt);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${month}-${day}`;
}

/** 运行时兜底：缓存或旧数据里若混入未知严重度，按「普通」展示 */
function resolveSeverityKey(severity: RemoteMessageSeverity): RemoteMessageSeverity {
  if (severity === 'important' || severity === 'notice' || severity === 'normal') return severity;
  return 'normal';
}

/** 用于 querySelector 属性值转义的兜底（key 里可能有任意字符） */
function cssEscape(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value);
  return value.replace(/["\\]/g, '\\$&');
}
