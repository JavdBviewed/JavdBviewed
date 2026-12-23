/**
 * @file statusBadges.ts
 * @description 列表/详情页 Emby·JF 入库与真实观看徽章
 * @module features/embyLibrary
 */
import { STATE } from '../../contentState';
import { buildMediaItemUrl } from '../domain/libraryIndex';
import { findConfiguredLibraryMatches } from '../domain/configuredMatches';
import {
  resolveListLibraryBadges,
  type ListLibraryBadgeState,
} from '../domain/listLibraryBadges';
import {
  computeWatchState,
  formatWatchPercent,
  watchStateLabel,
  type MediaWatchState,
} from '../domain/watchState';
import type { EmbyLibraryIndexEntry, EmbyServerType } from '../types';
import badgeStyles from './libraryStatusBadges.css?inline';

type BadgeContext = 'list' | 'detail';

const SERVER_DISPLAY_NAME: Record<EmbyServerType, string> = {
  emby: 'Emby',
  jellyfin: 'Jellyfin',
};

const LIST_STATE_SUFFIX: Record<ListLibraryBadgeState, string> = {
  in_library: '已入库',
  not_in_library: '未入库',
  not_added: '未添加',
};

/** 静态图标（当前色由 CSS 按状态/服务器类型着色）。 */
const SERVER_ICON_SVG: Record<EmbyServerType, string> = {
  emby: '<svg class="emby-library-state-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M8 1.6 13.4 4.6v6.8L8 14.4l-5.4-3V4.6L8 1.6Z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M6.6 5.4v5.2L10.8 8 6.6 5.4Z" fill="currentColor"/></svg>',
  jellyfin: '<svg class="emby-library-state-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M8 1.8 14.2 12.6H1.8L8 1.8Z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M8 6.6 10 10.4H6L8 6.6Z" fill="currentColor" opacity=".55"/></svg>',
};

function ensureLibraryBadgeStyles(): void {
  if (document.getElementById('jdb-emby-library-status-style')) return;
  const style = document.createElement('style');
  style.id = 'jdb-emby-library-status-style';
  style.textContent = badgeStyles;
  document.head.appendChild(style);
}

function isLibraryStatusEnabled(context: BadgeContext): boolean {
  const settings = STATE.settings as any;
  const aggregate = settings?.libraryMatchStatus || settings?.listEnhancement?.libraryMatchStatus;
  const config = settings?.emby?.libraryStatus;
  // 列表页「列表页显示入库标签」关闭时，即使聚合匹配开关开着也不再往卡片上贴标
  if (context === 'list' && config?.showOnList === false) return false;
  if (aggregate?.enabled === true && aggregate?.sources?.emby !== false) return true;
  if (config?.enabled !== true) return false;
  if (context === 'list') return config.showOnList !== false;
  return config.showOnDetail !== false;
}

/** 入库来源标签（Emby/JF） */
function getSourceLabel(entry: EmbyLibraryIndexEntry): string {
  return entry.serverType === 'jellyfin' ? 'Jellyfin已入库' : 'Emby已入库';
}

function getSourceClassName(entry: EmbyLibraryIndexEntry): string {
  const style = entry.serverType === 'jellyfin' ? 'is-link' : 'is-success';
  return `tag ${style} is-light emby-library-status-tag emby-library-status-${entry.serverType}`;
}

/** 真实观看态徽章 class */
function getWatchClassName(state: MediaWatchState): string {
  if (state === 'watched') return 'tag is-success is-light emby-library-status-tag emby-library-watch-watched';
  if (state === 'in_progress') return 'tag is-warning is-light emby-library-status-tag emby-library-watch-progress';
  return 'tag is-info is-light emby-library-status-tag emby-library-watch-library';
}

function getWatchBadgeText(entry: EmbyLibraryIndexEntry): string | null {
  const state = computeWatchState(entry.userData);
  if (state === 'in_library' || state === 'none') return null;
  const label = watchStateLabel(state);
  if (state === 'in_progress') {
    const p = formatWatchPercent(entry.userData);
    return p ? `${label} ${p}` : label;
  }
  return label;
}

