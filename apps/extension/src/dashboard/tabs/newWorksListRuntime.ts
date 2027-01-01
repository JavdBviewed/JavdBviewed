import type { NewWorkRecord } from '../../types';
import type { NewWorksStats } from '../../types';
import type { NewWorksFilters } from './newWorksFilterTypes';
import {
  buildNewWorkCoverHtml,
  buildNewWorkItemHtml,
  buildNewWorkMetaHtml,
  buildNewWorkTagsHtml,
  buildNewWorksEmptyHtml,
  buildNewWorksErrorHtml,
  buildNewWorksLoadingHtml,
  buildNewWorksPaginationButtons,
  type NewWorksPaginationButtonSpec,
} from './newWorksListViewModel';
import { DASH_REMOTE_SRC_ATTR, isDashboardImagesEnabled } from '../../apps/dashboard/imageDisplay';

export interface NewWorksListRuntimeHandlers {
  markWorksAsRead(workIds: string[]): Promise<void>;
  visitWork(workId: string): Promise<void>;
  deleteWorks(workIds: string[]): Promise<void>;
  updateBatchOperations(): void;
  onSelectionChanged?(): void;
}

export interface RenderNewWorksListResult {
  works: NewWorkRecord[];
  total: number;
  stats?: NewWorksStats;
}

export interface RenderNewWorksListRuntimeDeps extends NewWorksListRuntimeHandlers {
  getNewWorks(query: NewWorksFilters & { page: number; pageSize: number }): Promise<RenderNewWorksListResult>;
  setPage(page: number): void;
  render(): Promise<void>;
  updateBatchOpenUnreadButton(): void;
  setAllResultsAvailable?(total: number | undefined): void;
  logInfo(message: string, data?: unknown): void;
  logWarn(message: string): void;
  logError(message: string, error: unknown): void;
}

export interface RenderNewWorksListRuntimeInput {
  filters: NewWorksFilters;
  page: number;
  pageSize: number;
  selectedWorks: Set<string>;
  deps: RenderNewWorksListRuntimeDeps;
  doc?: Document;
}

export async function renderNewWorksListRuntime(input: RenderNewWorksListRuntimeInput): Promise<RenderNewWorksListResult | undefined> {
  const { filters, page, pageSize, selectedWorks, deps, doc = document } = input;
  const container = doc.getElementById('newWorksList');
  if (!container) {
    deps.logWarn('未找到新作品列表容器');
    return undefined;
  }

  const renderKey = `${filters.search}\u0000${filters.filter}\u0000${filters.sort}\u0000${page}\u0000${pageSize}`;
  const previousKey = container.getAttribute('data-nwb-render-key') || '';
  const hasRendered = container.querySelector('.new-work-item, .new-works-empty, .error-message') !== null;
  const sameView = hasRendered && previousKey === renderKey;

  try {
    deps.logInfo('开始渲染新作品列表，当前过滤条件:', filters);
    deps.setAllResultsAvailable?.(undefined);
    // 只有第一次还没内容时才显示加载占位；之后刷新（番号库状态更新、页签切回等）保留旧列表，
    // 拿到新数据后按 id 做差分更新，避免整块闪成「加载中...」再闪回来。
    if (!hasRendered) container.innerHTML = buildNewWorksLoadingHtml();

    const result = await deps.getNewWorks({
      ...filters,
      page,
      pageSize,
    });

    deps.logInfo('获取到新作品数据:', result);

    if (result.works.length === 0) {
      deps.logInfo('没有新作品数据，显示空状态');
      renderNewWorksCounts(filters, 0, doc);
      renderNewWorksPagination({ total: 0, page, pageSize, deps, doc });
      deps.setAllResultsAvailable?.(0);
      container.setAttribute('data-nwb-render-key', renderKey);
      const currentItems = Array.from(container.querySelectorAll<HTMLElement>('.new-work-item'));
      if (sameView && currentItems.length > 0) {
        // 同查询下结果变空：先让现有条目逐个收起，收完再显示空态，不瞬间清空
        scheduleEmptyStateAfterItemsLeave(container, doc);
      } else if (!container.querySelector('.new-works-empty')) {
        installNewWorksEmptyState(container, doc);
      }
      return result;
    }

    deps.logInfo(`开始渲染 ${result.works.length} 个新作品`);
    // 上一轮空结果过渡还没收完时，取消它的定时安装，避免把新列表覆盖成空态
    container.removeAttribute('data-nwb-empty-token');
    if (sameView && container.querySelector('.new-work-item')) {
      updateNewWorksListItemsInPlace(container, result.works, selectedWorks, doc);
    } else {
      container.innerHTML = result.works
        .map(work => buildNewWorkItemHtml(work, { selected: selectedWorks.has(work.id) }))
        .join('');
      container.querySelectorAll('.new-work-item').forEach(item => item.classList.add('new-work-item--enter'));
    }
    container.setAttribute('data-nwb-render-key', renderKey);
    renderNewWorksCounts(filters, result.total, doc);
    renderNewWorksPagination({ total: result.total, page, pageSize, deps, doc });
    deps.updateBatchOpenUnreadButton();
    attachNewWorkItemListeners(selectedWorks, deps, doc);
    deps.setAllResultsAvailable?.(result.total);
    deps.logInfo('新作品列表渲染完成');
    return result;
  } catch (error) {
    deps.logError('渲染新作品列表失败:', error);
    container.removeAttribute('data-nwb-empty-token');
    container.innerHTML = buildNewWorksErrorHtml();
    container.removeAttribute('data-nwb-render-key');
    deps.setAllResultsAvailable?.(undefined);
    return undefined;
  }
}

