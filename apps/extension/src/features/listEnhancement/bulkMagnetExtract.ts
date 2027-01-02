/**
 * @file bulkMagnetExtract.ts
 * @description JavBus 列表页批量磁力提取（设计稿 F6）：选择模式动作条注入「提取磁力 n」（红底白字）/复制磁链/取消。
 *              提取走现有磁力多源聚合入口 magnetSearchManager.searchExternalSources（多源并发 + 失败退避；
 *              手动重试以 manual 穿透退避与缓存）。结果底部抽屉按番号分组，逐条复制/直链；
 *              某番号全源失败时该组显示空态与重试，不阻塞其它组。
 * @module features/listEnhancement
 */
import type { MagnetResult } from '../magnets';
import { magnetSearchManager } from '../magnets';
import type { BulkExtraAction } from './bulkStatusMode';
import { copyTextToClipboard } from './bulkStatusMode';
import { handlePushToDrive115 } from '../drive115/content';
import { isDrive115Enabled } from '../drive115/router';
import { showToast } from '../../platform/browser/toast';
import { log } from '../contentState';

/** 提示类型（与 platform/browser/toast 的 showToast 口径一致）。 */
export type BulkMagnetNotifyType = 'info' | 'success' | 'error' | 'warning';

export interface BulkMagnetExtractMountOptions {
  /** 选中番号来源；缺省空列表。主会话接选择模式（statusMode.getSelected）。 */
  getSelection?: () => string[];
  /**
   * 磁力聚合 fetcher：缺省走 magnetSearchManager.searchExternalSources（多源聚合 + 失败退避）。
   * force=true 时以 manual 穿透退避与缓存（重试语义）。注入便于 jsdom mock。
   */
  fetchMagnets?: (videoId: string, force: boolean) => Promise<MagnetResult[]>;
  /** 复制文本；缺省 navigator.clipboard（execCommand 兜底）。 */
  copyText?: (text: string) => Promise<boolean>;
  /** 115 推送器：缺省 handlePushToDrive115（按钮反馈通道）；注入便于测试与特殊宿主。 */
  push115?: (button: HTMLButtonElement, videoId: string, magnet: string, name: string) => Promise<void>;
  /** 115 可用性门控：缺省 isDrive115Enabled；注入便于测试。 */
  is115Enabled?: () => Promise<boolean>;
  /** 提示；缺省 showToast。 */
  notify?: (message: string, type?: BulkMagnetNotifyType) => void;
}

/** 单个番号分组的运行时状态。 */
export interface BulkMagnetGroupState {
  code: string;
  results: MagnetResult[];
  /** 全源失败或全源无结果：组内显示空态与重试。 */
  failed: boolean;
  loading: boolean;
  error?: string;
}

export interface BulkMagnetExtractMount {
  /** 提取给定番号（缺省 getSelection）的磁力并渲染底部抽屉。 */
  extract(codes?: string[]): Promise<void>;
  /** 复制全部已提取磁链（换行分隔）。 */
  copyAll(): Promise<void>;
  /** 选择模式动作条附加动作：「提取磁力 n」（红底白字）与「复制磁链」。 */
  buildExtraActions(): BulkExtraAction[];
  /** 关闭抽屉（并解除动作条抬升标记）。 */
  close(): void;
  dispose(): void;
}

const STYLE_ID = 'jdb-bulk-magnet-style';