function hasLibraryIndex(): boolean {
  const state = STATE.embyLibraryState;
  if (!state) return false;
  if (Number(state.updatedAt || 0) > 0) return true;
  return Object.keys(state.entries || {}).length > 0;
}

/** 列表卡片上每个服务器类型只出一枚状态胶囊（未添加 / 未入库 / 已入库）。 */
function renderListLibraryStatusPills(container: HTMLElement, videoId: string): void {
  ensureLibraryBadgeStyles();
  const views = resolveListLibraryBadges(
    STATE.embyLibraryState,
    videoId,
    (STATE.settings as any)?.emby?.mediaServers,
  );

  for (const view of views) {
    const label = SERVER_DISPLAY_NAME[view.serverType];
    const isInLibrary = view.state === 'in_library';
    const badge = document.createElement(isInLibrary ? 'a' : 'span');
    badge.className = `tag emby-library-status-tag emby-library-state-pill emby-library-state-${view.state} emby-library-status-${view.serverType}`;
    badge.dataset.libraryState = view.state;
    badge.dataset.embyLibraryServerType = view.serverType;

    if (isInLibrary) {
      const link = badge as HTMLAnchorElement;
      const primary = view.matches[0];
      if (primary) {
        link.href = buildMediaItemUrl(primary);
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        badge.title = `${primary.serverName}: ${primary.itemName}`;
        badge.dataset.embyLibraryItemId = primary.itemId;
      }
    } else if (view.state === 'not_in_library') {
      badge.title = `已添加 ${label} 服务器，这部影片不在资料库索引里`;
    } else {
      badge.title = `还没有添加启用的 ${label} 服务器`;
    }

    badge.insertAdjacentHTML('beforeend', SERVER_ICON_SVG[view.serverType]);
    const text = document.createElement('span');
    text.className = 'emby-library-state-text';
    text.textContent = `${label}${LIST_STATE_SUFFIX[view.state]}`;
    badge.appendChild(text);
    container.appendChild(badge);

    for (const entry of view.matches) {
      appendWatchBadge(container, entry, 'list', videoId);
    }
  }
}

function appendWatchBadge(
  container: HTMLElement,
  entry: EmbyLibraryIndexEntry,
  context: BadgeContext,
  videoId: string,
): void {
  // 真实观看态（与原站「已看」分离）
  const watchText = getWatchBadgeText(entry);
  if (!watchText) return;

  const watchBadge = document.createElement('a');
  const state = computeWatchState(entry.userData);
  watchBadge.className = getWatchClassName(state);
  watchBadge.textContent = watchText;
  watchBadge.href = buildMediaItemUrl(entry);
  watchBadge.target = '_blank';
  watchBadge.rel = 'noopener noreferrer';
  watchBadge.title = `${entry.serverName} · ${watchText}（真实观看，非原站已看）`;
  watchBadge.dataset.embyLibraryWatchState = state;
  container.appendChild(watchBadge);

  // 详情页：真实已看可一键加入 115 清理清单
  if (context === 'detail' && state === 'watched') {
    const cleanBtn = document.createElement('button');
    cleanBtn.type = 'button';
    cleanBtn.className = 'tag is-danger is-light emby-library-status-tag emby-library-cleanup-btn';
    cleanBtn.textContent = '加入115清理';
    cleanBtn.title = '将此番号加入扩展内 115 待清理清单（会尝试搜索绑定文件）';
    cleanBtn.style.cursor = 'pointer';
    cleanBtn.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      void enqueueCleanupFromContent(videoId, entry);
    });
    container.appendChild(cleanBtn);
  }
}

/**
 * 为容器追加入库 + 真实观看徽章（可点击跳转服务器）
 */