/** 把一段作品 HTML 变成真实节点（用于差分更新新增条目） */
function createNewWorkItemElement(work: NewWorkRecord, selectedWorks: Set<string>, doc: Document): HTMLElement {
  const tpl = doc.createElement('template');
  tpl.innerHTML = buildNewWorkItemHtml(work, { selected: selectedWorks.has(work.id) }).trim();
  return tpl.content.firstElementChild as HTMLElement;
}

const EMPTY_STATE_DELAY_MS = 280;

/** 安装空态并带淡入类（首次为空、换筛选为空、条目收完后的空态共用） */
function installNewWorksEmptyState(container: HTMLElement, doc: Document): void {
  container.removeAttribute('data-nwb-empty-token');
  container.innerHTML = buildNewWorksEmptyHtml();
  container.querySelector('.new-works-empty')?.classList.add('new-works-empty--enter');
}

/** 同查询下结果变空：让现有条目收起，收完再挂空态；期间有新的列表渲染会移除 data-nwb-empty-token 取消 */
function scheduleEmptyStateAfterItemsLeave(container: HTMLElement, doc: Document): void {
  const items = Array.from(container.querySelectorAll<HTMLElement>('.new-work-item'));
  const token = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  container.setAttribute('data-nwb-empty-token', token);
  items.forEach(item => removeNewWorkItemWithAnimation(item, doc));
  const view = doc.defaultView;
  const timer = view?.setTimeout?.bind(view) ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  timer(() => {
    if (container.getAttribute('data-nwb-empty-token') !== token) return;
    if (container.querySelector('.new-work-item')) return;
    installNewWorksEmptyState(container, doc);
  }, EMPTY_STATE_DELAY_MS);
}

/** 取一段 HTML 的首个元素节点（用于原地比对/插入） */
function parseFirstElementHtml(html: string, doc: Document): HTMLElement | null {
  const template = doc.createElement('template');
  template.innerHTML = html.trim();
  return template.content.firstElementChild as HTMLElement | null;
}

function normalizeHtmlForCompare(html: string): string {
  return html.replace(/\s+/g, ' ').trim();
}