function ensureBulkMagnetStyle(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .jdb-bulk-magnet-drawer {
      position: fixed; left: 0; right: 0; bottom: 0; z-index: 99999;
      height: 42vh; max-height: 42vh;
      display: flex; flex-direction: column;
      background: #fff; border-top: 1px solid #d5d5d5;
      box-shadow: 0 -6px 18px rgba(15, 23, 42, 0.12);
    }
    /* 抽屉打开时把选择模式动作条抬到抽屉上方，两态互不遮挡 */
    body[data-jdb-bulk-magnet-open="1"] .jdb-bulk-action-bar { bottom: calc(42vh + 16px); }
    .jdb-bulk-magnet-head {
      display: flex; align-items: center; justify-content: space-between;
      padding: 8px 14px; border-bottom: 1px solid #eee;
    }
    .jdb-bulk-magnet-title { font-size: 13px; font-weight: 600; color: #333; }
    .jdb-bulk-magnet-close {
      border: 0; background: transparent; font-size: 16px; color: #666; cursor: pointer; padding: 2px 6px;
    }
    .jdb-bulk-magnet-body {
      flex: 1; overflow-y: auto; padding: 8px 14px 16px;
      display: flex; flex-direction: column; gap: 10px;
    }
    .jdb-bulk-magnet-group-head { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; }
    .jdb-bulk-magnet-code { font-size: 13px; font-weight: 700; color: #d63031; }
    .jdb-bulk-magnet-count { font-size: 12px; color: #888; }
    .jdb-bulk-magnet-items { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
    .jdb-bulk-magnet-item {
      display: flex; align-items: center; gap: 8px; padding: 5px 8px;
      border: 1px solid #eee; border-radius: 6px;
    }
    .jdb-bulk-magnet-name {
      flex: 1; min-width: 0; font-size: 13px; color: #333;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    .jdb-bulk-magnet-meta { font-size: 12px; color: #888; flex-shrink: 0; }
    .jdb-bulk-magnet-copy, .jdb-bulk-magnet-retry {
      padding: 3px 10px; border: 1px solid #d5d5d5; border-radius: 999px;
      background: #fff; color: #333; font-size: 12px; cursor: pointer; flex-shrink: 0;
    }
    .jdb-bulk-magnet-copy:hover, .jdb-bulk-magnet-retry:hover { border-color: #d63031; color: #d63031; }
    .jdb-bulk-magnet-link { font-size: 12px; color: #d63031; text-decoration: none; flex-shrink: 0; }
    .jdb-bulk-magnet-empty { display: flex; align-items: center; gap: 8px; padding: 6px 2px; font-size: 12px; color: #888; }
    .jdb-bulk-magnet-loading { padding: 6px 2px; font-size: 12px; color: #888; }
  `;
  document.head.appendChild(style);
}

/**
 * 创建批量磁力提取挂载器。分组相互独立：每番号一个 loadGroup 任务，
 * 失败只写该组状态（空态 + 重试），不阻塞其它组。
 */
export function createBulkMagnetExtractMount(options: BulkMagnetExtractMountOptions = {}): BulkMagnetExtractMount {
  const notify = options.notify ?? ((message: string, type: BulkMagnetNotifyType = 'info') => showToast(message, type));
  const copyText = options.copyText ?? copyTextToClipboard;
  const push115 = options.push115 ?? ((button: HTMLButtonElement, videoId: string, magnet: string, name: string) => handlePushToDrive115(button, videoId, magnet, name, {}));
  const is115Enabled = options.is115Enabled ?? isDrive115Enabled;

  let drawer: HTMLElement | null = null;
  let bodyElement: HTMLElement | null = null;
  let titleElement: HTMLElement | null = null;
  let disposed = false;
  const groups = new Map<string, BulkMagnetGroupState>();
  const groupElements = new Map<string, HTMLElement>();

  /** 缺省聚合入口：searchExternalSources 自带多源并发、失败退避与会话缓存；manual 穿透后两者。 */
  async function fetchOne(videoId: string, force: boolean): Promise<MagnetResult[]> {
    if (options.fetchMagnets) return options.fetchMagnets(videoId, force);
    const result = await magnetSearchManager.searchExternalSources(videoId, force ? { manual: true } : {});
    return result.uniqueResults;
  }

  async function extract(codes?: string[]): Promise<void> {
    if (disposed) return;
    const selected = codes ?? options.getSelection?.() ?? [];
    if (selected.length === 0) {
      notify('请先勾选影片', 'info');
      return;
    }
    ensureDrawer();
    groups.clear();
    groupElements.clear();
    if (bodyElement) bodyElement.textContent = '';
    for (const code of selected) {
      groups.set(code, { code, results: [], failed: false, loading: true });
    }
    renderDrawerTitle();
    // 各组独立推进：单番号失败不阻塞其它组
    await Promise.all(selected.map(code => loadGroup(code, false)));
    renderDrawerTitle();
  }

  async function loadGroup(code: string, force: boolean): Promise<void> {
    const group = groups.get(code);
    if (!group) return;
    group.loading = true;
    renderGroup(code);
    try {
      const results = await fetchOne(code, force);
      group.results = results;
      group.failed = results.length === 0;
      group.error = undefined;
    } catch (error) {
      group.results = [];
      group.failed = true;
      group.error = error instanceof Error ? error.message : String(error);
      log('[bulk-magnet] 番号提取失败:', code, error);
    } finally {
      group.loading = false;
      renderGroup(code);
      renderDrawerTitle();
    }
  }

  function renderGroup(code: string): void {
    const group = groups.get(code);
    if (!group || !bodyElement) return;
    let section = groupElements.get(code);
    if (!section) {
      section = document.createElement('section');
      section.className = 'jdb-bulk-magnet-group';
      section.dataset.code = code;
      groupElements.set(code, section);
      bodyElement.appendChild(section);
    }
    section.textContent = '';

    const header = document.createElement('header');
    header.className = 'jdb-bulk-magnet-group-head';
    const codeLabel = document.createElement('span');
    codeLabel.className = 'jdb-bulk-magnet-code';
    codeLabel.textContent = code;
    const countLabel = document.createElement('span');
    countLabel.className = 'jdb-bulk-magnet-count';
    countLabel.textContent = group.loading ? '提取中…' : `${group.results.length} 条`;
    header.append(codeLabel, countLabel);
    section.appendChild(header);

    if (group.loading) {
      const loading = document.createElement('div');
      loading.className = 'jdb-bulk-magnet-loading';
      loading.textContent = '提取中…';
      section.appendChild(loading);
      return;
    }

    if (group.failed) {
      // 全源失败/无结果：空态 + 重试（manual 穿透退避与缓存）
      const empty = document.createElement('div');
      empty.className = 'jdb-bulk-magnet-empty';
      const text = document.createElement('span');
      text.textContent = group.error ? `未找到磁力：${group.error}` : '该番号未找到磁力';
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'jdb-bulk-magnet-retry';
      retry.textContent = '重试';
      retry.addEventListener('click', () => { void loadGroup(code, true); });
      empty.append(text, retry);
      section.appendChild(empty);
      return;
    }

    const list = document.createElement('ul');
    list.className = 'jdb-bulk-magnet-items';
    for (const result of group.results) {
      list.appendChild(buildItem(result));
    }
    section.appendChild(list);
  }

  function buildItem(result: MagnetResult): HTMLElement {
    const item = document.createElement('li');
    item.className = 'jdb-bulk-magnet-item';

    const name = document.createElement('span');
    name.className = 'jdb-bulk-magnet-name';
    name.textContent = result.name || result.magnet || '（未命名）';
    if (result.name) name.title = result.name;

    const meta = document.createElement('span');
    meta.className = 'jdb-bulk-magnet-meta';
    const metaParts: string[] = [];
    if (result.size) metaParts.push(result.size);
    if (result.source) metaParts.push(result.source);
    meta.textContent = metaParts.join(' · ');

    const copyButton = document.createElement('button');
    copyButton.type = 'button';
    copyButton.className = 'jdb-bulk-magnet-copy';
    copyButton.textContent = '复制';
    copyButton.addEventListener('click', () => {
      void (async () => {
        const copied = await copyText(result.magnet);
        notify(copied ? '已复制磁力链接' : '复制失败', copied ? 'success' : 'error');
      })();
    });

    const link = document.createElement('a');
    link.className = 'jdb-bulk-magnet-link';
    link.textContent = '直链';
    link.href = result.magnet;
    link.target = '_blank';
    link.rel = 'noopener';

    item.append(name, meta, copyButton, link);
    return item;
  }

  function ensureDrawer(): void {
    if (drawer || disposed) return;
    ensureBulkMagnetStyle();
    drawer = document.createElement('div');
    drawer.className = 'jdb-bulk-magnet-drawer';
    drawer.setAttribute('role', 'region');
    drawer.setAttribute('aria-label', '批量磁力结果');

    const head = document.createElement('div');
    head.className = 'jdb-bulk-magnet-head';
    titleElement = document.createElement('span');
    titleElement.className = 'jdb-bulk-magnet-title';
    const closeButton = document.createElement('button');
    closeButton.type = 'button';
    closeButton.className = 'jdb-bulk-magnet-close';
    closeButton.textContent = '×';
    closeButton.setAttribute('aria-label', '关闭磁力结果');
    closeButton.addEventListener('click', () => { close(); });
    head.append(titleElement, closeButton);

    bodyElement = document.createElement('div');
    bodyElement.className = 'jdb-bulk-magnet-body';

    drawer.append(head, bodyElement);
    document.body.appendChild(drawer);
    // 动作条抬升标记：bulkStatusMode 的动作条据此让出抽屉空间
    document.body.dataset.jdbBulkMagnetOpen = '1';
  }

  function renderDrawerTitle(): void {
    if (!titleElement) return;
    let total = 0;
    for (const group of groups.values()) total += group.results.length;
    titleElement.textContent = `磁力结果（${groups.size} 个番号 · ${total} 条）`;
  }

  async function copyAll(): Promise<void> {
    const magnets: string[] = [];
    for (const group of groups.values()) {
      for (const result of group.results) {
        if (result.magnet) magnets.push(result.magnet);
      }
    }
    if (magnets.length === 0) {
      notify('暂无已提取磁力', 'info');
      return;
    }
    const copied = await copyText(magnets.join('\n'));
    notify(copied ? `已复制 ${magnets.length} 条磁链` : '复制失败', copied ? 'success' : 'error');
  }

  let pushing115 = false;

  /** 批量推送 115：每番号取首条成功磁链（多源聚合的最优序）依次推送，完成汇总 toast；门控关闭时仅提示不推送。 */
  async function pushAll115(): Promise<void> {
    if (pushing115) return;
    const entries: Array<{ code: string; magnet: string; name: string }> = [];
    for (const [code, group] of groups.entries()) {
      const best = group.results.find((result) => result.magnet);
      if (best?.magnet) entries.push({ code, magnet: best.magnet, name: best.name || code });
    }
    if (entries.length === 0) {
      notify('暂无已提取磁力', 'info');
      return;
    }
    if (!(await is115Enabled())) {
      notify('115 网盘推送未启用，请检查 115 设置', 'warning');
      return;
    }
    pushing115 = true;
    notify(`准备推送 ${entries.length} 个番号到 115…`, 'info');
    // 推送反馈走 handlePushToDrive115 的按钮通道；批量场景用隐藏按钮承接单项态变化，结果以汇总 toast 传达。
    const feedbackButton = document.createElement('button');
    let ok = 0;
    for (const entry of entries) {
      try {
        await push115(feedbackButton, entry.code, entry.magnet, entry.name);
        ok += 1;
      } catch (error) {
        log('[BulkMagnet] 115 push failed:', entry.code, error);
      }
    }
    pushing115 = false;
    notify(
      ok === entries.length ? `115 推送完成：${ok} 条成功` : `115 推送完成：成功 ${ok} / ${entries.length}`,
      ok === entries.length ? 'success' : 'warning',
    );
  }

  function buildExtraActions(): BulkExtraAction[] {
    return [
      {
        id: 'jdb-bulk-extract-magnets',
        label: (codes: string[]) => `提取磁力 ${codes.length}`,
        className: 'is-primary',
        order: 50,
        onClick: ({ codes }) => { void extract(codes); },
      },
      {
        id: 'jdb-bulk-copy-magnets',
        label: '复制磁链',
        order: 60,
        onClick: () => { void copyAll(); },
      },
      {
        id: 'jdb-bulk-push-115',
        label: '推送115',
        order: 70,
        onClick: () => { void pushAll115(); },
      },
    ];
  }

  function close(): void {
    drawer?.remove();
    drawer = null;
    bodyElement = null;
    titleElement = null;
    groups.clear();
    groupElements.clear();
    delete document.body.dataset.jdbBulkMagnetOpen;
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    close();
  }

  return {
    extract,
    copyAll,
    buildExtraActions,
    close,
    dispose,
  };
}
