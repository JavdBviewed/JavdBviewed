/**
 * @file linkShortcuts.ts
 * @description 详情页评论区下载链接快捷入口：识别网友分享的磁力/ed2k/媒体直链，
 *              在链接之后追加「115」与「openlist」两枚离线下载推送按钮。
 * @module features/reviewUnlock
 */
import { showToast } from '../../platform/browser/toast';
import { getSettings } from '../../utils/storage';
import { handlePushToDrive115 } from '../drive115/content';
import { addOfflineDownload } from '../openlist/openlistClient';
import { normalizeOpenListSettings } from '../openlist/openlistSettingsModel';
import { beginMagnetPushFavicon, endMagnetPushFavicon } from '../videoStatus/pushFavicon';

/** 评论区链接快捷按钮的渲染选项 */
export interface ReviewLinkShortcutsOptions {
  /** 当前视频 ID，用于 115 推送的任务关联与日志 */
  videoId: string;
  /** 是否渲染「115」按钮：跟随评论区既有「磁链推送 115」子开关（enableReviewPush115） */
  enable115: boolean;
  /** 是否渲染「openlist」按钮：OpenList 无独立启停开关，跟随评论区增强主开关（见接线处注释） */
  enableOpenlist: boolean;
}

/** 媒体/归档扩展名：http(s) 链接路径以其结尾视为可下载直链 */
const MEDIA_EXTENSION_PATTERN = /\.(mp4|mkv|avi|wmv|ts|mov|iso|rar|zip|7z|torrent)$/i;

/** 下载目录段：http(s) 链接路径含 /file/ 或 /download/ 视为可下载直链 */
const DOWNLOAD_SEGMENT_PATTERN = /\/(file|download)\//i;

/** 链接 token 扫描：magnet / ed2k / http(s) 三类（排除空白与常见包裹引号） */
const LINK_TOKEN_PATTERN = /(magnet:\?[^\s\u00a0<>"']+)|(ed2k:\/\/[^\s\u00a0<>"']+)|(https?:\/\/[^\s\u00a0<>"']+)/gi;