/** 已有条目：标题 / 封面 / 元信息 / 标签 / 链接属性 / 勾选有变化时只更新对应块，节点与未变化的图片保留 */
function syncNewWorkItemContent(
  item: HTMLElement,
  work: NewWorkRecord,
  selectedWorks: Set<string>,
  doc: Document,
): void {
  const attrs: Array<[string, string]> = [
    ['data-javdb-url', work.javdbUrl || ''],
    ['data-site-id', work.siteId || ''],
    ['data-site-path', work.sitePath || ''],
  ];
  attrs.forEach(([name, value]) => {
    if ((item.getAttribute(name) || '') !== value) item.setAttribute(name, value);
  });

  const wantSelected = selectedWorks.has(work.id);
  if (item.classList.contains('selected') !== wantSelected) {
    item.classList.toggle('selected', wantSelected);
    const checkbox = item.querySelector<HTMLInputElement>('input[type="checkbox"]');
    if (checkbox) checkbox.checked = wantSelected;
  }

  const titleEl = item.querySelector('.new-work-title');
  if (titleEl && titleEl.textContent !== work.title) titleEl.textContent = work.title;

  const coverWrap = item.querySelector('.new-work-cover-wrap');
  if (coverWrap) {
    const desiredWrap = parseFirstElementHtml(buildNewWorkCoverHtml(work), doc);
    const desiredImg = desiredWrap?.querySelector<HTMLImageElement>('img.new-work-cover');
    const currentImg = coverWrap.querySelector<HTMLImageElement>('img.new-work-cover');
    if (desiredWrap && desiredImg && currentImg) {
      const desiredSrc = desiredImg.getAttribute('src') || '';
      const currentSrc = currentImg.getAttribute('src') || '';
      if (desiredSrc !== currentSrc) {
        coverWrap.innerHTML = desiredWrap.innerHTML;
      } else {
        // 封面地址没变：只同步延迟加载标记与 alt，避免图片重新加载闪一下
        const desiredMarker = desiredImg.getAttribute(DASH_REMOTE_SRC_ATTR) || '';
        if ((currentImg.getAttribute(DASH_REMOTE_SRC_ATTR) || '') !== desiredMarker) {
          currentImg.setAttribute(DASH_REMOTE_SRC_ATTR, desiredMarker);
        }
        const desiredAlt = desiredImg.getAttribute('alt') || '';
        if ((currentImg.getAttribute('alt') || '') !== desiredAlt) currentImg.setAttribute('alt', desiredAlt);
      }
    } else if (!desiredWrap || normalizeHtmlForCompare(coverWrap.innerHTML) !== normalizeHtmlForCompare(desiredWrap.innerHTML)) {
      coverWrap.innerHTML = desiredWrap ? desiredWrap.innerHTML : '';
    }
  }

  const metaEl = item.querySelector('.new-work-meta');
  if (metaEl) {
    const desiredMeta = parseFirstElementHtml(buildNewWorkMetaHtml(work), doc);
    if (desiredMeta && normalizeHtmlForCompare(metaEl.outerHTML) !== normalizeHtmlForCompare(desiredMeta.outerHTML)) {
      metaEl.innerHTML = desiredMeta.innerHTML;
    }
  }

  const tagsEl = item.querySelector('.new-work-tags');
  const tagsHtml = buildNewWorkTagsHtml(work.tags || []).trim();
  if (tagsHtml) {
    const desiredTags = parseFirstElementHtml(tagsHtml, doc);
    if (desiredTags) {
      if (tagsEl) {
        if (normalizeHtmlForCompare(tagsEl.outerHTML) !== normalizeHtmlForCompare(desiredTags.outerHTML)) {
          tagsEl.innerHTML = desiredTags.innerHTML;
        }
      } else {
        const info = item.querySelector('.new-work-info');
        const meta = item.querySelector('.new-work-meta');
        if (info) info.insertBefore(desiredTags, meta ? meta.nextSibling : null);
      }
    }
  } else if (tagsEl) {
    tagsEl.remove();
  }
}

/** 已有条目只发生已读/未读变化时，原地换状态类与「标为已读」按钮，不重建节点（避免图片/悬停闪） */
function syncNewWorkItemReadState(item: HTMLElement, work: NewWorkRecord, doc: Document): void {
  const wantRead = work.isRead === true;
  if (item.classList.contains('read') === wantRead) return;
  item.classList.toggle('read', wantRead);
  item.classList.toggle('unread', !wantRead);
  const actions = item.querySelector('.new-work-actions');
  if (!actions) return;
  const markReadBtn = actions.querySelector('.new-work-action-btn.mark-read-btn');
  if (wantRead) {
    markReadBtn?.remove();
    return;
  }
  if (!markReadBtn) {
    const btn = doc.createElement('button');
    btn.className = 'new-work-action-btn mark-read-btn';
    btn.setAttribute('data-action', 'mark-read');
    btn.innerHTML = '<i class="fas fa-check-circle"></i> 标为已读';
    actions.insertBefore(btn, actions.firstChild);
  }
}

