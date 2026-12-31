/**
 * @file pageJumpControl.ts
 * @description JavBus 列表页跳页控件（设计稿 F5）：贴列表底部工具行的白底描边按钮「‹ 上一页」「下一页 ›」+ 跳页输入框，
 *              与 JavBus 原生分页按钮同构。跳页输入仅数字；越界自动钳到末页并短暂提示；
 *              最大页保护取自原生分页链接中的最大页码（窗口化 nav 低估时以当前页兜底）。
 * @module features/listEnhancement
 */
import { showToast } from '../../platform/browser/toast';

/** 提示类型（与 platform/browser/toast 的 showToast 口径一致）。 */
export type PageJumpNotifyType = 'info' | 'success' | 'error' | 'warning';

export interface PageJumpMountOptions {
  /** 原生分页容器（.pagination）；缺省在文档中查找。 */
  pagination?: HTMLElement | null;
  /** 列表根：无原生分页时的兜底锚点（控件插到其后）。 */
  listRoot?: HTMLElement | null;
  /** 当前 URL；缺省 window.location.href。注入便于测试。 */
  getUrl?: () => string;
  /** 跳转执行；缺省赋值 window.location.href。注入便于测试。 */
  navigate?: (url: string) => void;
  /** 提示；缺省 showToast。 */
  notify?: (message: string, type?: PageJumpNotifyType) => void;
}

export interface PageJumpMount {
  mount(): void;
  destroy(): void;
  jump(page: number): void;
  getControl(): HTMLElement | null;
}

const STYLE_ID = 'jdb-page-jump-style';

/**
 * 从分页链接提取页码：支持 /page/2、?page=2 与 /category/2 三种形态；
 * 无编号（'#'、javascript:、/search/FC2 这类末段含字母的路径）返回 null。
 */