/** 链接尾部中英文标点：评论里链接常紧跟句号、括号等，从 token 末尾剔除 */
const TRAILING_PUNCTUATION_PATTERN = /[。，、；：！？）】》」』"'`.,;:!?]+$/;

/**
 * 从评论文本中提取可下载链接 token（已剔除尾部标点）。
 * 纯函数，便于单测直接断言识别规则。
 */
export function findLinkTokens(text: string): string[] {
  const tokens: string[] = [];
  for (const match of text.matchAll(LINK_TOKEN_PATTERN)) {
    const token = trimTrailingPunctuation(match[0]);
    if (token && isDownloadLink(token)) tokens.push(token);
  }
  return tokens;
}

/** 判断链接是否可推送：magnet、ed2k 直接通过；http(s) 需命中媒体扩展名或下载目录段 */
export function isDownloadLink(link: string): boolean {
  if (/^magnet:\?/i.test(link)) return true;
  if (/^ed2k:\/\//i.test(link)) return true;
  try {
    const url = new URL(link);
    return MEDIA_EXTENSION_PATTERN.test(url.pathname) || DOWNLOAD_SEGMENT_PATTERN.test(url.pathname);
  } catch {
    return false;
  }
}

function trimTrailingPunctuation(raw: string): string {
  return raw.replace(TRAILING_PUNCTUATION_PATTERN, '');
}

/**
 * 对评论区根节点执行链接快捷按钮注入。
 * 幂等：同一容器重复调用不会重复追加（按钮宿主 span 与按钮均先查后加）。
 */
export function enhanceReviewLinkShortcuts(
  root: ParentNode | null | undefined,
  options: ReviewLinkShortcutsOptions,
): void {
  if (!root) return;
  if (!options.enable115 && !options.enableOpenlist) return;

  // JavDB 评论条目为 .review-item .content；JavBus 解锁面板条目为 .jdb-review-item > p.jdb-review-content，两种形态都扫。
  const containers = Array.from(root.querySelectorAll<HTMLElement>('.review-item .content, .jdb-review-item .jdb-review-content'));
  for (const content of containers) {
    enhanceContentLinks(content, options);
  }
}

/** 处理单条评论内容：文本节点中的链接 token 链接化后追加按钮宿主 */
function enhanceContentLinks(content: HTMLElement, options: ReviewLinkShortcutsOptions): void {
  const walker = document.createTreeWalker(
    content,
    NodeFilter.SHOW_TEXT,
    {
      acceptNode: (node: Text) => {
        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        if (!node.textContent?.trim()) return NodeFilter.FILTER_REJECT;
        // 已是链接/按钮/脚本内部，或既有「推送115」按钮、已注入的按钮宿主，不再处理
        if (parent.closest('a, button, script, style, textarea, select, .jhs-review-push-115, .jdb-review-link-shortcut')) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    },
  );

  const textNodes: Text[] = [];
  let node = walker.nextNode();
  while (node) {
    textNodes.push(node as Text);
    node = walker.nextNode();
  }

  for (const textNode of textNodes) {
    const tokens = findLinkTokens(textNode.textContent || '');
    if (tokens.length === 0) continue;
    const anchors = wrapLinkTokens(textNode, tokens);
    for (const anchor of anchors) {
      appendShortcutButtons(anchor, options);
    }
  }

  // JavDB 等站点会把评论里的资源链接自带 <a> 包裹（如 a.review-resource-link），
  // 文本节点 walker 会跳过这类锚点内部；这里补扫既有锚点，保证按钮同样追加在其后。
  for (const anchor of Array.from(content.querySelectorAll<HTMLAnchorElement>('a[href]'))) {
    const href = anchor.getAttribute('href') || '';
    if (!href || !isDownloadLink(href)) continue;
    if (anchor.closest('.jdb-review-link-shortcut')) continue;
    appendShortcutButtons(anchor, options);
  }
}

/** 把文本节点中的链接 token 逐个包装为 <a>，返回新建的锚点（保持 token 原文，供推送取参） */
function wrapLinkTokens(textNode: Text, tokens: string[]): HTMLAnchorElement[] {
  const text = textNode.textContent || '';
  const parentNode = textNode.parentNode;
  if (!parentNode) return [];

  const fragment = document.createDocumentFragment();
  const anchors: HTMLAnchorElement[] = [];
  let cursor = 0;
  for (const token of tokens) {
    const index = text.indexOf(token, cursor);
    if (index < 0) continue;
    if (index > cursor) {
      fragment.appendChild(document.createTextNode(text.slice(cursor, index)));
    }
    const anchor = document.createElement('a');
    anchor.href = token;
    anchor.textContent = token;
    fragment.appendChild(anchor);
    anchors.push(anchor);
    cursor = index + token.length;
  }
  if (cursor < text.length) {
    fragment.appendChild(document.createTextNode(text.slice(cursor)));
  }

  parentNode.replaceChild(fragment, textNode);
  return anchors;
}

/** 在链接之后追加「115」「openlist」按钮宿主与按钮（先查后加，保证幂等） */
function appendShortcutButtons(anchor: HTMLAnchorElement, options: ReviewLinkShortcutsOptions): void {
  const link = anchor.getAttribute('href') || anchor.textContent || '';
  if (!link) return;

  const host = ensureShortcutHost(anchor);
  if (options.enable115 && !host.querySelector('.jdb-review-link-115')) {
    host.appendChild(create115Button(link, options.videoId));
  }
  if (options.enableOpenlist && !host.querySelector('.jdb-review-link-openlist')) {
    host.appendChild(createOpenlistButton(link));
  }
}

/** 取得链接后的按钮宿主 span；若既有「推送115」按钮已跟随，则插在其后保持顺序 */
function ensureShortcutHost(anchor: HTMLAnchorElement): HTMLElement {
  const following: Element | null = anchor.nextElementSibling;
  if (following instanceof HTMLElement && following.classList.contains('jdb-review-link-shortcut')) return following;
  const afterPush115: Element | null = following instanceof HTMLElement && following.classList.contains('jhs-review-push-115')
    ? following.nextElementSibling
    : null;
  if (afterPush115 instanceof HTMLElement && afterPush115.classList.contains('jdb-review-link-shortcut')) return afterPush115;

  const host = document.createElement('span');
  host.className = 'jdb-review-link-shortcut';
  anchor.insertAdjacentElement('afterend', host);
  return host;
}

/** 「115」按钮：复用详情页完整 115 推送逻辑（推送中→成功按钮态与 toast 均由其内部处理） */
function create115Button(link: string, videoId: string): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'button is-success is-small jdb-review-link-115';
  button.textContent = '115';
  button.title = '推送 115 离线下载';
  button.addEventListener('click', () => {
    if (button.disabled) return;
    void handlePushToDrive115(button, videoId, link, describeLinkName(link))
      .catch(() => {
        showToast('115 推送失败', 'error');
      });
  });
  return button;
}

/** 「openlist」按钮：复用 OpenList 离线下载接口，按钮态「openlist → 推送中… → 已推送」 */
function createOpenlistButton(link: string): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'button is-info is-small jdb-review-link-openlist';
  button.textContent = 'openlist';
  button.title = '推送 OpenList 离线下载';
  button.addEventListener('click', () => {
    if (button.disabled) return;
    button.disabled = true;
    button.textContent = '推送中…';
    beginMagnetPushFavicon();
    let succeeded = false;
    void getSettings().then((current) => {
      const latest = normalizeOpenListSettings(current.openlist);
      if (!latest.baseUrl || !latest.token) throw new Error('请先配置 OpenList 服务器地址和令牌');
      return addOfflineDownload({ ...latest, urls: [link] });
    }).then((result) => {
      if (!result.success) {
        showToast(result.message || 'OpenList 推送失败', 'error');
        button.textContent = 'openlist';
        return;
      }
      succeeded = true;
      button.textContent = '已推送';
      showToast(`已推送 OpenList${result.tasks?.[0]?.id ? ` · ${result.tasks[0].id}` : ''}`, 'success');
    }).catch((error: unknown) => {
      showToast(error instanceof Error ? error.message : 'OpenList 推送失败', 'error');
      button.textContent = 'openlist';
    }).finally(() => {
      button.disabled = false;
      endMagnetPushFavicon(succeeded);
    });
  });
  return button;
}

/** 从链接推导展示名：磁链取 dn 参数，ed2k 取文件名，http 取末段路径（用于 toast 文案） */
function describeLinkName(link: string): string {
  if (/^magnet:\?/i.test(link)) {
    const dn = /[?&]dn=([^&]+)/i.exec(link)?.[1];
    return dn ? safeDecode(dn) : '磁链';
  }
  if (/^ed2k:\/\//i.test(link)) {
    // ed2k 形态：ed2k://|file|文件名|大小|根哈希|/
    const parts = link.split('|');
    const name = parts.length >= 3 ? parts[2].trim() : '';
    return name || 'ed2k 链接';
  }
  try {
    const segments = new URL(link).pathname.split('/').filter(Boolean);
    const last = segments[segments.length - 1];
    return last ? safeDecode(last) : '下载链接';
  } catch {
    return '下载链接';
  }
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