/** 条目离场：先固定高度再收起，高度/透明度过渡完再移除节点 */
function removeNewWorkItemWithAnimation(item: HTMLElement, doc: Document): void {
  if (item.getAttribute('data-nwb-leaving') === '1') return;
  item.setAttribute('data-nwb-leaving', '1');
  item.setAttribute('aria-hidden', 'true');
  const view = doc.defaultView;
  const timer = view?.setTimeout?.bind(view) ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  item.style.height = `${item.offsetHeight}px`;
  item.style.overflow = 'hidden';
  item.style.pointerEvents = 'none';
  void item.offsetHeight; // 先让起始高度生效，再收起，保证过渡可见
  item.classList.add('new-work-item--leave');
  item.style.height = '0px';
  item.style.opacity = '0';
  item.style.marginBottom = '0px';
  item.style.paddingTop = '0px';
  item.style.paddingBottom = '0px';
  let removed = false;
  const remove = (): void => {
    if (removed) return;
    removed = true;
    item.remove();
  };
  item.addEventListener('transitionend', remove, { once: true });
  timer(remove, 260);
}

/** 同一查询下刷新：按 data-work-id 做增删改的差分，不整块重绘 */
function updateNewWorksListItemsInPlace(
  container: HTMLElement,
  works: NewWorkRecord[],
  selectedWorks: Set<string>,
  doc: Document,
): void {
  const existing = new Map<string, HTMLElement>();
  container.querySelectorAll<HTMLElement>('.new-work-item').forEach(item => {
    const id = item.getAttribute('data-work-id');
    if (!id) return;
    if (item.getAttribute('data-nwb-leaving') === '1') { item.remove(); return; }
    existing.set(id, item);
  });
  const wantedIds = new Set(works.map(work => work.id));
  for (const [id, item] of [...existing]) {
    if (wantedIds.has(id)) continue;
    existing.delete(id);
    removeNewWorkItemWithAnimation(item, doc);
  }
  let anchor: ChildNode | null = null;
  for (let index = works.length - 1; index >= 0; index -= 1) {
    const work = works[index];
    let node = existing.get(work.id);
    if (!node) {
      node = createNewWorkItemElement(work, selectedWorks, doc);
      node.classList.add('new-work-item--enter');
      existing.set(work.id, node);
    } else {
      syncNewWorkItemReadState(node, work, doc);
      syncNewWorkItemContent(node, work, selectedWorks, doc);
    }
    // 用元素兄弟判断顺序（节点之间有模板空白文本节点），顺序没变就不挪动，避免动画重播
    if (node.parentNode !== container || node.nextElementSibling !== anchor) {
      container.insertBefore(node, anchor);
    }
    anchor = node;
  }
}

interface RenderNewWorksPaginationInput {
  total: number;
  page: number;
  pageSize: number;
  deps: Pick<RenderNewWorksListRuntimeDeps, 'setPage' | 'render'>;
  doc: Document;
}

const paginationDeps = new WeakMap<HTMLElement, Pick<RenderNewWorksListRuntimeDeps, 'setPage' | 'render'>>();
const PAGINATION_LEAVE_MS = 260;

function applyPaginationButton(buttonEl: HTMLButtonElement, spec: NewWorksPaginationButtonSpec): void {
  if (buttonEl.className !== spec.className) buttonEl.className = spec.className;
  if (spec.dataPage === undefined) {
    buttonEl.removeAttribute('data-page');
  } else {
    const dataPage = String(spec.dataPage);
    if (buttonEl.getAttribute('data-page') !== dataPage) buttonEl.setAttribute('data-page', dataPage);
  }
  if (spec.title === undefined) {
    buttonEl.removeAttribute('title');
  } else if (buttonEl.getAttribute('title') !== spec.title) {
    buttonEl.setAttribute('title', spec.title);
  }
  if (buttonEl.disabled !== spec.disabled) buttonEl.disabled = spec.disabled;
  if (buttonEl.innerHTML !== spec.html) buttonEl.innerHTML = spec.html;
}

