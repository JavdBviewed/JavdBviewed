import { bindRecordsImageTooltip, type BindRecordsImageTooltipOptions } from './imageTooltipController';
import { DASH_REMOTE_SRC_ATTR, isDashboardImagesEnabled } from '../../../apps/dashboard/imageDisplay';
import { normalizeCoverUrl } from '../../../shared/coverCdn';

export interface CreateRecordsCoverElementOptions {
  title: string;
  coverUrl: string;
  tooltipImageUrl: string;
  fallbackUrl: string;
  tooltip: HTMLDivElement | null;
  bindTooltip?: (options: BindRecordsImageTooltipOptions) => void;
}

export function createRecordsCoverElement(options: CreateRecordsCoverElementOptions): HTMLDivElement {
  const cover = document.createElement('div');
  cover.className = 'video-cover skeleton';

  const image = document.createElement('img');
  image.className = 'video-cover-img';
  image.alt = options.title;

  // 历史封面链接可能指向旧 CDN 主机，落 DOM 前归一到当前 CDN（非 jdbstatic 地址原样保留）
  const coverUrl = normalizeCoverUrl(options.coverUrl);
  const tooltipImageUrl = normalizeCoverUrl(options.tooltipImageUrl);

  if (coverUrl) {
    // marker 常驻（闸关→hydrate 重开补挂、已载图被 CSS 隐藏）；闸关时不写 data-src→不进懒加载观察，零请求
    image.setAttribute(DASH_REMOTE_SRC_ATTR, coverUrl);
    if (isDashboardImagesEnabled()) {
      image.setAttribute('data-src', coverUrl);
    }
  } else {
    image.src = options.fallbackUrl;
    image.classList.add('loaded');
    cover.classList.remove('skeleton');
  }

  cover.appendChild(image);

  if (tooltipImageUrl) {
    (options.bindTooltip || bindRecordsImageTooltip)({
      target: cover,
      tooltip: options.tooltip,
      imageUrl: tooltipImageUrl,
      title: options.title,
      showDelayMs: 120,
    });
  }

  return cover;
}

export function insertRecordsCoverElement(row: HTMLElement, cover: HTMLElement): void {
  if (row.firstChild) {
    row.insertBefore(cover, row.firstChild);
    return;
  }
  row.appendChild(cover);
}

export function observeRecordsCoverImage(
  coverOrRow: HTMLElement,
  observer: Pick<IntersectionObserver, 'observe'> | null | undefined,
): void {
  const image = coverOrRow.matches('.video-cover-img')
    ? coverOrRow as HTMLImageElement
    : coverOrRow.querySelector('.video-cover-img') as HTMLImageElement | null;

  if (image && image.getAttribute('data-src')) {
    observer?.observe(image);
  }
}
