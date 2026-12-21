/**
 * @file unifiedMagnetItem.ts
 * @description 统一磁力结果卡片（javbuddy 融合定稿 · 磁链区）：勾选框 + 主列 + 胶囊操作 + 日期胶囊
 * @module features/magnets
 */
import { getResultSources } from '../application/resultMerge';
import {
  detectMagnetSubtitle,
  extractHashFromMagnet,
  isCrackedVersion,
  isLtxEnhanced,
} from '../application/resultMetadata';
import { getMagnetSelectionKey } from '../application/magnetFusionModel';
import type { MagnetResult } from '../domain/types';
import { createMagnetQualityTag } from './qualityTag';

export interface UnifiedMagnetItemCallbacks {
  /** 复制链接（磁力或 ed2k，url 语义） */
  copyMagnet: (url: string) => void | Promise<void>;
  /** 推送到 115（磁力或 ed2k，url 语义） */
  push115: (button: HTMLButtonElement, url: string, name: string) => void | Promise<void>;
  /** 当前行是否勾选；缺省不勾选 */
  selected?: boolean;
  /** 勾选变化：key 为跨重渲染稳定的行键 */
  onToggleSelect?: (key: string, selected: boolean) => void;
  /** 已配置 OpenList 时显示行内「推送 OpenList」按钮 */
  showOpenList?: boolean;
  pushOpenList?: (button: HTMLButtonElement, url: string) => void | Promise<void>;
}

/**
 * 从 ed2k 链接解析文件名：优先 ?dn= 查询参数，其次 |file| 段后的第 3 段。
 * 例：ed2k://|file|NAME.iso|123|ABCDEF0123456789ABCDEF0123456789|/
 */
