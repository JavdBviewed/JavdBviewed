import type { VideoRecord } from '../../../types';
import type { SearchEngineTemplate } from '../../../features/externalSearch/domain/searchEngines';
import { createRecordsActionButtons, type RecordsActionButtonHandler } from './actionButtonsController';
import { createRecordsCoverElement, observeRecordsCoverImage, insertRecordsCoverElement } from './coverController';
import { bindRecordsImageTooltip, type BindRecordsImageTooltipOptions } from './imageTooltipController';
import { buildRecordsItemBaseHtml } from './recordItemViewModel';
import type { MediaStateHit } from './mediaStateFilterModel';
import { labelOf, resolveMediaStateChip } from './recordsStatusDictionary';
import { isUnifiedSiteRow, siteRowActionCapability } from './siteRecordsModel';
import { createRecordsSearchIconsContainer } from './searchIconsController';
import { resolveSiteLink, resolveStoredLinkForOpen } from '../../../features/routeManagement/siteLink';
import { normalizeCoverUrl } from '../../../shared/coverCdn';

export interface CreateRecordsItemElementOptions {
  record: VideoRecord;
  viewMode: 'list' | 'card';
  coversEnabled: boolean;
  selectedRecordIds: Set<string>;
  selectedTags: Set<string>;
  selectedListIds: Set<string>;
  listNameById: Map<string, string>;
  searchEngines: unknown;
  fallbackIconUrl: string;
  imageTooltipElement: HTMLDivElement | null;
  /** 10-24 state-dict：媒体库状态命中（视图层只收参数，不读 storage）。 */
  mediaStateHit?: MediaStateHit | null;
  /** W5b-WP1：站点记录来源徽标 HTML（未注入=空串）。 */
  siteBadgeHtml?: string;
  coverObserver: Pick<IntersectionObserver, 'observe'> | null | undefined;
  escapeHtml?: (value: string) => string;
  bindImageTooltip?: (options: BindRecordsImageTooltipOptions) => void;
  onToggleRecordSelection: (recordId: string, selected: boolean) => void;
  onToggleTagFilter: (tag: string) => void;
  onToggleListFilter: (listId: string) => void;
  actionCallbacks: {
    onToggleFavorite: RecordsActionButtonHandler;
    onEdit: RecordsActionButtonHandler;
    onRefresh: RecordsActionButtonHandler;
    onDelete: RecordsActionButtonHandler;
    onOpenListPicker: RecordsActionButtonHandler;
  };
}

function bindRecordsItemRowSelection(row: HTMLLIElement, options: CreateRecordsItemElementOptions): void {
  row.addEventListener('click', (event) => {
    if ((event.target as HTMLElement).closest('button, a, .video-tag, .video-user-tag, .video-list-tag, .video-list-more')) {
      return;
    }

    const isSelected = options.selectedRecordIds.has(options.record.id);
    options.onToggleRecordSelection(options.record.id, !isSelected);
  });
}

function bindRecordsItemFilterTags(row: HTMLLIElement, options: CreateRecordsItemElementOptions): void {
  row.querySelectorAll('.video-tag, .video-user-tag').forEach((tagElement) => {
    tagElement.addEventListener('click', (event) => {
      event.stopPropagation();
      const tag = tagElement.getAttribute('data-tag') || tagElement.getAttribute('data-user-tag');
      if (tag) options.onToggleTagFilter(tag);
    });
  });

  row.querySelectorAll('.video-list-tag').forEach((listElement) => {
    listElement.addEventListener('click', (event) => {
      event.stopPropagation();
      const listId = listElement.getAttribute('data-list-id');
      if (listId) options.onToggleListFilter(listId);
    });
  });
}

/**
 * 番号链接里的域名换到当前线路：记录里存的是当时的绝对地址，源站换域后旧域名可能已经失效。
 * 渲染后先把 href 换好；点击时若还没换完（解析还没回来），先解析再打开。
 */
function bindRecordsItemLinkResolution(row: HTMLLIElement, options: CreateRecordsItemElementOptions): void {
  const link = row.querySelector('.video-id-link') as HTMLAnchorElement | null;
  const rawUrl = String(options.record.javdbUrl || '').trim();
  if (!link || !rawUrl || rawUrl === '#') return;
  void resolveSiteLink(rawUrl).then((url) => {
    if (url && url !== rawUrl) link.href = url;
  }).catch(() => { /* 解析失败保持原链接 */ });
  link.addEventListener('click', (event) => {
    // 点击一律走「打开前解析」：它会先确认当前线路还能不能用，首选失效时换到同站可用线路。
    // 渲染时换好的 href 只用于悬停/中键/右键，不能直接放行默认跳转——那会跳过可用性检查。
    event.preventDefault();
    void resolveStoredLinkForOpen({ url: rawUrl }).then((result) => {
      const target = result.url || rawUrl;
      link.href = target;
      if (typeof chrome !== 'undefined' && chrome.tabs && typeof chrome.tabs.create === 'function') {
        chrome.tabs.create({ url: target });
      } else {
        window.open(target, '_blank', 'noopener');
      }
    }).catch(() => {
      if (typeof chrome !== 'undefined' && chrome.tabs && typeof chrome.tabs.create === 'function') {
        chrome.tabs.create({ url: rawUrl });
      } else {
        window.open(rawUrl, '_blank', 'noopener');
      }
    });
  });
}

