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

/** Emby / Jellyfin 官方品牌字形（Simple Icons），单色填充跟随 currentColor。 */
const SERVER_ICON_PATH: Record<EmbyServerType, string> = {
  emby: 'M11.041 0c-.007 0-1.456 1.43-3.219 3.176L4.615 6.352l.512.513.512.512-2.819 2.791L0 12.961l1.83 1.848c1.006 1.016 2.438 2.46 3.182 3.209l1.351 1.359.508-.496c.28-.273.515-.498.524-.498.008 0 1.266 1.264 2.794 2.808L12.97 24l.187-.182c.23-.225 5.007-4.95 5.717-5.656l.52-.516-.502-.513c-.276-.282-.5-.52-.496-.53.003-.009 1.264-1.26 2.802-2.783 1.538-1.522 2.8-2.776 2.803-2.785.005-.012-3.617-3.684-6.107-6.193L17.65 4.6l-.505.505c-.279.278-.517.501-.53.497-.013-.005-1.27-1.267-2.793-2.805A449.655 449.655 0 0011.041 0zM9.223 7.367c.091.038 7.951 4.608 7.957 4.627.003.013-1.781 1.056-3.965 2.32a999.898 999.898 0 01-3.996 2.307c-.019.006-.026-1.266-.026-4.629 0-3.7.007-4.634.03-4.625Z',
  jellyfin: 'M12 .002C8.826.002-1.398 18.537.16 21.666c1.56 3.129 22.14 3.094 23.682 0C25.384 18.573 15.177 0 12 0zm7.76 18.949c-1.008 2.028-14.493 2.05-15.514 0C3.224 16.9 9.92 4.755 12.003 4.755c2.081 0 8.77 12.166 7.759 14.196zM12 9.198c-1.054 0-4.446 6.15-3.93 7.189.518 1.04 7.348 1.027 7.86 0 .511-1.027-2.874-7.19-3.93-7.19z',
};

function buildServerIconSvg(serverType: EmbyServerType): string {
  return `<svg class="emby-library-state-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${SERVER_ICON_PATH[serverType]}" fill="currentColor"/></svg>`;
}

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

/** 列表页「仅显示已入库」开关：字段未配置时按 false 处理，保持原有三态。 */
function isOnlyShowInLibraryOnList(): boolean {
  const settings = STATE.settings as any;
  return settings?.emby?.libraryStatus?.onlyShowInLibraryOnList === true;
}

/** 列表页入库胶囊组：站点 `.tags` 是 flex-wrap 容器，入库胶囊必须包成独立组再参与换行。 */
export const LIBRARY_STATUS_GROUP_CLASS = 'emby-library-status-group';

/**
 * 清除 root 下所有由本模块渲染的入库徽标：先整组移除（连同组内胶囊），
 * 再兜底移除组外的散落徽标（旧版直接挂在 `.tags` 下的节点，或真实观看徽标）。
 * 只动本模块自己的节点，不碰原站标签、资源标签与 115 徽标。
 */
export function clearLibraryStatusBadges(root: ParentNode): void {
  root.querySelectorAll(`.${LIBRARY_STATUS_GROUP_CLASS}`).forEach((group) => group.remove());
  root.querySelectorAll('.emby-library-status-tag').forEach((tag) => tag.remove());
}

/** 列表卡片上每个服务器类型只出一枚状态胶囊（未添加 / 未入库 / 已入库）；开启仅显示已入库时只保留命中已入库的胶囊。 */
function renderListLibraryStatusPills(container: HTMLElement, videoId: string): void {
  ensureLibraryBadgeStyles();
  const onlyShowInLibrary = isOnlyShowInLibraryOnList();
  const views = resolveListLibraryBadges(
    STATE.embyLibraryState,
    videoId,
    (STATE.settings as any)?.emby?.mediaServers,
  ).filter((view) => !onlyShowInLibrary || view.state === 'in_library');

  // 一枚都不出时不建空组，避免残留空包装
  if (views.length === 0) return;

  // 入库状态胶囊统一放进独立组：组是站点 `.tags`（flex-wrap: wrap）里的单个 flex item，
  // 当前行剩余宽度放不下整组时一起换到下一行；极窄卡片下由组内 flex-wrap 再换行。
  // 真实观看徽标（在看 N% / 真实已看）不属于入库状态胶囊，仍直接挂在 `.tags` 下按单枚流式换行，
  // 避免它挤散两枚入库胶囊（清理时仍按 `.emby-library-status-tag` 一并移除）。
  const group = document.createElement('span');
  group.className = LIBRARY_STATUS_GROUP_CLASS;
  container.appendChild(group);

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

    badge.insertAdjacentHTML('beforeend', buildServerIconSvg(view.serverType));
    const text = document.createElement('span');
    text.className = 'emby-library-state-text';
    text.textContent = `${label}${LIST_STATE_SUFFIX[view.state]}`;
    badge.appendChild(text);
    group.appendChild(badge);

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
  // 连同组包装一起清掉：重绘 / 关闭开关 / 索引刷新都不留空组，也不会叠出重复胶囊
  clearLibraryStatusBadges(container);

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

  // JavBus 列表卡没有 .video-title/.tags：信息区是 `.photo-info > span`（标题 + 原生标签 + 番号/日期）。
  // 胶囊组追加到该 span 末尾（发行日期之后）；卡片窄（167/125px），组内 flex-wrap 让两枚胶囊各占一行。
  const infoSpan = item.querySelector<HTMLElement>('.photo-info > span');
  if (infoSpan) return infoSpan;

  // AVMOO 列表卡信息区是 .movie-info（.movie-name + .movie-meta）：胶囊组追加到 .movie-meta 末尾（番号/日期之后）。
  const avmooMeta = item.querySelector<HTMLElement>('.movie-meta');
  if (avmooMeta) return avmooMeta;

  // JAVLibrary 列表卡信息区是 .id（番号）+ .title（标题）：胶囊组追加到标题之后自成一行。
  const jlTitle = item.querySelector<HTMLElement>('.videothumblist .video > .title');
  if (jlTitle) return jlTitle;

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