export function extractEd2kFileName(ed2k: string): string {
  const raw = String(ed2k || '').trim();
  if (!raw) return '';
  const dnMatch = raw.match(/[?&]dn=([^&#]+)/);
  if (dnMatch) {
    try {
      return decodeURIComponent(dnMatch[1]);
    } catch {
      return dnMatch[1];
    }
  }
  const segments = raw.split('|');
  if (segments.length >= 4 && /^ed2k:\/\/$/i.test(segments[0]) && segments[1] === 'file') {
    return segments[2].trim();
  }
  return '';
}

/** ed2k 文件名截断显示 */
function truncateEd2kName(name: string, max = 60): string {
  return name.length > max ? `${name.slice(0, max)}…` : name;
}

function sourcePillClass(source: string): string {
  const key = source.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (key === 'javdb') return 'jdb-mag-pill--javdb';
  if (key === 'sukebei') return 'jdb-mag-pill--sukebei';
  if (key === 'btdig' || key === 'bt') return 'jdb-mag-pill--btd';
  return 'jdb-mag-pill--other';
}

function createPill(text: string, className: string): HTMLSpanElement {
  const pill = document.createElement('span');
  pill.className = `jdb-mag-pill ${className}`;
  pill.textContent = text;
  return pill;
}

export function createUnifiedMagnetItem(result: MagnetResult, index: number, callbacks: UnifiedMagnetItemCallbacks): HTMLElement {
  const item = document.createElement('div');
  item.className = `item is-desktop jdb-magnet-row jdb-mag-card ${index % 2 === 0 ? '' : 'odd'} privacy-protected`;
  if (result.source !== 'JavDB') item.classList.add('is-external-source');
  item.setAttribute('data-privacy-protected', 'true');
  item.setAttribute('data-source', result.source);
  item.style.display = 'flex';
  item.style.alignItems = 'center';
  item.style.flexWrap = 'nowrap';

  // 勾选框：按番号+资源名稳定恢复，不依赖 DOM 引用
  const checkWrap = document.createElement('label');
  checkWrap.className = 'jdb-mag-check';
  checkWrap.title = '勾选后可批量复制 / 推送';
  const check = document.createElement('input');
  check.type = 'checkbox';
  check.className = 'jdb-mag-check-input';
  check.checked = callbacks.selected === true;
  check.setAttribute('aria-label', `选择 ${result.name}`);
  const selectionKey = getMagnetSelectionKey(result);
  check.addEventListener('change', () => callbacks.onToggleSelect?.(selectionKey, check.checked));
  checkWrap.appendChild(check);
  item.appendChild(checkWrap);

  // 主列：标题 / 元信息与标签 / ed2k 子行
  const nameColumn = document.createElement('div');
  nameColumn.className = 'magnet-name jdb-magnet-main';
  nameColumn.style.flex = '1 1 auto';
  nameColumn.style.minWidth = '0';

  const magnetUrl = String(result.magnet || '').trim();
  const ed2kUrl = String(result.ed2k || '').trim();
  const primaryUrl = magnetUrl || ed2kUrl;

  const magnetLink = document.createElement('a');
  magnetLink.className = 'jdb-magnet-link jdb-mag-card-link';
  magnetLink.href = primaryUrl;
  magnetLink.title = '右键点击并选择「复制链接地址」';

  const nameSpan = document.createElement('span');
  nameSpan.className = 'name jdb-magnet-title privacy-protected';
  nameSpan.setAttribute('data-privacy-protected', 'true');
  nameSpan.textContent = result.name;
  nameSpan.style.display = 'block';
  nameSpan.style.overflow = 'hidden';
  nameSpan.style.textOverflow = 'ellipsis';
  nameSpan.style.whiteSpace = 'nowrap';
  nameSpan.title = result.name;
  magnetLink.appendChild(nameSpan);

  const metaSpan = document.createElement('span');
  metaSpan.className = 'meta jdb-magnet-meta';
  const sourceLabels = getResultSources(result);
  const metaParts: string[] = [];
  if (result.size) metaParts.push(result.size);
  if (typeof result.fileCount === 'number' && result.fileCount > 0) metaParts.push(`${result.fileCount} 个文件`);
  metaSpan.textContent = metaParts.join(' · ') || sourceLabels.join(' / ');
  if (result.size) {
    const sizeSpan = document.createElement('span');
    sizeSpan.className = 'jdb-mag-size';
    sizeSpan.textContent = result.size;
    metaSpan.textContent = '';
    metaSpan.appendChild(sizeSpan);
    if (typeof result.fileCount === 'number' && result.fileCount > 0) {
      const filesSpan = document.createElement('span');
      filesSpan.className = 'jdb-mag-files';
      filesSpan.textContent = `${result.fileCount} 个文件`;
      metaSpan.appendChild(filesSpan);
    }
  }

  const tagsDiv = document.createElement('div');
  tagsDiv.className = 'tags jdb-magnet-tags jdb-mag-tags';
  sourceLabels.forEach((source) => {
    const sourceTag = document.createElement('span');
    sourceTag.className = `tag is-${source === 'JavDB' ? 'info' : 'danger'} is-small jdb-magnet-source-tag jdb-mag-pill jdb-mag-pill--source ${sourcePillClass(source)}`;
    sourceTag.textContent = source;
    sourceTag.setAttribute('data-source', source);
    tagsDiv.appendChild(sourceTag);
  });
  if (result.quality) {
    tagsDiv.appendChild(createPill(String(result.quality).toUpperCase().replace('P', 'p'), 'jdb-mag-pill--quality'));
  }
  if (result.hasSubtitle || detectMagnetSubtitle(result.name)) {
    tagsDiv.appendChild(createPill('字幕', 'jdb-mag-pill--subtitle'));
  }
  if (isCrackedVersion(result.name)) {
    tagsDiv.appendChild(createPill('破解', 'jdb-mag-pill--crack'));
  }
  if (isLtxEnhanced(result.name)) {
    tagsDiv.appendChild(createPill('LTX 增强', 'jdb-mag-pill--ltx'));
  }
  tagsDiv.appendChild(createMagnetQualityTag(result));

  nameColumn.appendChild(magnetLink);

  // 元信息行：大小 / 文件数 + 胶囊标签行（来源、清晰度、字幕、破解、LTX）
  const metaRow = document.createElement('div');
  metaRow.className = 'jdb-mag-meta-row';
  metaRow.append(metaSpan, tagsDiv);
  if (!metaSpan.textContent && sourceLabels.length === 0) {
    metaSpan.textContent = sourceLabels.join(' / ');
  }
  nameColumn.appendChild(metaRow);

  // 磁力 + ed2k 双链接：追加紧凑 ed2k 子行；纯 ed2k 行主链接即 ed2k
  if (magnetUrl && ed2kUrl) {
    const ed2kLine = document.createElement('div');
    ed2kLine.className = 'jdb-ed2k-line';
    ed2kLine.style.display = 'flex';
    ed2kLine.style.alignItems = 'center';
    ed2kLine.style.gap = '6px';
    ed2kLine.style.marginTop = '2px';
    ed2kLine.style.minWidth = '0';

    const ed2kTag = document.createElement('span');
    ed2kTag.className = 'tag is-small is-light jdb-ed2k-tag jdb-mag-pill jdb-mag-pill--ed2k';
    ed2kTag.textContent = 'ed2k';
    ed2kTag.style.flexShrink = '0';

    const ed2kFileName = extractEd2kFileName(ed2kUrl) || result.name;
    const ed2kAnchor = document.createElement('a');
    ed2kAnchor.className = 'jdb-ed2k-link';
    ed2kAnchor.href = ed2kUrl;
    ed2kAnchor.title = ed2kFileName;
    ed2kAnchor.textContent = truncateEd2kName(ed2kFileName);
    ed2kAnchor.style.overflow = 'hidden';
    ed2kAnchor.style.textOverflow = 'ellipsis';
    ed2kAnchor.style.whiteSpace = 'nowrap';
    ed2kAnchor.style.minWidth = '0';
    ed2kAnchor.style.flex = '0 1 auto';

    const ed2kCopyButton = document.createElement('button');
    ed2kCopyButton.type = 'button';
    ed2kCopyButton.className = 'button is-info is-small is-light jdb-ed2k-copy';
    ed2kCopyButton.textContent = '复制';
    ed2kCopyButton.addEventListener('click', () => callbacks.copyMagnet(ed2kUrl));

    const ed2kPushButton = document.createElement('button');
    ed2kPushButton.type = 'button';
    ed2kPushButton.className = 'button is-success is-small is-light jdb-ed2k-push drive115-push-btn';
    ed2kPushButton.title = '推送该 ed2k 链接到115网盘离线下载';
    ed2kPushButton.textContent = '推送115';
    ed2kPushButton.addEventListener('click', () => callbacks.push115(ed2kPushButton, ed2kUrl, result.name));

    ed2kLine.append(ed2kTag, ed2kAnchor, ed2kCopyButton, ed2kPushButton);
    nameColumn.appendChild(ed2kLine);
  }

  // 右侧操作胶囊：复制 / 下载 / 推送115（OpenList 由 openlist/content.ts 按配置追加）
  const buttonsColumn = document.createElement('div');
  buttonsColumn.className = 'buttons jdb-mag-actions';
  buttonsColumn.style.flex = '0 0 auto';
  buttonsColumn.style.display = 'flex';
  buttonsColumn.style.alignItems = 'center';
  buttonsColumn.style.gap = '6px';

  const copyButton = document.createElement('button');
  copyButton.type = 'button';
  copyButton.className = 'button is-info is-small jdb-mag-btn jdb-mag-btn--copy';
  copyButton.textContent = '复制';
  copyButton.addEventListener('click', () => callbacks.copyMagnet(primaryUrl));

  let downloadButton: HTMLAnchorElement | null = null;
  if (magnetUrl) {
    downloadButton = document.createElement('a');
    downloadButton.className = 'button is-info is-small jdb-mag-btn jdb-mag-btn--download';
    downloadButton.href = `https://keepshare.org/aa36p03v/magnet%3A%3Fxt%3Durn%3Abtih%3A${extractHashFromMagnet(result.magnet)}`;
    downloadButton.target = '_blank';
    downloadButton.rel = 'noopener noreferrer';
    downloadButton.textContent = '下载';
  }

  const push115Button = document.createElement('button');
  push115Button.type = 'button';
  push115Button.className = 'button is-success is-small drive115-push-btn jdb-mag-btn jdb-mag-btn--push';
  push115Button.title = '推送到115网盘离线下载';
  push115Button.textContent = '推送115';
  push115Button.addEventListener('click', () => callbacks.push115(push115Button, primaryUrl, result.name));

  buttonsColumn.appendChild(copyButton);
  if (downloadButton) buttonsColumn.appendChild(downloadButton);
  buttonsColumn.appendChild(push115Button);
  if (callbacks.showOpenList === true) {
    const openListButton = document.createElement('button');
    openListButton.type = 'button';
    openListButton.className = 'button is-success is-small openlist-push-btn jdb-mag-btn jdb-mag-btn--openlist';
    openListButton.textContent = '推送 OpenList';
    openListButton.addEventListener('click', () => { void callbacks.pushOpenList?.(openListButton, primaryUrl); });
    buttonsColumn.appendChild(openListButton);
  }

  // 日期胶囊
  const dateColumn = document.createElement('div');
  dateColumn.className = 'date jdb-mag-date';
  dateColumn.style.flexShrink = '0';
  const timeSpan = document.createElement('span');
  timeSpan.className = 'time';
  timeSpan.textContent = result.date || 'Unknown';
  dateColumn.appendChild(timeSpan);

  item.appendChild(nameColumn);
  item.appendChild(buttonsColumn);
  item.appendChild(dateColumn);
  return item;
}