function bindRecordsItemIdTooltip(row: HTMLLIElement, options: CreateRecordsItemElementOptions): void {
  const videoIdLink = row.querySelector('.video-id-link') as HTMLAnchorElement | null;
  if (!videoIdLink || !options.record.javdbImage) return;

  (options.bindImageTooltip || bindRecordsImageTooltip)({
    target: videoIdLink,
    tooltip: options.imageTooltipElement,
    // 历史封面可能是旧 CDN 主机名，归一后给 tooltip 用
    imageUrl: normalizeCoverUrl(options.record.javdbImage),
    title: String(options.record.title || ''),
  });
}

function createRecordsItemCover(row: HTMLLIElement, options: CreateRecordsItemElementOptions): void {
  const coverUrl = (options.record.enhancedData?.coverImage || options.record.javdbImage || '').trim();
  const bigImageUrl = (options.record.javdbImage || coverUrl || '').trim();
  const cover = createRecordsCoverElement({
    title: String(options.record.title || ''),
    coverUrl,
    tooltipImageUrl: bigImageUrl,
    fallbackUrl: options.fallbackIconUrl,
    tooltip: options.imageTooltipElement,
    bindTooltip: options.bindImageTooltip,
  });
  insertRecordsCoverElement(row, cover);
}

function createRecordsItemControls(
  iconsContainer: HTMLDivElement,
  actionButtonsContainer: HTMLDivElement,
): HTMLDivElement {
  const controlsContainer = document.createElement('div');
  controlsContainer.className = 'video-controls';
  controlsContainer.appendChild(iconsContainer);
  controlsContainer.appendChild(actionButtonsContainer);
  return controlsContainer;
}

export function createRecordsItemElement(options: CreateRecordsItemElementOptions): HTMLLIElement {
  const { record } = options;
  const row = document.createElement('li');
  row.className = 'video-item batch-mode';
  row.dataset.recordId = record.id;

  if (options.selectedRecordIds.has(record.id)) {
    row.classList.add('selected');
  }

  const iconsContainer = createRecordsSearchIconsContainer({
    engines: options.searchEngines,
    // 站点行的 id 是内部行键（`site:…`），拿去搜等于搜一串代号：这一行用这一站记的番号。
    videoId: isUnifiedSiteRow(record) ? (String(record.videoCode || '') || record.id) : record.id,
    fallbackIconUrl: options.fallbackIconUrl,
  });
  const actionButtonsContainer = createRecordsActionButtons({
    record,
    // 站点行只有收藏/删除两条写通道落得到；其余动作按能力置灰并在悬停里说明原因。
    capability: isUnifiedSiteRow(record) ? siteRowActionCapability(record.unifiedSiteRecord) : undefined,
    ...options.actionCallbacks,
  });
  const controlsContainer = createRecordsItemControls(iconsContainer, actionButtonsContainer);

  row.innerHTML = buildRecordsItemBaseHtml(record, {
    viewMode: options.viewMode,
    mediaStateHit: options.mediaStateHit,
    siteBadgeHtml: options.siteBadgeHtml || '',
    selectedTags: options.selectedTags,
    selectedListIds: options.selectedListIds,
    listNameById: options.listNameById,
    escapeHtml: options.escapeHtml,
  });

  const shouldShowCover = options.viewMode === 'card' || options.coversEnabled;
  if (shouldShowCover) {
    createRecordsItemCover(row, options);
  }

  bindRecordsItemIdTooltip(row, options);
  bindRecordsItemLinkResolution(row, options);
  bindRecordsItemRowSelection(row, options);
  bindRecordsItemFilterTags(row, options);

  if (options.viewMode === 'card') {
    row.querySelector('.video-content-wrapper')?.appendChild(iconsContainer);

    const statusSpan = document.createElement('span');
    statusSpan.className = `video-status status-${record.status}`;
    statusSpan.textContent = labelOf(String(record.status));
    row.appendChild(statusSpan);

    const mediaStateChip = resolveMediaStateChip(options.mediaStateHit);
    if (mediaStateChip) {
      const chipElement = document.createElement('span');
      chipElement.className = mediaStateChip.badgeClass;
      chipElement.textContent = mediaStateChip.label;
      chipElement.title = mediaStateChip.hint;
      row.appendChild(chipElement);
    }

    const controlsDiv = document.createElement('div');
    controlsDiv.className = 'video-controls';
    controlsDiv.appendChild(actionButtonsContainer);
    row.appendChild(controlsDiv);
  } else {
    row.appendChild(controlsContainer);
  }

  if (shouldShowCover) {
    observeRecordsCoverImage(row, options.coverObserver);
  }

  return row;
}