function createPaginationButton(spec: NewWorksPaginationButtonSpec, doc: Document): HTMLButtonElement {
  const buttonEl = doc.createElement('button');
  buttonEl.setAttribute('data-nwb-page-key', spec.key);
  applyPaginationButton(buttonEl, spec);
  buttonEl.classList.add('page-button--enter');
  return buttonEl;
}

/** 分页按钮离场：先固定宽度，再把宽度 / 内边距 / 边框 / 透明度收到 0，过渡完移除节点 */
function removePaginationButtonWithAnimation(buttonEl: HTMLButtonElement, doc: Document): void {
  if (buttonEl.getAttribute('data-nwb-page-leaving') === '1') return;
  buttonEl.setAttribute('data-nwb-page-leaving', '1');
  buttonEl.setAttribute('aria-hidden', 'true');
  buttonEl.disabled = true;
  const view = doc.defaultView;
  const timer = view?.setTimeout?.bind(view) ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  buttonEl.style.overflow = 'hidden';
  buttonEl.style.pointerEvents = 'none';
  buttonEl.style.width = `${buttonEl.offsetWidth}px`;
  buttonEl.style.minWidth = '0px';
  void buttonEl.offsetWidth;
  buttonEl.classList.add('page-button--leave');
  buttonEl.style.width = '0px';
  buttonEl.style.paddingLeft = '0px';
  buttonEl.style.paddingRight = '0px';
  buttonEl.style.borderLeftWidth = '0px';
  buttonEl.style.borderRightWidth = '0px';
  buttonEl.style.opacity = '0';
  let removed = false;
  const remove = (): void => {
    if (removed) return;
    removed = true;
    buttonEl.remove();
  };
  buttonEl.addEventListener('transitionend', remove, { once: true });
  timer(remove, PAGINATION_LEAVE_MS);
}

/** 按稳定 key 对齐分页按钮：保留的同键原地更新，新增淡入，移除收起，顺序没变不挪动节点 */
function updateNewWorksPaginationInPlace(
  container: HTMLElement,
  specs: NewWorksPaginationButtonSpec[],
  doc: Document,
): void {
  const desiredKeys = new Set(specs.map(spec => spec.key));
  const kept = new Map<string, HTMLButtonElement>();
  Array.from(container.children).forEach(child => {
    const el = child as HTMLElement;
    if (el.tagName !== 'BUTTON') {
      el.remove();
      return;
    }
    const buttonEl = el as HTMLButtonElement;
    if (buttonEl.getAttribute('data-nwb-page-leaving') === '1') {
      buttonEl.remove();
      return;
    }
    const key = buttonEl.getAttribute('data-nwb-page-key');
    if (!key || !desiredKeys.has(key) || kept.has(key)) {
      removePaginationButtonWithAnimation(buttonEl, doc);
      return;
    }
    kept.set(key, buttonEl);
  });

  const nodes = new Map<string, HTMLButtonElement>();
  specs.forEach(spec => {
    const existingBtn = kept.get(spec.key);
    let node: HTMLButtonElement;
    if (existingBtn) {
      applyPaginationButton(existingBtn, spec);
      node = existingBtn;
    } else {
      node = createPaginationButton(spec, doc);
    }
    nodes.set(spec.key, node);
  });

  let anchor: HTMLElement | null = null;
  for (let index = specs.length - 1; index >= 0; index -= 1) {
    const node = nodes.get(specs[index].key);
    if (!node) continue;
    let nextEl = node.nextElementSibling as HTMLElement | null;
    while (nextEl && nextEl.getAttribute('data-nwb-page-leaving') === '1') {
      nextEl = nextEl.nextElementSibling as HTMLElement | null;
    }
    if (node.parentNode !== container || nextEl !== anchor) {
      if (anchor) container.insertBefore(node, anchor);
      else container.appendChild(node);
    }
    anchor = node;
  }
}

