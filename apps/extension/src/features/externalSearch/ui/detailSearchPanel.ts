/**
 * @file detailSearchPanel.ts
 * @description detailSearchPanel
 * @module features/externalSearch
 */
import { ensureDetailEnhancementPanel, findDetailEnhancementInsertionTarget, removeAllById } from '../../detailEnhancementPanel';
import { isSubtitleCatLink, isXunleiSubtitleLink, openSubtitleCatModal, openXunleiSubtitleModal } from '../../subtitles';
import { buildDetailSearchLinks } from '../application/buildDetailSearchLinks';
import { hiddenBundledSearchEngines, isBundledSearchEngine, restoreHiddenBundledSearchEngines, setSearchEngineHidden } from '../domain/searchEngines';
import type { DetailSearchInsertionTarget, DetailSearchLink, RenderDetailSearchLinksOptions } from '../domain/types';
import { injectDetailSearchStyles } from './detailSearchStyles';

export function findDetailSearchInsertionTarget(): DetailSearchInsertionTarget | null {
  const onlinePanel = document.getElementById('jdb-online-availability-panel');
  if (onlinePanel?.parentElement?.classList.contains('jdb-detail-enhancement-panel-inner')) {
    return findDetailEnhancementInsertionTarget(onlinePanel.nextSibling);
  }

  const enhancementPanel = ensureDetailEnhancementPanel();
  if (enhancementPanel) {
    const existingOnlinePanel = document.getElementById('jdb-online-availability-panel');
    return {
      parent: enhancementPanel,
      before: existingOnlinePanel?.parentElement === enhancementPanel ? existingOnlinePanel.nextSibling : null,
    };
  }

  const moviePanel = document.querySelector('.movie-panel-info');
  const directReviewButtons = moviePanel
    ? Array.from(moviePanel.children).find(child => child.classList.contains('review-buttons'))
    : null;
  if (directReviewButtons?.parentElement) {
    return { parent: directReviewButtons.parentElement, before: directReviewButtons.nextSibling };
  }

  const reviewButtons = document.querySelector('.review-buttons');
  if (reviewButtons?.parentElement) {
    return { parent: reviewButtons.parentElement, before: reviewButtons.nextSibling };
  }

  const firstBlock = moviePanel?.querySelector('.panel-block.first-block')
    || moviePanel?.querySelector('.panel-block');

  if (firstBlock?.parentElement) {
    return { parent: firstBlock.parentElement, before: firstBlock.nextSibling };
  }

  return null;
}

export function renderDetailSearchLinks(
  videoId: string,
  searchEngines: unknown,
  options: RenderDetailSearchLinksOptions = {},
): HTMLElement | null {
  // 自愈式：注入前移除全部同 id 旧节点（SPA 重挂载竞态可能已留下成双面板，remove 单节点会残留）。
  removeAllById('jdb-external-search-panel');
  removeAllById('jdb-subtitle-search-panel');

  if (options.enabled === false) return null;

  const allLinks = buildDetailSearchLinks(videoId, searchEngines);
  const showExternalSearch = options.showExternalSearch !== false;
  const externalLinks = showExternalSearch ? allLinks.filter(link => link.category !== 'subtitle') : [];
  const subtitleLinks = allLinks.filter(link => link.category === 'subtitle');
  const showSubtitleSearch = options.showSubtitleSearch !== false;

  const hiddenBundled = hiddenBundledSearchEngines(searchEngines);
  if (externalLinks.length === 0 && hiddenBundled.length === 0 && (!showSubtitleSearch || subtitleLinks.length === 0)) return null;

  const target = options.insertionTarget ? options.insertionTarget() : findDetailSearchInsertionTarget();
  if (!target) return null;

  const firstPanel = showExternalSearch && (externalLinks.length > 0 || hiddenBundled.length > 0)
    ? createDetailSearchPanel('jdb-external-search-panel', '外部搜索:', externalLinks, videoId)
    : null;
  const subtitlePanel = showSubtitleSearch && subtitleLinks.length > 0
    ? createDetailSearchPanel('jdb-subtitle-search-panel', '字幕搜索:', subtitleLinks, videoId)
    : null;

  // 隐藏态内置入口：面板给出「恢复」提示（点击全部恢复）；隐藏态写入设置后由设置监听重渲染。
  if (hiddenBundled.length > 0) {
    const restore = document.createElement('button');
    restore.type = 'button';
    restore.className = 'jdb-external-search-restore';
    restore.textContent = `内置已隐藏 ${hiddenBundled.length}`;
    restore.title = '恢复全部隐藏的内置入口';
    restore.addEventListener('click', () => { void writeBundledHidden(null, false); });
    (firstPanel || subtitlePanel)?.querySelector('.jdb-external-search-links')?.appendChild(restore);
  }

  let before = target.before;
  if (firstPanel) {
    target.parent.insertBefore(firstPanel, before);
    before = firstPanel.nextSibling;
  }
  if (subtitlePanel) {
    target.parent.insertBefore(subtitlePanel, before);
  }

  injectDetailSearchStyles();
  return firstPanel || subtitlePanel;
}

