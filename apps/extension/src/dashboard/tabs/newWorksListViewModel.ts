import type { NewWorkRecord } from '../../types';
import { buildRecordsPaginationModel } from './records/paginationModel';
import { DASH_REMOTE_SRC_ATTR, isDashboardImagesEnabled } from '../../apps/dashboard/imageDisplay';
import { normalizeCoverUrl } from '../../shared/coverCdn';

export interface BuildNewWorkItemHtmlOptions {
  selected?: boolean;
}

export interface BuildNewWorksPaginationHtmlInput {
  total: number;
  currentPage: number;
  pageSize: number;
}

export function buildNewWorksLoadingHtml(): string {
  return `
                <div class="new-works-loading">
                    <i class="fas fa-spinner fa-spin"></i>
                    <div>加载中...</div>
                </div>
            `;
}

export function buildNewWorksEmptyHtml(): string {
  return `
                    <div class="new-works-empty">
                        <i class="fas fa-inbox"></i>
                        <h3>暂无新作品</h3>
                        <p>添加演员订阅后，系统会自动检查新作品</p>
                    </div>
                `;
}

export function buildNewWorksErrorHtml(): string {
  return '<div class="error-message">加载新作品列表失败</div>';
}

export function buildNewWorkItemHtml(work: NewWorkRecord, options: BuildNewWorkItemHtmlOptions = {}): string {
  const readClass = work.isRead ? 'read' : 'unread';
  const selectedClass = options.selected ? 'selected' : '';
  const tagsHtml = buildNewWorkTagsHtml(work.tags || []);

  return `
            <li class="new-work-item ${readClass} ${selectedClass}" data-work-id="${work.id}" data-javdb-url="${work.javdbUrl}" data-site-id="${work.siteId || ''}" data-site-path="${String(work.sitePath || '').replace(/"/g, '&quot;')}">
                <div class="new-work-checkbox">
                    <input type="checkbox" ${options.selected ? 'checked' : ''}>
                </div>
                ${buildNewWorkCoverHtml(work)}
                <div class="new-work-info">
                    <h3 class="new-work-title">${work.title}</h3>
                    ${buildNewWorkMetaHtml(work)}
                    ${tagsHtml}
                </div>
                <div class="new-work-actions">
                    ${!work.isRead ? '<button class="new-work-action-btn mark-read-btn" data-action="mark-read"><i class="fas fa-check-circle"></i> 标为已读</button>' : ''}
                    <button class="new-work-action-btn visit-btn" data-action="visit"><i class="fas fa-play"></i> 去看看</button>
                    <button class="new-work-action-btn delete-btn" data-action="delete"><i class="fas fa-times"></i> 移除</button>
                </div>
            </li>
        `;
}

/** 条目元信息（演员 / 发现时间 / 发行时间 / 云扫描标记）；列表原地更新时按块比对 */
export function buildNewWorkMetaHtml(work: NewWorkRecord): string {
  return `<div class="new-work-meta">
                        <span class="new-work-actor">
                            <i class="fas fa-user"></i>
                            ${work.actorName}
                        </span>
                        <span class="new-work-date">
                            <i class="fas fa-calendar"></i>
                            发现于 ${formatNewWorkDate(work.discoveredAt)}
                        </span>
                        ${work.releaseDate ? `
                            <span class="new-work-release">
                                <i class="fas fa-film"></i>
                                发行于 ${work.releaseDate}
                            </span>
                        ` : ''}
                        ${work.sourceType === 'cloud-scan' ? '<span class="new-work-source-badge">云扫描</span>' : ''}
                    </div>`;
}

export interface NewWorksPaginationButtonSpec {
  /** 按钮在分页条里的稳定标识：nav:first / page:3 / ellipsis:3-10；集合变化时按它复用节点 */
  key: string;
  className: string;
  dataPage?: number;
  title?: string;
  disabled: boolean;
  html: string;
}