function renderNewWorksPagination(input: RenderNewWorksPaginationInput): void {
  const { total, page, pageSize, deps, doc } = input;
  const container = doc.getElementById('newWorksPagination');
  if (!container) return;

  const specs = buildNewWorksPaginationButtons({
    total,
    currentPage: page,
    pageSize,
  });

  // 点击走容器委托，按钮复用后不需要重新绑定；每次渲染更新闭包里的 deps，避免用到旧回调
  paginationDeps.set(container, deps);
  if (container.getAttribute('data-nwb-pagination-bound') !== '1') {
    container.setAttribute('data-nwb-pagination-bound', '1');
    container.addEventListener('click', event => {
      const target = (event.target as Element | null)?.closest('.page-button') as HTMLElement | null;
      if (!target || target.hasAttribute('disabled')) return;
      const currentDeps = paginationDeps.get(container);
      if (!currentDeps) return;
      currentDeps.setPage(parseInt(target.dataset.page || '1', 10));
      currentDeps.render();
    });
  }

  if (specs.length === 0) {
    container.removeAttribute('data-nwb-pagination-clear-token');
    const liveButtons = Array.from(container.children).filter(child => (
      child.tagName === 'BUTTON' && child.getAttribute('data-nwb-page-leaving') !== '1'
    )) as HTMLButtonElement[];
    if (liveButtons.length === 0) {
      if (container.firstChild) container.replaceChildren();
      return;
    }
    // 分页条要隐藏：已有的按钮先收起，收完再清容器
    const token = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    container.setAttribute('data-nwb-pagination-clear-token', token);
    liveButtons.forEach(buttonEl => removePaginationButtonWithAnimation(buttonEl, doc));
    const view = doc.defaultView;
    const timer = view?.setTimeout?.bind(view) ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
    timer(() => {
      if (container.getAttribute('data-nwb-pagination-clear-token') !== token) return;
      container.removeAttribute('data-nwb-pagination-clear-token');
      container.replaceChildren();
    }, PAGINATION_LEAVE_MS + 20);
    return;
  }

  container.removeAttribute('data-nwb-pagination-clear-token');
  updateNewWorksPaginationInPlace(container, specs, doc);
}

// 11-02 G2/G3：搜索结果计数（仅搜索非空时显示）+ 分页旁总数（恒显，空态含 0）
function renderNewWorksCounts(filters: NewWorksFilters, total: number, doc: Document): void {
  const searchCount = doc.getElementById('newWorksSearchCount');
  if (searchCount) {
    if (filters.search.trim() !== '') {
      const numberEl = searchCount.querySelector('.count-number');
      if (numberEl) {
        if (numberEl.textContent !== String(total)) numberEl.textContent = String(total);
      } else {
        searchCount.innerHTML = `共 <span class="count-number">${total}</span> 条结果`;
      }
      searchCount.style.display = 'flex';
    } else {
      searchCount.style.display = 'none';
    }
  }
  const totalCount = doc.getElementById('newWorksTotalCount');
  if (totalCount) {
    totalCount.textContent = `共 ${total} 条`;
  }
}

export function syncNewWorksBatchOperations(selectedWorks: Set<string>, doc: Document = document): void {
  const count = selectedWorks.size;
  const label = doc.getElementById('selectedCountLabel');
  if (label) {
    label.textContent = `已选 ${count}`;
  }

  const batchOpenSelectedBtn = doc.getElementById('batchOpenSelectedBtn') as HTMLButtonElement | null;
  if (batchOpenSelectedBtn) {
    batchOpenSelectedBtn.disabled = count === 0;
  }

  const batchDeleteSelectedBtn = doc.getElementById('batchDeleteSelectedBtn') as HTMLButtonElement | null;
  if (batchDeleteSelectedBtn) {
    batchDeleteSelectedBtn.disabled = count === 0;
  }

  const clearSelectionBtn = doc.getElementById('clearSelectionBtn') as HTMLButtonElement | null;
  if (clearSelectionBtn) {
    clearSelectionBtn.disabled = false;
  }
}