function createDetailSearchPanel(id: string, labelText: string, links: DetailSearchLink[], videoId: string): HTMLElement {
  const panel = document.createElement('div');
  panel.id = id;
  panel.className = 'panel-block jdb-external-search-panel';
  panel.dataset.jdbInjectedPanel = id;

  const label = document.createElement('strong');
  label.textContent = labelText;
  panel.appendChild(label);

  const value = document.createElement('span');
  value.className = 'value jdb-external-search-links';
  value.style.marginLeft = '0.5rem';

  links.forEach((item) => {
    const link = document.createElement('a');
    link.href = item.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.className = 'tag is-info is-light is-small jdb-external-search-link';
    if (isXunleiSubtitleLink(item)) {
      link.classList.add('jdb-xunlei-subtitle-trigger');
      link.addEventListener('click', (event) => {
        event.preventDefault();
        openXunleiSubtitleModal(videoId, item.url);
      });
    } else if (isSubtitleCatLink(item)) {
      link.classList.add('jdb-subtitlecat-subtitle-trigger');
      link.addEventListener('click', (event) => {
        event.preventDefault();
        openSubtitleCatModal(videoId, item.url);
      });
    }

    const icon = document.createElement('img');
    icon.className = 'jdb-external-search-icon';
    icon.src = item.icon;
    icon.alt = '';
    icon.onerror = () => {
      icon.src = chrome.runtime.getURL('assets/alternate-search.png');
    };

    const text = document.createElement('span');
    text.textContent = item.name;

    link.appendChild(icon);
    link.appendChild(text);
    if (isBundledSearchEngine(item.id)) {
      const hide = document.createElement('button');
      hide.type = 'button';
      hide.className = 'jdb-external-search-hide';
      hide.title = '隐藏此内置入口（可在搜索引擎设置中恢复）';
      hide.textContent = '✕';
      hide.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        void writeBundledHidden(item.id ?? null, true);
      });
      link.appendChild(hide);
    }
    value.appendChild(link);
  });

  panel.appendChild(value);
  return panel;
}

/** 写入内置入口隐藏态：id=null 时恢复全部隐藏内置；写入后设置监听重渲染面板。 */
async function writeBundledHidden(id: string | null, hidden: boolean): Promise<void> {
  const stored = await chrome.storage.local.get('settings');
  const settings = (stored?.settings ?? {}) as Record<string, unknown>;
  const current = settings.searchEngines;
  const next = id === null ? restoreHiddenBundledSearchEngines(current) : setSearchEngineHidden(current, id, hidden);
  await chrome.storage.local.set({ settings: { ...settings, searchEngines: next } });
}