export function renderLibraryStatusBadges(container: HTMLElement, videoId: string, context: BadgeContext): void {
  container.querySelectorAll('.emby-library-status-tag').forEach((tag) => tag.remove());

  if (!isLibraryStatusEnabled(context)) return;

  // 列表页：按服务器配置与索引出「未添加 / 未入库 / 已入库」三态胶囊；
  // 详情页保持原样（命中才出入库标签 + 真实观看态）。
  if (context === 'list') {
    renderListLibraryStatusPills(container, videoId);
    return;
  }

  const matches = findConfiguredLibraryMatches(STATE.embyLibraryState, videoId, (STATE.settings as any)?.emby?.mediaServers);
  if (matches.length === 0) return;

  for (const entry of matches) {
    const badge = document.createElement('a');
    badge.className = getSourceClassName(entry);
    badge.textContent = getSourceLabel(entry);
    badge.href = buildMediaItemUrl(entry);
    badge.target = '_blank';
    badge.rel = 'noopener noreferrer';
    badge.title = `${entry.serverName}: ${entry.itemName}`;
    badge.dataset.embyLibraryServerType = entry.serverType;
    badge.dataset.embyLibraryItemId = entry.itemId;
    container.appendChild(badge);

    appendWatchBadge(container, entry, context, videoId);
  }
}

async function enqueueCleanupFromContent(videoId: string, entry: EmbyLibraryIndexEntry): Promise<void> {
  try {
    const resp: any = await new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(
          {
            type: 'MEDIA_115_CLEANUP_ENQUEUE',
            code: videoId,
            title: entry.itemName || videoId,
            embyItemId: entry.itemId,
            embyServerUrl: entry.serverUrl,
          },
          (r) => resolve(r),
        );
      } catch (e) {
        resolve({ success: false, error: String(e) });
      }
    });
    if (resp?.success) {
      window.alert(
        resp.bound
          ? '已加入 115 清理清单（已尝试绑定文件）'
          : `已加入清理清单${resp.message ? `：${resp.message}` : ''}`,
      );
    } else {
      window.alert(`加入失败：${resp?.error || '未知错误'}`);
    }
  } catch (e) {
    window.alert(`加入失败：${e instanceof Error ? e.message : String(e)}`);
  }
}

export function ensureListTagContainer(item: HTMLElement): HTMLElement | null {
  let tagContainer = item.querySelector<HTMLElement>('.tags.has-addons') || item.querySelector<HTMLElement>('.tags');
  if (tagContainer) return tagContainer;

  const videoTitle = item.querySelector('.video-title');
  if (!videoTitle) return null;

  tagContainer = document.createElement('div');
  tagContainer.className = 'tags has-addons';
  videoTitle.appendChild(tagContainer);
  return tagContainer;
}

export function renderDetailLibraryStatus(videoId: string): void {
  const firstBlock = document.querySelector<HTMLElement>('.movie-panel-info .panel-block.first-block, .panel-block.first-block');
  if (!firstBlock) return;

  const existing = firstBlock.querySelector<HTMLElement>('.emby-library-detail-tags');
  if (existing) existing.remove();

  if (!isLibraryStatusEnabled('detail')) return;
  if (!hasLibraryIndex()) {
    const wrapper = document.createElement('span');
    wrapper.className = 'emby-library-detail-tags tags has-addons';
    wrapper.style.cssText = 'display:inline-flex;gap:4px;margin-left:8px;vertical-align:middle;';

    const hint = document.createElement('span');
    hint.className = 'tag is-warning is-light emby-library-sync-hint';
    hint.textContent = '资料库未同步';
    hint.title = '请先在设置页同步 Emby/Jellyfin 资料库';
    wrapper.appendChild(hint);
    firstBlock.appendChild(wrapper);
    return;
  }

  const matches = findConfiguredLibraryMatches(STATE.embyLibraryState, videoId, (STATE.settings as any)?.emby?.mediaServers);
  if (matches.length === 0) return;

  const wrapper = document.createElement('span');
  wrapper.className = 'emby-library-detail-tags tags has-addons';
  wrapper.style.cssText = 'display:inline-flex;gap:4px;margin-left:8px;vertical-align:middle;';
  renderLibraryStatusBadges(wrapper, videoId, 'detail');
  firstBlock.appendChild(wrapper);
}