/** 分页按钮描述（带稳定 key），供列表运行时按 key 增量更新分页条 */
export function buildNewWorksPaginationButtons(input: BuildNewWorksPaginationHtmlInput): NewWorksPaginationButtonSpec[] {
  const model = buildRecordsPaginationModel({
    totalCount: input.total,
    recordsPerPage: input.pageSize,
    currentPage: input.currentPage,
  });
  if (!model.visible) return [];

  const buttons: NewWorksPaginationButtonSpec[] = [];
  let lastPage: number | null = null;
  for (const item of model.items) {
    if (item.kind === 'ellipsis') {
      // 省略号用左邻页码做 key：总页数变化只改右侧边界时，省略号仍能复用不重建
      buttons.push({
        key: `ellipsis:${lastPage ?? 0}`,
        className: 'page-button ellipsis',
        disabled: true,
        html: '...',
      });
      continue;
    }
    if (item.kind === 'page') {
      buttons.push({
        key: `page:${item.page}`,
        className: `page-button${item.active ? ' active' : ''}`,
        dataPage: item.page,
        disabled: false,
        html: item.html,
      });
      lastPage = item.page;
      continue;
    }
    const targetPage = Math.min(Math.max(item.page, 1), model.pageCount);
    buttons.push({
      key: `nav:${item.kind}`,
      className: 'page-button',
      dataPage: targetPage,
      title: item.title,
      disabled: item.disabled,
      html: item.html,
    });
  }
  return buttons;
}

// 11-02 G4：页码窗口改 records 同形（复用 buildRecordsPaginationModel 纯函数）：
// 首末页恒显 + 当前页±2 窗口 + 空隙省略号；data-page/disabled 字符串契约不变
export function buildNewWorksPaginationHtml(input: BuildNewWorksPaginationHtmlInput): string {
  return buildNewWorksPaginationButtons(input)
    .map(button => {
      const dataPage = button.dataPage === undefined ? '' : ` data-page="${button.dataPage}"`;
      const title = button.title === undefined ? '' : ` title="${button.title}"`;
      const disabled = button.disabled ? ' disabled' : '';
      return `<button class="${button.className}"${dataPage}${title}${disabled}>${button.html}</button>`;
    })
    .join('');
}

export function buildNewWorkCoverHtml(work: NewWorkRecord): string {
  if (!work.coverImage) {
    return '<div class="new-work-cover-wrap"><div class="new-work-cover"></div></div>';
  }

  // L-3（cycle-5 S1-A）：hover 放大预览图改为进入视口交互时懒实例化（newWorksListRuntime.attachNewWorkItemListeners），
  // 初始 HTML 只保留 80×60 小封面，避免每个列表项都预建 560~820px 宽的大图层。
  // 历史记录里可能是旧 CDN 主机名，渲染前归一到当前 CDN（非 jdbstatic 地址原样保留）
  const coverImage = normalizeCoverUrl(work.coverImage);
  // 图片显示闸关：小封面只标 marker 不写 src（零请求），重开时 bindImageDisplayDom 补挂。
  const marker = `${DASH_REMOTE_SRC_ATTR}="${coverImage}"`;
  if (!isDashboardImagesEnabled()) {
    return `
                <div class="new-work-cover-wrap">
                    <img ${marker} alt="${work.title}" class="new-work-cover">
                </div>
                `;
  }
  return `
                <div class="new-work-cover-wrap">
                    <img src="${coverImage}" ${marker} alt="${work.title}" class="new-work-cover">
                </div>
                `;
}

export function buildNewWorkTagsHtml(tags: string[]): string {
  if (tags.length === 0) {
    return '';
  }

  return `<div class="new-work-tags">
                ${tags.slice(0, 3).map((tag: string) => `<span class="new-work-tag">${tag}</span>`).join('')}
                ${tags.length > 3 ? `<span class="new-work-tag">+${tags.length - 3}</span>` : ''}
               </div>`;
}

function formatNewWorkDate(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString('zh-CN');
}