export function extractPageNumberFromHref(href: string): number | null {
  const trimmed = href.trim();
  if (!trimmed || trimmed === '#' || trimmed.startsWith('javascript:')) return null;
  const match = trimmed.match(/page[=/](\d+)/) || trimmed.match(/\/(\d+)(?:[?#]|$)/);
  if (!match?.[1]) return null;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/** 读取当前页码：page 查询参数优先，其次 /page/N 路径段，再次末段纯数字路径；都无则为 1。 */
export function readCurrentPageNumber(url: string): number {
  try {
    const parsed = new URL(url);
    const param = parsed.searchParams.get('page');
    if (param && /^\d+$/.test(param)) {
      const value = Number.parseInt(param, 10);
      if (value > 0) return value;
    }
    const pathMatch = parsed.pathname.match(/\/page\/(\d+)/);
    if (pathMatch?.[1]) {
      const value = Number.parseInt(pathMatch[1], 10);
      if (value > 0) return value;
    }
    const segments = parsed.pathname.split('/').filter(Boolean);
    const last = segments[segments.length - 1] || '';
    if (/^\d+$/.test(last)) {
      const value = Number.parseInt(last, 10);
      if (value > 0) return value;
    }
  } catch {
    // URL 不可解析时按第一页处理
  }
  return 1;
}

/**
 * 构建跳页目标 URL：优先替换带编号分页链接的尾部页码（保留其基础路径，窗口化 nav 也能正确跳转），
 * 其次替换当前 URL 中的页码，最后以追加 /page/N 兜底。全部失败返回 null。
 */
export function buildPageJumpUrl(currentUrl: string, anchorHrefs: readonly string[], target: number): string | null {
  const numbered = anchorHrefs
    .map(href => ({ href, page: extractPageNumberFromHref(href) }))
    .filter((entry): entry is { href: string; page: number } => entry.page !== null);
  if (numbered.length > 0) {
    // 选页码最接近目标的链接做替换基底，避免跨目录误替换
    const chosen = numbered.reduce((best, entry) =>
      Math.abs(entry.page - target) < Math.abs(best.page - target) ? entry : best);
    const cleaned = chosen.href.replace(/\/+$/, '');
    const replaced = cleaned.replace(/(\d+)(?=[^/?#]*$)/, String(target));
    try {
      return new URL(replaced, currentUrl).toString();
    } catch {
      // 链接不可解析时落入下一策略
    }
  }
  try {
    const parsed = new URL(currentUrl);
    if (parsed.searchParams.has('page')) {
      parsed.searchParams.set('page', String(target));
      return parsed.toString();
    }
    const pathMatch = parsed.pathname.match(/^(.*\/)page\/\d+/);
    if (pathMatch?.[1]) {
      parsed.pathname = `${pathMatch[1]}page/${target}`;
      return parsed.toString();
    }
    const basePath = parsed.pathname.replace(/\/+$/, '');
    parsed.pathname = `${basePath}/page/${target}`;
    return parsed.toString();
  } catch {
    return null;
  }
}

function ensurePageJumpStyle(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .jdb-page-jump-row {
      display: flex; justify-content: center; align-items: center; gap: 8px; padding: 12px 0 4px;
    }
    .jdb-page-jump-btn {
      padding: 4px 14px; border: 1px solid #dee2e6; border-radius: 4px;
      background: #fff; color: #333; font-size: 13px; line-height: 20px; cursor: pointer;
    }
    .jdb-page-jump-btn:hover { border-color: #adb5bd; color: #000; }
    .jdb-page-jump-input {
      width: 84px; padding: 4px 8px; border: 1px solid #dee2e6; border-radius: 4px;
      font-size: 13px; text-align: center;
    }
    .jdb-page-jump-input:focus { outline: none; border-color: #adb5bd; }
  `;
  document.head.appendChild(style);
}

/**
 * 创建跳页控件挂载器。当前页从 URL 读取（每次点击/回车时重读，翻页后重新挂载即刷新）；
 * 最大页保护 = max(当前页, 原生分页链接最大页码)，输入越界钳到末页并短暂提示。
 */
export function createPageJumpControlMount(options: PageJumpMountOptions = {}): PageJumpMount {
  const getUrl = options.getUrl ?? (() => window.location.href);
  const navigate = options.navigate ?? ((url: string) => { window.location.href = url; });
  const notify = options.notify ?? ((message: string, type: PageJumpNotifyType = 'info') => showToast(message, type));

  let control: HTMLElement | null = null;
  let destroyed = false;

  function resolvePagination(): HTMLElement | null {
    if (options.pagination) return options.pagination;
    return document.querySelector<HTMLElement>('.pagination');
  }

  function collectAnchorHrefs(): string[] {
    const pagination = resolvePagination();
    if (!pagination) return [];
    return Array.from(pagination.querySelectorAll<HTMLAnchorElement>('a[href]'))
      .map(anchor => anchor.getAttribute('href') || '');
  }

  function jump(page: number): void {
    if (destroyed) return;
    const current = readCurrentPageNumber(getUrl());
    const anchorHrefs = collectAnchorHrefs();
    let maxPage = current;
    for (const href of anchorHrefs) {
      const parsed = extractPageNumberFromHref(href);
      if (parsed !== null && parsed > maxPage) maxPage = parsed;
    }

    let target = Number.isFinite(page) ? Math.trunc(page) : 1;
    if (target < 1) {
      notify('已是第一页', 'info');
      return;
    }
    if (target > maxPage) {
      // 最大页保护：钳到末页并短暂提示
      target = maxPage;
      notify(`页码超出范围，已跳到最后一页（${maxPage}）`, 'info');
      if (target === current) return;
    }
    if (target === current) return;
    const url = buildPageJumpUrl(getUrl(), anchorHrefs, target);
    if (url) navigate(url);
  }

  function buildControl(): HTMLElement {
    const row = document.createElement('div');
    row.className = 'jdb-page-jump-row';
    row.setAttribute('role', 'navigation');
    row.setAttribute('aria-label', '列表跳页');

    const prevButton = document.createElement('button');
    prevButton.type = 'button';
    prevButton.className = 'jdb-page-jump-btn jdb-page-jump-prev';
    prevButton.textContent = '‹ 上一页';
    prevButton.addEventListener('click', () => { jump(readCurrentPageNumber(getUrl()) - 1); });

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'jdb-page-jump-input';
    input.inputMode = 'numeric';
    input.placeholder = '输入页码';
    input.setAttribute('aria-label', '跳页');
    // 跳页输入仅数字：输入即过滤非数字字符
    input.addEventListener('input', () => {
      const digits = input.value.replace(/\D+/g, '');
      if (digits !== input.value) input.value = digits;
    });
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      const value = Number.parseInt(input.value || '1', 10);
      jump(Number.isFinite(value) ? value : 1);
    });

    const nextButton = document.createElement('button');
    nextButton.type = 'button';
    nextButton.className = 'jdb-page-jump-btn jdb-page-jump-next';
    nextButton.textContent = '下一页 ›';
    nextButton.addEventListener('click', () => { jump(readCurrentPageNumber(getUrl()) + 1); });

    row.append(prevButton, input, nextButton);
    return row;
  }

  function mount(): void {
    if (destroyed || control) return;
    ensurePageJumpStyle();
    control = buildControl();
    // 贴列表底部工具行：原生分页之后，或列表根之后
    const pagination = resolvePagination();
    if (pagination) {
      pagination.insertAdjacentElement('afterend', control);
    } else if (options.listRoot?.parentElement) {
      options.listRoot.parentElement.insertBefore(control, options.listRoot.nextSibling);
    } else {
      control.remove();
      control = null;
    }
  }

  function destroy(): void {
    destroyed = true;
    control?.remove();
    control = null;
  }

  return {
    mount,
    destroy,
    jump,
    getControl: () => control,
  };
}