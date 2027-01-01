/**
 * @file messageItemView.ts
 * @description 消息条目与展开正文的共用渲染：面板与「查看全部消息」页保持同一套结构与动作
 * @module features/messageCenter
 */
import {
  buildMessageSummary,
  formatMessageTime,
  getSourceLabel,
  isMessageRead,
  isMessageUnread,
  splitMessageBody,
} from '../domain/messageQueries';
import type { ClientMessage, RemoteMessageSeverity } from '../domain/types';
import { MESSAGE_SEVERITY_META } from './messageCenterStyles';

/** 正文超过这个长度（或含多段）才给「展开全文」按钮，避免短消息多一个无用按钮 */
const COLLAPSE_THRESHOLD = 80;

export interface MessageItemRenderContext {
  readKeys: Record<string, number>;
  hiddenKeys: Record<string, number>;
  /** 当前条目是否展开 */
  expanded: boolean;
  /** 展开后的正文是否再展开全文 */
  detailExpanded: boolean;
}

/** 渲染一条消息：未读点、标题、严重度徽标、来源标签、时间、摘要、状态与展开正文 */
export function renderMessageItem(
  message: ClientMessage,
  now: number,
  context: MessageItemRenderContext,
): HTMLElement {
  const item = document.createElement('article');
  item.className = 'jdb-msgc-item';
  item.setAttribute('data-msgc-key', message.key);
  item.setAttribute('data-msgc-source', message.source);
  item.setAttribute('tabindex', '0');
  item.setAttribute('role', 'group');
  item.setAttribute('aria-label', message.title);
  item.setAttribute('data-msgc-focus', `item:${message.key}`);
  item.setAttribute('aria-expanded', String(context.expanded));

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

  const unread = isMessageUnread(message, { readKeys: context.readKeys, hiddenKeys: context.hiddenKeys });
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

  // 快捷删除：不用展开正文，点条目上的图标直接本地删除（事件委托会拦下，不触发展开/标已读）
  const quickDelete = document.createElement('button');
  quickDelete.type = 'button';
  quickDelete.className = 'jdb-msgc-quickdelete';
  quickDelete.title = '删除本地';
  quickDelete.setAttribute('aria-label', '删除本地消息');
  quickDelete.setAttribute('data-msgc-action', 'delete');
  quickDelete.setAttribute('data-msgc-focus', `quick-delete:${message.key}`);
  const quickDeleteIcon = document.createElement('i');
  quickDeleteIcon.className = 'fas fa-trash';
  quickDeleteIcon.setAttribute('aria-hidden', 'true');
  quickDelete.appendChild(quickDeleteIcon);
  top.appendChild(quickDelete);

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
    status.setAttribute(
      'data-msgc-item-status',
      message.recall === 'void' ? 'void' : message.expired ? 'expired' : 'maybe-expired',
    );
    status.textContent = statusLabel;
    main.appendChild(status);
  }

  if (context.expanded) {
    main.appendChild(renderMessageDetail(message, {
      detailExpanded: context.detailExpanded,
      readKeys: context.readKeys,
    }));
  }

  item.appendChild(main);
  return item;
}

export interface MessageDetailRenderOptions {
  detailExpanded: boolean;
  readKeys: Record<string, number>;
}

/** 渲染展开后的正文：过期提示、正文段落、展开全文、链接与动作按钮 */
export function renderMessageDetail(
  message: ClientMessage,
  options: MessageDetailRenderOptions,
): HTMLElement {
  const detail = document.createElement('div');
  detail.className = 'jdb-msgc-detail';
  detail.setAttribute('data-msgc-detail', message.key);

  const linksDisabled = message.recall === 'void' || message.expired;
  const read = isMessageRead(message, options.readKeys);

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
  bodyEl.setAttribute('data-collapsed', String(collapsible && !options.detailExpanded));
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
    toggle.textContent = options.detailExpanded ? '收起' : '展开全文';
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

export function resolveItemStatusLabel(message: ClientMessage): string {
  if (message.recall === 'void') return '该消息已作废';
  if (message.expired) return '已过期';
  if (message.recall === 'possibly-expired') return '可能已过期';
  return '';
}

/** 过期日期：MM-DD */
export function formatExpiredDate(expiresAt: number): string {
  const date = new Date(expiresAt);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${month}-${day}`;
}

/** 运行时兜底：缓存或旧数据里若混入未知严重度，按「普通」展示 */
export function resolveSeverityKey(severity: RemoteMessageSeverity): RemoteMessageSeverity {
  if (severity === 'important' || severity === 'notice' || severity === 'normal') return severity;
  return 'normal';
}

export type MessageListState = 'empty' | 'error' | 'filtered-empty';

/** 空态 / 失败态 / 过滤后空态：面板与全部消息页共用 */
export function renderMessageStateBlock(
  state: MessageListState,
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