export function selectAllCurrentNewWorksPage(selectedWorks: Set<string>, doc: Document = document): void {
  const items = Array.from(doc.querySelectorAll('.new-work-item')) as HTMLElement[];
  items.forEach(item => {
    const id = item.getAttribute('data-work-id');
    if (!id) return;

    selectedWorks.add(id);
    item.classList.add('selected');
    const checkbox = item.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
    if (checkbox) {
      checkbox.checked = true;
    }
  });
}

export function clearNewWorksSelection(selectedWorks: Set<string>, doc: Document = document): void {
  selectedWorks.clear();
  const checkboxes = Array.from(doc.querySelectorAll('.new-work-item input[type="checkbox"]')) as HTMLInputElement[];
  checkboxes.forEach(checkbox => {
    checkbox.checked = false;
  });
  doc.querySelectorAll('.new-work-item.selected').forEach(item => {
    item.classList.remove('selected');
  });
}

export function attachNewWorkItemListeners(
  selectedWorks: Set<string>,
  handlers: NewWorksListRuntimeHandlers,
  doc: Document = document,
): void {
  const workItems = doc.querySelectorAll('.new-work-item');

  workItems.forEach(item => {
    const workId = item.getAttribute('data-work-id');
    if (!workId) return;
    // 差分更新会保留旧节点：同一节点只绑一次监听，避免重复触发
    if (item.getAttribute('data-nwb-items-bound') === '1') return;
    item.setAttribute('data-nwb-items-bound', '1');

    const checkbox = item.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
    checkbox?.addEventListener('change', event => {
      event.stopPropagation();
      if (checkbox.checked) {
        selectedWorks.add(workId);
        item.classList.add('selected');
      } else {
        selectedWorks.delete(workId);
        item.classList.remove('selected');
      }
      handlers.onSelectionChanged?.();
      handlers.updateBatchOperations();
    });

    // L-3（cycle-5 S1-A）：hover 放大预览懒实例化——首次悬停才创建大预览 img（复用已下载的同 URL 封面），
    // 之后常驻；替代旧版初始 HTML 双 <img> 同 URL（每项预建 560~820px 宽图层）。
    // 图片显示闸关：不创建预览（零新请求；已创建的小封面由全局 CSS 隐藏）。
    const coverWrap = item.querySelector('.new-work-cover-wrap') as HTMLElement | null;
    if (coverWrap) {
      coverWrap.addEventListener('mouseenter', () => {
        if (!isDashboardImagesEnabled()) return;
        if (coverWrap.querySelector('.new-work-cover-preview')) return;
        const cover = coverWrap.querySelector('img.new-work-cover') as HTMLImageElement | null;
        const src = cover?.getAttribute('src') || cover?.getAttribute(DASH_REMOTE_SRC_ATTR);
        if (!src) return;
        const preview = doc.createElement('img');
        preview.className = 'new-work-cover-preview';
        preview.setAttribute(DASH_REMOTE_SRC_ATTR, src);
        preview.src = src;
        preview.alt = cover?.alt || '';
        preview.addEventListener('load', () => coverWrap.classList.add('new-work-cover-preview-ready'), { once: true });
        coverWrap.appendChild(preview);
      });
    }

    item.addEventListener('click', async event => {
      const target = event.target as HTMLElement;
      const actionBtn = target.closest ? target.closest('.new-work-action-btn') : null;
      if (actionBtn) {
        const action = (actionBtn as HTMLElement).getAttribute('data-action');
        if (action === 'mark-read') {
          await handlers.markWorksAsRead([workId]);
        } else if (action === 'visit') {
          await handlers.visitWork(workId);
        } else if (action === 'delete') {
          await handlers.deleteWorks([workId]);
        }
        return;
      }

      const checkboxTarget = target.closest ? target.closest('.new-work-checkbox') : null;
      if (checkboxTarget) return;

      if (selectedWorks.has(workId)) {
        selectedWorks.delete(workId);
        if (checkbox) {
          checkbox.checked = false;
        }
        item.classList.remove('selected');
      } else {
        selectedWorks.add(workId);
        if (checkbox) {
          checkbox.checked = true;
        }
        item.classList.add('selected');
      }
      handlers.onSelectionChanged?.();
      handlers.updateBatchOperations();
    });
  });

  handlers.updateBatchOperations();
}
