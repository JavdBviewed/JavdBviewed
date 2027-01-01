/**
 * @file contentFilterManager.ts
 * @description contentFilterManager
 * @module features/contentFilter
 */
// src/features/contentFilter/contentFilterManager.ts
// 内容过滤系统

import { STATE, log } from '../contentState';
import { showToast } from '../../platform/browser/toast';
import { collectListHidingStats } from '../list-hiding';
import type { KeywordFilterRule, ContentFilterConfig } from '../../types';
import { countContentPerformanceEvent, recordContentPerformanceDuration, runChunkedWork, saveSubtaskDetail, yieldToMainThread } from '../../platform/tasks';

// 重新导出类型以保持向后兼容性
export type { KeywordFilterRule, ContentFilterConfig };

export class ContentFilterManager {
  private config: ContentFilterConfig;
  private filteredElements: Map<HTMLElement, KeywordFilterRule> = new Map();
  private observer: MutationObserver | null = null;
  private containerObserver: MutationObserver | null = null;
  private observationRoot: HTMLElement | null = null;
  private isInitialized = false;
  private dateMissingCount = 0;
  private filterStats = {
    hidden: 0,
    highlighted: 0,
    blurred: 0,
    marked: 0,
  };
  // 11-16 调度收敛：所有扫描请求（首扫/增量/规则变更/rescan）统一并入队列，
  // 由单一 drain 循环排空；运行中或短时间连发的请求只会「合并」，不再被丢弃。
  private isApplyingFilters = false; // drain 循环是否在跑（运行中新请求入队，跑完继续消费）
  private filterDebounceTimer: ReturnType<typeof setTimeout> | null = null; // 排空计时器
  private drainDelayMs: number | null = null; // 当前计时器登记的延迟（「最早时间优先」合并）
  private pendingItems: Set<HTMLElement> = new Set(); // 待处理卡片（增量请求并入）
  private pendingFullScan = false; // 待执行的全量重扫请求
  private pendingFullReset = false; // 全量执行前需清掉全文档 data-filter-processed（规则变更/rescan）
  private scanGeneration = 0; // destroy 后作废在途排空循环
  private initGeneration = 0;
  private readonly pendingInitYields = new Set<{ settle: () => void; timer: number }>(); // 页面释放时作废在途初始化链（不动已完成的装配，也不干扰扫描排队）
  private idleWaiters: Array<() => void> = []; // whenIdle 订阅者
  private afterApplyHook: (() => void) | null = null; // 每轮扫描落地后的回调（新站适配层：关键词隐藏/恢复后请求原生重排）

  constructor(config: Partial<ContentFilterConfig> = {}) {
    this.config = {
      enabled: true,
      showFilteredCount: true,
      keywordRules: [],
      ...config,
    };
  }

  /**
   * 初始化关键字过滤系统
   */
  private injectHighlightStyles(): void {
    if (document.getElementById('content-filter-highlight-styles')) return;
    const style = document.createElement('style');
    style.id = 'content-filter-highlight-styles';
    style.textContent = `
      @keyframes cf-amber-pulse {
        0%   { box-shadow: 0 0  6px 1px rgba(255,193,7,0.45), inset 0 0 0 2px rgba(255,193,7,0.25); }
        50%  { box-shadow: 0 0 18px 4px rgba(255,193,7,0.75), inset 0 0 0 2px rgba(255,193,7,0.55); }
        100% { box-shadow: 0 0  6px 1px rgba(255,193,7,0.45), inset 0 0 0 2px rgba(255,193,7,0.25); }
      }
      .content-filter-highlighted {
        outline: 2px solid rgba(255,193,7,0.85) !important;
        outline-offset: -2px !important;
        border-radius: 8px !important;
        animation: cf-amber-pulse 2.4s ease-in-out infinite !important;
        background-color: transparent !important;
        border: none !important;
        transform: none !important;
        transition: none !important;
      }
    `;
    document.head.appendChild(style);
  }

  async initialize(): Promise<void> {
    if (!this.config.enabled || this.isInitialized) {
      return;
    }
    // 装配分五批跑（每批之间让出主线程），站点运行时可能在途中就释放；记下两道代次，
    // 让 cancelInitialization（页面释放）或 destroy（引擎销毁）都能把在途链停在下一步之前。
    const generation = this.initGeneration;
    const scanGeneration = this.scanGeneration;

    try {
      log('Initializing keyword filter system...');

      await runChunkedWork([
        async () => {
          this.injectHighlightStyles();
          if (this.observer) {
            this.observer.disconnect();
            this.observer = null;
          }
          if (this.containerObserver) {
            this.containerObserver.disconnect();
            this.containerObserver = null;
          }
          this.observationRoot = null;
        },
        async () => {
          this.loadDefaultKeywordRules();
        },
        async () => {
          await this.applyFilters();
        },
        async () => {
          this.observePageChanges();
        },
        async () => {
          if (this.config.showFilteredCount) {
            this.showFilterStats();
          }
        }
      ], {
        batchSize: 1,
        parentLabel: 'contentFilter:initialize',
        shouldStop: () => this.initGeneration !== generation || this.scanGeneration !== scanGeneration,
        yieldAfterBatch: () => this.yieldInitialization(generation, scanGeneration),
        onBatchComplete: async ({ batchIndex }) => {
          const subtaskLabels = ['reset-observer', 'load-rules', 'apply-filters', 'observe-page', 'show-stats'];
          saveSubtaskDetail({
            label: `contentFilter:initialize:${subtaskLabels[batchIndex] || 'step'}`,
            parentLabel: 'contentFilter:initialize',
            subtaskLabel: subtaskLabels[batchIndex] || 'step',
            batchIndex,
            itemCount: 1,
            phase: 'idle',
            status: 'done',
            durationMs: 0,
          });
        },
        onItem: async (step) => {
          if (this.initGeneration !== generation || this.scanGeneration !== scanGeneration) return;
          await step();
        }
      });

      if (this.initGeneration !== generation || this.scanGeneration !== scanGeneration) {
        // 页面已释放：不置 isInitialized，下次装配可以重新走完整流程。
        log('Keyword filter initialization cancelled before completion');
        return;
      }

      this.isInitialized = true;
      log('Keyword filter system initialized');
      // 装配期间列表容器可能已被替换（或分片扫描途中追加了新卡片）。
      // 这些卡片不一定会进入观察器的 addedNodes 队列，补一次全量检查兜住首扫空窗。
      if (this.findVideoItems().some(item => !item.hasAttribute('data-filter-processed'))) {
        await this.applyFilters();
      }
    } catch (error) {
      log('Error initializing keyword filter:', error);
    }
  }

  /**
   * 加载默认关键字过滤规则
   */
  private loadDefaultKeywordRules(): void {
    // 从全局 STATE.settings 中加载已保存的规则（由设置面板管理与持久化）
    // STATE 未就绪（新站点运行时规则走注入面）时保留现有配置，不得清空。
    try {
      const rules = STATE.settings?.contentFilter?.keywordRules;
      if (Array.isArray(rules)) {
        this.config.keywordRules = rules;
      }
      log(`Loaded ${this.config.keywordRules.length} keyword filter rules from settings`);
    } catch (e) {
      log('Failed to load keyword rules from settings:', e);
      // 兜底：保持现有配置中的规则（若有）
      log(`Loaded ${this.config.keywordRules.length} keyword filter rules (fallback)`);
    }
  }

  /**
   * 应用过滤规则（统一调度入口）。
   *
   * 11-16 修复「时好时坏」：旧实现在重入时把「全量」请求降级成 pendingRerun 补偿、
   * 且 50ms 冷却会静默丢弃已出队的增量批——两者都会把扫描请求**永久丢掉**。
   * 现在请求只并入队列（增量集合 / 全量标志 / 清标标志），由 drainScanQueue 排空，
   * 运行中收到的请求在当轮结束后必定被消费；await 返回即代表队列已排空。
   */
  private async applyFilters(items?: readonly HTMLElement[]): Promise<void> {
    if (items) {
      if (items.length === 0) return; // 空批 = 无事可做（旧实现传 [] 会退化成吞掉全量语义的空扫）
      for (const item of items) {
        this.pendingItems.add(item);
      }
      this.scheduleDrain(0);
    } else {
      this.pendingFullScan = true;
      this.scheduleDrain(0);
    }
    await this.whenIdle();
  }

  /**
   * 登记/合并排空请求：已有更早（或相同）计划时直接并入，不重复计时；
   * 更急的请求（0ms）可抢占未到期的防抖计时器。
   */
  private scheduleDrain(delayMs: number): void {
    if (this.filterDebounceTimer !== null) {
      if ((this.drainDelayMs ?? Infinity) <= delayMs) {
        return; // 已有同刻或更早的排空计划，本请求自动合并进那一轮
      }
      clearTimeout(this.filterDebounceTimer);
    }
    this.drainDelayMs = delayMs;
    this.filterDebounceTimer = setTimeout(() => {
      this.filterDebounceTimer = null;
      this.drainDelayMs = null;
      void this.drainScanQueue().catch(error => {
        log('Error draining content filter scan queue:', error);
      });
    }, delayMs);
  }

  /** 排空扫描队列：一轮消费掉当前全部请求；期间新来的请求进入下一轮，直到队列干净。 */
  private async drainScanQueue(): Promise<void> {
    if (this.isApplyingFilters) return; // 在跑的那轮收尾时会继续消费队列
    const generation = this.scanGeneration;
    try {
      while (generation === this.scanGeneration && (this.pendingFullScan || this.pendingItems.size > 0)) {
        const fullScan = this.pendingFullScan;
        const resetProcessed = this.pendingFullReset;
        const queuedItems = Array.from(this.pendingItems);
        this.pendingFullScan = false;
        this.pendingFullReset = false;
        this.pendingItems.clear();
        this.isApplyingFilters = true;
        try {
          await this.runFilterScan(fullScan, queuedItems, resetProcessed);
        } catch (error) {
          log('Error applying filters:', error);
        } finally {
          this.isApplyingFilters = false;
        }
      }
    } finally {
      this.isApplyingFilters = false;
      this.settleIdleIfDrained();
    }
  }

  /** 单轮扫描：保持既有分片/统计/详情页守卫语义，只去掉「重入丢弃」与「冷却丢弃」两道闸门。 */
  private async runFilterScan(fullScan: boolean, queuedItems: readonly HTMLElement[], resetProcessed: boolean): Promise<void> {
    const applyStartedAt = performance.now();
    countContentPerformanceEvent('contentFilter.apply');
    log(`[ContentFilter] scan round START full=${fullScan} reset=${resetProcessed} queued=${queuedItems.length} at ${new Date().toISOString()}`);

    // 检查是否在详情页，如果是则不应用过滤器
    if (this.isDetailPage()) {
      log('Content filter skipped: on detail page');
      // 清理详情页可能存在的过滤效果
      this.clearDetailPageFilters();
      return;
    }

    // 规则变更/rescan 的「清已检标」在轮内执行（请求期不打穿现状，避免清标后丢扫描）
    if (resetProcessed) {
      document
        .querySelectorAll<HTMLElement>('[data-filter-processed]')
        .forEach(item => item.removeAttribute('data-filter-processed'));
    }

    // 重置统计
    this.filterStats = { hidden: 0, highlighted: 0, blurred: 0, marked: 0 };
    this.dateMissingCount = 0;

    // 全量轮扫整页并并入排队卡片；增量轮只处理队列中的卡片（幂等：已检卡片在 applyFiltersToItem 内跳过）。
    let videoItems: HTMLElement[];
    if (fullScan) {
      const merged = new Set(this.findVideoItems());
      for (const item of queuedItems) {
        if (item.isConnected) merged.add(item);
      }
      videoItems = Array.from(merged);
    } else {
      videoItems = Array.from(new Set(queuedItems)).filter(item => item.isConnected);
    }
    const unprocessed = videoItems.filter(i => !i.hasAttribute('data-filter-processed'));
    const alreadyProcessed = videoItems.length - unprocessed.length;
    countContentPerformanceEvent('contentFilter.items', videoItems.length);
    log(`[ContentFilter] found ${videoItems.length} items total: ${unprocessed.length} new, ${alreadyProcessed} already processed`);

    // 简化日志输出
    const activeRules = this.config.keywordRules.filter(r => r.enabled);
    if (activeRules.length > 0) {
      log(`Content filter: ${activeRules.length} active rules, ${videoItems.length} items`);
    }

    await runChunkedWork(videoItems, {
      batchSize: 8,
      parentLabel: 'contentFilter:initialize',
      yieldAfterBatch: async () => {
        await yieldToMainThread(0);
      },
      onBatchComplete: async ({ batchIndex, itemCount, processed }) => {
        saveSubtaskDetail({
          label: 'contentFilter:initialize:apply-batch',
          parentLabel: 'contentFilter:initialize',
          subtaskLabel: 'apply-batch',
          batchIndex,
          itemCount,
          detail: `processed=${processed}`,
          phase: 'idle',
          status: 'done',
          durationMs: 0,
        });
      },
      onItem: async (item) => {
        this.applyFiltersToItem(item);
      }
    });

    log(`[ContentFilter] applyFilters DONE — hidden:${this.filterStats.hidden} highlighted:${this.filterStats.highlighted} blurred:${this.filterStats.blurred} marked:${this.filterStats.marked}`);
    // 10-05 诊断：日期规则启用但卡上无发行日期的条目数（静默失效可观测，不改 toast/stats）
    const activeDateRules = activeRules.filter((rule) => rule.releaseDateRange?.enabled).length;
    if (activeDateRules > 0) {
      log(`[ContentFilter] date rules: active=${activeDateRules} missing=${this.dateMissingCount}/${videoItems.length} items without extractable release date`);
    }
    recordContentPerformanceDuration('contentFilter.apply', performance.now() - applyStartedAt);
    // 本轮扫描已把隐藏/恢复写进 DOM：通知装配层（JavBus 用它请求站点原生 masonry 重新量高）。
    // 回调异常不能影响引擎状态；没有注册方（JavDB 老链路等）时零开销。
    try {
      this.afterApplyHook?.();
    } catch (error) {
      log('Error in content filter after-apply hook:', error);
    }
  }

  /**
   * 注册「每轮关键词扫描落地后」的回调；传 null 注销。
   * 新站适配层用它把关键词隐藏/恢复后的卡片高度变化交给站点原生布局重排。
   */
  setAfterApplyHook(hook: (() => void) | null): void {
    this.afterApplyHook = hook;
  }

  /** 等待当前执行 + 队列彻底排空（调用方需要「请求已落地」时序保证时使用；测试/初始化依赖）。 */
  whenIdle(): Promise<void> {
    if (this.isIdle()) return Promise.resolve();
    return new Promise<void>(resolve => {
      this.idleWaiters.push(resolve);
    });
  }

  private isIdle(): boolean {
    return !this.isApplyingFilters
      && this.filterDebounceTimer === null
      && !this.pendingFullScan
      && this.pendingItems.size === 0;
  }

  private settleIdleIfDrained(): void {
    if (!this.isIdle()) return;
    const waiters = this.idleWaiters;
    this.idleWaiters = [];
    for (const resolve of waiters) {
      resolve();
    }
  }

  /**
   * 对单个项目应用关键字过滤规则
   */
  private applyFiltersToItem(item: HTMLElement): void {
    try {
      // 检查是否已经处理过
      if (item.hasAttribute('data-filter-processed')) {
        return; // 已处理，静默跳过
      }

      // 清除之前的过滤效果。
      // 注意：状态/VR/演员等“内置隐藏”不再由本模块接管，
      // 统一交由 list-hiding 依据各自开关重算，避免与它们互相覆盖。
      this.clearItemFilters(item);

      // 提取项目信息
      const itemData = this.extractItemData(item);

      // 简化调试：只在需要时输出
      // if (this.filterStats.hidden + this.filterStats.highlighted < 3) {
      //   log(`Item ${this.filterStats.hidden + this.filterStats.highlighted + 1} data:`, itemData);
      // }

      // 应用启用的关键字规则
      const enabledRules = this.config.keywordRules.filter(rule => rule.enabled);

      // 应用匹配的规则
      for (const rule of enabledRules) {
        if (this.evaluateKeywordRule(rule, itemData)) {
          log(`Applying rule "${rule.name}" (${rule.action}) to item: ${itemData.title}`);
          this.applyRuleAction(item, rule);
          this.filteredElements.set(item, rule);
          break; // 只应用第一个匹配的规则
        }
      }

      // 标记为已处理
      item.setAttribute('data-filter-processed', 'true');
    } catch (error) {
      log('Error applying filters to item:', error);
    }
  }

  /**
   * 检查是否在详情页
   */
  private isDetailPage(): boolean {
    // 检查URL是否为详情页格式 (/v/xxx)。
    // 注意：仅当路径“整体”是 /v/xxx 时才视为详情页；
    // 列表页（/、/tags 等）内卡片链接 a[href="/v/..."] 不算。
    let isDetailUrl = false;
    try {
      isDetailUrl = /^\/v\/[^\/]+$/.test(window.location.pathname);
    } catch {
      isDetailUrl = false;
    }

    // 检查页面是否有详情页特有的元素（含站点声明面追加的形态）
    const hasDetailElements = !!(
      document.querySelector('.movie-panel-info') ||
      document.querySelector('.video-detail') ||
      document.querySelector('.movie-info') ||
      document.querySelector('.preview-images') ||
      document.querySelector('.tile-images') ||
      document.querySelector('[href^="magnet:"]')
    );
    const declaredDetail = (this.config.siteProfile?.detailPageSelectors ?? []).some(selector => {
      try {
        return !!document.querySelector(selector);
      } catch {
        return false;
      }
    });

    return isDetailUrl || hasDetailElements || declaredDetail;
  }

  /**
   * 清理详情页的过滤效果
   */
  private clearDetailPageFilters(): void {
    try {
      // 查找所有可能被过滤的元素
      const filteredElements = document.querySelectorAll('[data-filter-applied], .content-filter-highlighted, .content-filter-hidden, .content-filter-blurred, .content-filter-marked');

      filteredElements.forEach(element => {
        const htmlElement = element as HTMLElement;

        // 移除过滤相关的类
        htmlElement.classList.remove('content-filter-highlighted', 'content-filter-hidden', 'content-filter-blurred', 'content-filter-marked');

        // 移除过滤相关的属性
        htmlElement.removeAttribute('data-filter-applied');
        htmlElement.removeAttribute('data-filtered-by');
        htmlElement.removeAttribute('data-filter-type');
        htmlElement.removeAttribute('data-filter-processed');

        // 清理样式
        const stylesToClear = ['backgroundColor', 'border', 'borderRadius', 'boxShadow', 'transform', 'transition', 'filter', 'opacity', 'display'];
        stylesToClear.forEach(style => {
          htmlElement.style.removeProperty(style);
        });
      });

      log(`Cleared filter effects from ${filteredElements.length} elements on detail page`);
    } catch (error) {
      log('Error clearing detail page filters:', error);
    }
  }

  /**
   * 查找视频项目元素
   */
  private findVideoItems(root: ParentNode = document): HTMLElement[] {
    // 仅选择具体的卡片元素，避免误选列表容器
    const selectors = [
      '.movie-list .item',
      '.video-list .item',
      '.movie-item',
      '.video-item',
      '.item',
      '.grid-item'
    ];

    const items: HTMLElement[] = [];

    selectors.forEach(selector => {
      const elements = root.querySelectorAll(selector);
      elements.forEach(node => {
        let el = node as HTMLElement;

        // 如果命中的是容器，跳过
        if (el.matches('.movie-list, .video-list, .videos, .movies, .list, .grid, .grid-list')) {
          return;
        }

        // 如果命中的是子元素，提升到最近的卡片元素
        const card = el.closest('.item, .movie-item, .video-item, .grid-item') as HTMLElement || el;

        // 如果卡片本身仍是容器（极端情况），跳过
        if (card.matches('.movie-list, .video-list, .videos, .movies, .list, .grid, .grid-list')) {
          return;
        }

        // 仅当确认为视频卡片，且不包含其它卡片（避免对容器应用样式）
        if (this.isVideoItem(card)) {
          items.push(card);
        }
      });
    });

    // querySelectorAll 不会包含 root 自身；动态 observer 直接收到卡片节点时需要补上它。
    if (root instanceof HTMLElement && this.isVideoItem(root)) {
      items.push(root);
    }

    // 去重
    return Array.from(new Set(items));
  }

  /**
   * 判断是否为视频项目
   */
  private isVideoItem(element: HTMLElement): boolean {
    // 明确排除列表/网格容器
    if (element.matches('.movie-list, .video-list, .videos, .movies, .list, .grid, .grid-list')) {
      return false;
    }

    // 必须是卡片类或其本身有链接到详情页
    const isCardClass = element.matches('.item, .movie-item, .video-item, .grid-item');
    const hasLink = !!element.querySelector('a[href*="/v/"], a[href*="/movie/"]') ||
      (this.config.siteProfile?.detailLinkIncludes ?? []).some(fragment => {
        try {
          return !!element.querySelector(`a[href*="${fragment}"]`);
        } catch {
          return false;
        }
      });

    // 若该元素内部仍包含其它卡片，视为容器而非单个卡片
    const containsCards = !!element.querySelector('.item, .movie-item, .video-item, .grid-item');

    if (containsCards) {
      return false;
    }

    // 简化条件：是卡片类，或具备到详情页的链接
    return isCardClass || hasLink;
  }

  /**
   * 按站点声明选择器依次读取文本：优先 title 属性、回退文本。
   * requireSubstantial 用于标题——长度须 >10 且非纯番号，与内置启发式同闸。
   */
  private readProfileText(selectors: string[] | undefined, item: HTMLElement, requireSubstantial: boolean): string {
    for (const selector of selectors ?? []) {
      let element: Element | null = null;
      try {
        element = item.querySelector(selector);
      } catch {
        continue;
      }
      if (!element) continue;
      const text = (element.getAttribute('title') || element.textContent || '').trim();
      if (!text) continue;
      if (requireSubstantial && (text.length <= 10 || /^[A-Z]+-\d+$/.test(text))) continue;
      return text;
    }
    return '';
  }

  /**
   * 提取项目数据
   */
  private extractItemData(item: HTMLElement): Record<string, string> {
    const data: Record<string, string> = {};

    try {
      // 提取标题 - JavDB列表页结构分析
      // 在JavDB列表页，标题信息通常在以下位置：
      // 1. a[title] 属性中包含完整标题
      // 2. .video-title 中的文本内容
      // 3. 链接的title属性

      let titleText = '';

      // 方法0: 站点声明面优先（profile 由适配器注入；声明站点先取干净标题，短路后续启发式）
      const profileTitle = this.readProfileText(this.config.siteProfile?.titleSelectors, item, true);
      if (profileTitle) {
        data.title = profileTitle;
      }

      // 方法1: 从链接的title属性获取（最可靠）
      if (!data.title) {
        const linkWithTitle = item.querySelector('a[title]');
        if (linkWithTitle) {
          titleText = linkWithTitle.getAttribute('title')?.trim() || '';
          if (titleText && titleText.length > 10) {
            data.title = titleText;
          }
        }
      }

      // 方法2: 如果没有找到，尝试从data-title属性获取
      if (!data.title) {
        const elementWithDataTitle = item.querySelector('[data-title]');
        if (elementWithDataTitle) {
          titleText = elementWithDataTitle.getAttribute('data-title')?.trim() || '';
          if (titleText && titleText.length > 10) {
            data.title = titleText;
          }
        }
      }

      // 方法3: 从.video-title或类似容器获取
      if (!data.title) {
        const titleSelectors = [
          '.video-title',
          '.movie-title',
          '.item-title',
          '.title'
        ];

        for (const selector of titleSelectors) {
          const titleElement = item.querySelector(selector);
          if (titleElement) {
            titleText = titleElement.textContent?.trim() || '';
            // 过滤掉看起来像番号的文本（通常是字母+数字的组合）
            if (titleText && titleText.length > 10 && !titleText.match(/^[A-Z]+-\d+$/)) {
              data.title = titleText;
              break;
            }
          }
        }
      }

      // 方法4: 智能文本提取 - 从所有文本中找到最像标题的内容
      if (!data.title) {
        const allText = item.textContent?.trim() || '';
        const lines = allText.split('\n').map(line => line.trim()).filter(Boolean);

        for (const line of lines) {
          // 跳过番号格式的文本
          if (line.match(/^[A-Z]+-\d+$/)) continue;
          // 跳过纯数字
          if (line.match(/^\d+$/)) continue;
          // 跳过太短的文本
          if (line.length < 10) continue;
          // 跳过太长的文本（可能是描述）
          if (line.length > 200) continue;
          // 跳过包含特殊标记的文本
          if (line.includes('含磁鏈') || line.includes('今日新種')) continue;

          // 找到合适的标题
          data.title = line;
          break;
        }
      }

      // 提取番号（独立于标题提取，对全部卡片生效）
      // 列表卡番号节点为 .video-title strong（真机 40/40 在位，探针同口径）；
      // 其他页面结构回退 .code/.video-code。
      // 注意：仅写入 data['video-code']，不并入 data.title —— 避免改变
      // fields 仅含 title 等既有字段的规则命中行为。
      const profileCode = this.readProfileText(this.config.siteProfile?.codeSelectors, item, false);
      const codeElement = profileCode ? null : (
        item.querySelector('.video-title strong') ||
        item.querySelector('.code, .video-code')
      );
      if (profileCode) {
        data['video-code'] = profileCode;
      } else if (codeElement) {
        const codeText = codeElement.textContent?.trim();
        if (codeText) {
          data['video-code'] = codeText;
        }
      }

      // 如果仍然没有找到，至少记录番号作为标识
      if (!data.title) {
        const code = data['video-code'] ||
          item.querySelector('.video-title strong:first-child, .code, .video-code')?.textContent?.trim() ||
          '';
        if (code) {
          data['video-code'] = code;
          // 临时使用番号，但标记为需要改进
          data.title = `[${code}] - 标题提取失败`;
        }
      }

      // 提取视频ID
      const linkElement = item.querySelector('a[href*="/v/"], a[href*="/movie/"]');
      if (linkElement) {
        const href = (linkElement as HTMLAnchorElement).href;
        const match = href.match(/\/v\/([^\/\?]+)/);
        if (match) {
          data['video-id'] = match[1];
        }
        data.url = href;
      }

      // 提取演员信息
      const actorElements = item.querySelectorAll('.actor, .cast, .performer');
      if (actorElements.length > 0) {
        data.actor = Array.from(actorElements)
          .map(el => el.textContent?.trim())
          .filter(Boolean)
          .join(', ');
      }

      // 提取制作商
      const studioElement = item.querySelector('.studio, .maker');
      if (studioElement) {
        data.studio = studioElement.textContent?.trim() || '';
      }

      // 提取类别/标签（10-05：移除 .tag——站点 .tag 类是「含磁鏈/首發」等徽章而非类型，
      // 徽章文本入 genre 会造成语义污染，真类型关键词永不命中）
      const genreElements = item.querySelectorAll('.genre, .category');
      if (genreElements.length > 0) {
        data.genre = Array.from(genreElements)
          .map(el => el.textContent?.trim())
          .filter(Boolean)
          .join(', ');
      }

      // 提取发行日期
      const dateSelectors = [
        '.meta',
        '.date',
        '.release-date',
        '.video-meta-panel .value',
        // JavDB 新版列表卡日期节点（演员穿透行定位日期也用这一枚）
        '.video-date',
        // JavBus 列表卡：`.photo-info` 里有两枚 <date>（番号 / 发行日期），逐枚匹配到日期格式为止。
        '.photo-info date'
      ];

      dateLoop:
      for (const selector of dateSelectors) {
        let dateElements: Element[];
        try {
          dateElements = Array.from(item.querySelectorAll(selector));
        } catch {
          continue;
        }
        for (const dateElement of dateElements) {
          const dateText = dateElement.textContent?.trim() || '';
          // 匹配日期格式：YYYY-MM-DD 或 YYYY/MM/DD
          const dateMatch = dateText.match(/(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})/);
          if (dateMatch) {
            // 标准化为 YYYY-MM-DD 格式
            const year = dateMatch[1];
            const month = dateMatch[2].padStart(2, '0');
            const day = dateMatch[3].padStart(2, '0');
            data['release-date'] = `${year}-${month}-${day}`;
            break dateLoop;
          }
        }
      }

    } catch (error) {
      log('Error extracting item data:', error);
    }

    // 简化调试：只在标题提取失败时输出警告
    if (!data.title || data.title.includes('标题提取失败')) {
      log('Warning: Title extraction failed for item');
    }

    return data;
  }

  /**
   * 摘掉关键词规则写下的隐藏归属。
   * 仅当 display:none 仍是本引擎以 !important 持有、且没有新站状态过滤标记
   * （data-site-movie-filter-hidden，由 workMetadata movieCardFiltering 维护）时才恢复 display：
   * 同一张卡同时被状态过滤与关键词规则命中时，先退出的一方不能把另一方的隐藏一并恢复。
   */
  private clearKeywordHideOwnership(item: HTMLElement): void {
    if (item.style.getPropertyValue('display') === 'none'
      && item.style.getPropertyPriority('display') === 'important'
      && item.hasAttribute('data-hidden-by-filter')
      && !item.hasAttribute('data-site-movie-filter-hidden')) {
      item.style.removeProperty('display');
    }
    item.classList.remove('content-filter-hidden');
    item.removeAttribute('data-hidden-by-filter');
  }

  /**
   * 清除关键词规则写在项目上的过滤效果
   */
  private clearItemFilters(item: HTMLElement): void {
    // 本模块只管理“关键字过滤规则”的隐藏，
    // 不触碰 list-hiding（状态/VR/演员）维护的默认隐藏标记，
    // 避免清除掉由开关控制、来源不同的隐藏状态。
    if (item.classList.contains('content-filter-hidden') || item.hasAttribute('data-hidden-by-filter')) {
      this.clearKeywordHideOwnership(item);
    }

    // 清除智能过滤相关的样式
    item.style.backgroundColor = '';
    item.style.color = '';
    item.style.border = '';
    item.style.opacity = '';
    item.style.filter = '';

    // 移除智能过滤相关的CSS类
    item.classList.remove('content-filter-marked', 'content-filter-hidden', 'content-filter-highlighted', 'content-filter-blurred');

    // 移除智能过滤相关的属性
    item.removeAttribute('data-filter-applied');
    item.removeAttribute('data-filtered-by');
    item.removeAttribute('data-filter-type');
    item.removeAttribute('data-hidden-by-filter');
    item.removeAttribute('data-filter-processed');

    // 移除过滤消息
    const filterMessage = item.querySelector('.filter-message');
    if (filterMessage) {
      filterMessage.remove();
    }
  }

  /**
   * 评估关键字过滤规则
   */
  private evaluateKeywordRule(rule: KeywordFilterRule, itemData: Record<string, string>): boolean {
    try {
      // 首先检查发行日期范围（如果启用）
      if (rule.releaseDateRange?.enabled) {
        const releaseDate = itemData['release-date'];
        if (releaseDate) {
          const isInDateRange = this.checkDateRange(
            releaseDate,
            rule.releaseDateRange
          );
          
          if (!isInDateRange) {
            // 如果不在日期范围内，直接返回 false
            return false;
          }
          
          // 如果在日期范围内，继续检查其他字段
          log(`✓ Rule "${rule.name}" date range matched: ${releaseDate}`);

          // 11-16 防御：日期-only 规则的旧数据形态（keyword='' 且 fields 为空数组）。
          // 旧实现在空 fields 循环上恒 false 静默失效；新版 UI 存 fields:['title']，
          // 空关键词经 includes('') 恒真——两条路径语义统一为「日期命中即生效」。
          if (!rule.keyword && !rule.isRegex && (!Array.isArray(rule.fields) || rule.fields.length === 0)) {
            return true;
          }
        } else {
          // 如果没有发行日期信息，且启用了日期过滤，则不匹配
          // 10-05：累计 date-missing 诊断计数（applyFilters 末尾汇总日志）
          this.dateMissingCount++;
          return false;
        }
      }

      // 检查指定字段中是否有匹配的关键字
      for (const field of rule.fields) {
        const fieldValue = itemData[field] || '';
        const isMatch = this.matchKeyword(rule.keyword, fieldValue, rule.isRegex, rule.caseSensitive);

        // 只在匹配成功时输出日志
        if (isMatch) {
          log(`✓ Rule "${rule.name}" matched: "${rule.keyword}" in ${field}="${fieldValue}"`);
        }

        if (isMatch) {
          return true;
        }
      }
      return false;
    } catch (error) {
      log('Error evaluating keyword rule:', error);
      return false;
    }
  }

  /**
   * 检查日期是否在指定范围内
   */
  private checkDateRange(dateStr: string, dateRange: NonNullable<KeywordFilterRule['releaseDateRange']>): boolean {
    try {
      const date = new Date(dateStr);
      
      if (isNaN(date.getTime())) {
        return false;
      }

      const comparison = dateRange.comparison || 'between';

      switch (comparison) {
        case 'between':
          // 在范围内（包含边界）
          if (dateRange.startDate) {
            const start = new Date(dateRange.startDate);
            if (date < start) {
              return false;
            }
          }
          if (dateRange.endDate) {
            const end = new Date(dateRange.endDate);
            if (date > end) {
              return false;
            }
          }
          return true;

        case 'before':
          // 早于指定日期
          if (dateRange.exactDate) {
            const target = new Date(dateRange.exactDate);
            return date < target;
          } else if (dateRange.endDate) {
            const target = new Date(dateRange.endDate);
            return date < target;
          }
          return false;

        case 'after':
          // 晚于指定日期
          if (dateRange.exactDate) {
            const target = new Date(dateRange.exactDate);
            return date > target;
          } else if (dateRange.startDate) {
            const target = new Date(dateRange.startDate);
            return date > target;
          }
          return false;

        case 'exact':
          // 精确匹配日期
          if (dateRange.exactDate) {
            const target = new Date(dateRange.exactDate);
            return date.toDateString() === target.toDateString();
          }
          return false;

        default:
          return false;
      }
    } catch (error) {
      log('Error checking date range:', error);
      return false;
    }
  }

  /**
   * 匹配关键字
   */
  private matchKeyword(keyword: string, text: string, isRegex: boolean, caseSensitive: boolean): boolean {
    try {
      if (isRegex) {
        const flags = caseSensitive ? 'g' : 'gi';
        const regex = new RegExp(keyword, flags);
        return regex.test(text);
      } else {
        const searchText = caseSensitive ? text : text.toLowerCase();
        const searchKeyword = caseSensitive ? keyword : keyword.toLowerCase();
        return searchText.includes(searchKeyword);
      }
    } catch (error) {
      log('Error matching keyword:', error);
      return false;
    }
  }



  /**
   * 应用规则动作
   */
  private applyRuleAction(item: HTMLElement, rule: KeywordFilterRule): void {
    const shouldSkipHideActions = this.shouldSkipHideActionsOnCurrentPage();

    switch (rule.action) {
      case 'hide':
        if (shouldSkipHideActions) {
          break;
        }
        // 09-30 子开关移除：action=hide 且规则启用即直接隐藏，无额外开关；
        // 页面级 shouldSkipHideActions 早退保留在上方。
        // 用 !important 持有 display：新站状态过滤（movieCardFiltering）按 !important 优先级判断是否由自己持有，
        // 双方都能识别对方的隐藏，不会一方清理把另一方仍生效的隐藏恢复掉。
        item.style.setProperty('display', 'none', 'important');
        item.classList.add('content-filter-hidden');
        item.setAttribute('data-filter-applied', 'hide');
        item.setAttribute('data-hidden-by-filter', 'true');
        this.filterStats.hidden++;
        break;

      case 'highlight':
        if (rule.style) {
          Object.assign(item.style, rule.style);
        }
        item.classList.add('content-filter-highlighted');
        item.setAttribute('data-filter-applied', 'highlight');
        this.filterStats.highlighted++;
        break;

      case 'blur':
        item.style.filter = rule.style?.filter || 'blur(5px)';
        if (rule.style?.opacity !== undefined) {
          item.style.opacity = rule.style.opacity.toString();
        } else {
          item.style.opacity = '0.6';
        }
        item.classList.add('content-filter-blurred');
        item.setAttribute('data-filter-applied', 'blur');
        this.filterStats.blurred++;
        break;

      case 'mark':
        if (rule.style) {
          Object.assign(item.style, rule.style);
        } else {
          // 默认标记样式 - 红色边框
          item.style.border = '2px solid #dc3545';
          item.style.borderRadius = '6px';
        }
        item.classList.add('content-filter-marked');
        item.setAttribute('data-filter-applied', 'mark');
        if (rule.message) {
          this.addFilterMessage(item, rule.message);
        }
        this.filterStats.marked++;
        break;
    }

    // 添加过滤标记
    item.setAttribute('data-filtered-by', rule.id);
    item.setAttribute('data-filter-type', rule.action);
  }

  /**
   * 添加过滤消息
   */
  private addFilterMessage(item: HTMLElement, message: string): void {
    const messageElement = document.createElement('div');
    messageElement.className = 'filter-message';
    messageElement.textContent = message;
    messageElement.style.cssText = `
      position: absolute;
      top: 5px;
      right: 5px;
      background: rgba(255, 193, 7, 0.9);
      color: #333;
      padding: 2px 6px;
      border-radius: 3px;
      font-size: 12px;
      z-index: 10;
    `;

    // 确保父元素有相对定位
    if (getComputedStyle(item).position === 'static') {
      item.style.position = 'relative';
    }

    item.appendChild(messageElement);
  }

  private shouldSkipHideActionsOnCurrentPage(): boolean {
    try {
      const p = window.location.pathname;
      return p.startsWith('/users/want_watch_videos') || p.startsWith('/users/watched_videos');
    } catch {
      return false;
    }
  }

  /**
   * 从项目元素中提取视频ID
   */
  private extractVideoId(item: HTMLElement): string | null {
    try {
      // 尝试从链接href中提取
      const link = item.querySelector('a[href*="/v/"]') as HTMLAnchorElement;
      if (link) {
        const match = link.href.match(/\/v\/([^/?]+)/);
        if (match) {
          return match[1];
        }
      }

      // 尝试从data-code属性中提取
      const codeElement = item.querySelector('[data-code]');
      if (codeElement) {
        return codeElement.getAttribute('data-code');
      }

      return null;
    } catch (error) {
      log('Error extracting video ID:', error);
      return null;
    }
  }





  /**
   * 添加关键字规则
   */
  addKeywordRule(keyword: string, action: 'hide' | 'highlight', isRegex: boolean, caseSensitive: boolean): void {
    const rule: KeywordFilterRule = {
      id: `keyword-${action}-${Date.now()}`,
      name: `${action === 'hide' ? '隐藏' : '高亮'}: ${keyword}`,
      keyword,
      isRegex,
      caseSensitive,
      action,
      enabled: true,
      fields: ['title', 'actor', 'studio', 'video-id'],
    };

    if (action === 'highlight') {
      rule.style = {
        backgroundColor: '#fff3cd',
        border: '2px solid #ffc107',
      };
    }

    this.config.keywordRules.push(rule);
  }

  /**
   * 重置过滤器
   */
  resetFilters(): void {
    // 清除所有关键字规则
    this.config.keywordRules = [];

    // 清除所有过滤效果
    this.clearAllFilters();

    this.showFilterStats();
    showToast('关键字过滤已重置', 'info');
  }

  /**
   * 清除所有过滤效果
   */
  private clearAllFilters(): void {
    this.cleanupDetachedFilteredElements();
    this.filteredElements.forEach((_, element) => {
      // 只恢复“关键字过滤规则”造成的隐藏，
      // 不触碰 list-hiding（状态/VR/演员）维护的默认隐藏状态。
      if (element.classList.contains('content-filter-hidden') || element.hasAttribute('data-hidden-by-filter')) {
        this.clearKeywordHideOwnership(element);
      }

      // 清除智能过滤相关的样式
      element.style.backgroundColor = '';
      element.style.color = '';
      element.style.border = '';
      element.style.opacity = '';
      element.style.filter = '';

      // 移除智能过滤相关的类和属性
      element.classList.remove('content-filter-marked', 'content-filter-hidden', 'content-filter-highlighted', 'content-filter-blurred');
      element.removeAttribute('data-filtered-by');
      element.removeAttribute('data-filter-type');
      element.removeAttribute('data-filter-applied');
      element.removeAttribute('data-hidden-by-filter');
      element.removeAttribute('data-filter-processed');

      // 移除过滤消息
      const message = element.querySelector('.filter-message');
      if (message) {
        message.remove();
      }
    });

    this.filteredElements.clear();
  }

  /** 清理已从页面移除的节点，避免 Map 长期持有 DOM 引用。 */
  private cleanupDetachedFilteredElements(): void {
    for (const element of this.filteredElements.keys()) {
      if (!element.isConnected) {
        this.filteredElements.delete(element);
      }
    }
  }

  /**
   * 显示过滤统计（10-05-list-filter-toast 两行）：
   * 行1 隐藏=两机制（关键字规则 ∪ 列表隐藏）全页隐藏卡并集去重计数；
   * 行2=各来源命中卡数明细（仅非零项、固定序，关键字与行1 同源不双计，仅作明细项）。
   * 高亮/模糊/标记仍取既有 filterStats 计数器（显示过滤无此三动作，语义不变）。
   */
  private showFilterStats(): void {
    if (!this.config.showFilteredCount) return;

    const { hiddenBySource } = collectListHidingStats(document);
    const keywordHidden = document.querySelectorAll('[data-hidden-by-filter="true"]').length;
    // 声明了站点形态的新站（JavBus）：状态/演员/类别隐藏走 movieCardFiltering 的
    // data-site-movie-filter-hidden 标记，而不是 JavDB 老链路的 data-hide-src-*/data-hidden-by-default。
    const newSiteProfile = !!this.config.siteProfile;
    const filteredByCardFiltering = newSiteProfile ? document.querySelectorAll('[data-site-movie-filter-hidden]').length : 0;
    const unionHidden = newSiteProfile
      ? document.querySelectorAll('[data-hidden-by-filter="true"],[data-site-movie-filter-hidden]').length
      : document.querySelectorAll('[data-hidden-by-filter="true"],[data-hidden-by-default="true"]').length;

    const total = unionHidden + this.filterStats.highlighted +
                  this.filterStats.blurred + this.filterStats.marked;

    if (total > 0) {
      const message = `过滤: 隐藏${unionHidden} 高亮${this.filterStats.highlighted} 模糊${this.filterStats.blurred} 标记${this.filterStats.marked}`;
      const detailItems: Array<[string, number]> = newSiteProfile
        ? [
          ['状态/演员/类别', filteredByCardFiltering],
          ['关键字', keywordHidden],
        ]
        : [
          ['看过', hiddenBySource.viewed],
          ['浏览', hiddenBySource.browsed],
          ['想看', hiddenBySource.want],
          ['VR', hiddenBySource.vr],
          ['资料库', hiddenBySource.mediaLibrary],
          ['真实看过', hiddenBySource.realWatched],
          ['演员', hiddenBySource.actor],
          ['类别', hiddenBySource.category],
          ['关键字', keywordHidden],
        ];
      const details = detailItems
        .filter(([, count]) => count > 0)
        .map(([label, count]) => `${label}${count}`)
        .join(' · ');
      showToast(details ? `${message}\n隐藏明细: ${details}` : message, 'info');
    }
  }

  /**
   * 监听页面变化
   */
  private observePageChanges(): void {
    this.observer = new MutationObserver((mutations) => {
      countContentPerformanceEvent('observer.contentFilter.callback');
      countContentPerformanceEvent('observer.contentFilter.mutations', mutations.length);
      let hasNewVideoItems = false;

      for (const mutation of mutations) {
        if (mutation.type !== 'childList') continue;

        for (const node of mutation.removedNodes) {
          if (node.nodeType !== Node.ELEMENT_NODE) continue;
          this.removeDetachedItems(node as HTMLElement);
        }

        for (const node of mutation.addedNodes) {
          if (node.nodeType !== Node.ELEMENT_NODE) continue;
          const items = this.findVideoItems(node as HTMLElement);
          for (const item of items) {
            if (!item.hasAttribute('data-filter-processed')) {
              this.pendingItems.add(item);
              hasNewVideoItems = true;
            }
          }
        }
      }

      this.cleanupDetachedFilteredElements();

      if (hasNewVideoItems) {
        // 11-16：卡片已并入 pendingItems 队列，排空由统一调度器负责（旧「定时器先出队再调用、
        // 调用被冷却丢弃」的写法会把这一批永久丢掉）；已有更早计划时本请求自动合并。
        log('[ContentFilter] new video items queued, scheduling debounced scan drain (500ms)');
        this.scheduleDrain(500);
      }
    });

    this.bindObservationRoot(this.findObservationRoot());

    // 分页可能整体替换列表节点；此观察器只检查当前列表根是否变化，
    // 卡片的增量扫描仍由上面的列表观察器负责。
    this.containerObserver = new MutationObserver(() => {
      const nextRoot = this.findObservationRoot();
      if (nextRoot === this.observationRoot) return;

      const previousRoot = this.observationRoot;
      this.bindObservationRoot(nextRoot);
      if (previousRoot && !previousRoot.isConnected) {
        this.removeDetachedItems(previousRoot);
      }
      this.cleanupDetachedFilteredElements();
      this.requestFullRescan();
    });
    if (this.observationRoot !== document.documentElement) {
      this.containerObserver.observe(document.documentElement, {
        childList: true,
        subtree: true,
      });
    }
  }

  private findObservationRoot(): HTMLElement {
    // 与自动翻页追加目标保持一致：分页导航（.pagination）前最后一个影片列表才是会追加新卡片的主列表。
    // 页面可能先有推荐区 .movie-list（如 weekly），再是分页主列表；取第一个会把观察器绑到推荐区，
    // 自动翻页追加到主列表的新卡片就永远进不了增量队列（列表增强在 0dc461e51 已用同一口径）。
    const pagination = document.querySelector('.pagination');
    const pickPaged = (lists: HTMLElement[]): HTMLElement | null => {
      if (pagination) {
        const preceding = lists.filter(list => Boolean(list.compareDocumentPosition(pagination) & Node.DOCUMENT_POSITION_FOLLOWING));
        if (preceding.length > 0) return preceding[preceding.length - 1];
      }
      return lists[lists.length - 1] ?? null;
    };
    const movieLists = Array.from(document.querySelectorAll<HTMLElement>('.movie-list'));
    const pagedMovieList = pickPaged(movieLists);
    if (pagedMovieList) return pagedMovieList;
    const videoLists = Array.from(document.querySelectorAll<HTMLElement>('.video-list'));
    const pagedVideoList = pickPaged(videoLists);
    if (pagedVideoList) return pagedVideoList;
    return document.querySelector<HTMLElement>(
      '.videos, .movies, .list, .grid, .grid-list',
    ) || document.body;
  }

  private bindObservationRoot(root: HTMLElement): void {
    if (!this.observer) return;
    this.observer.disconnect();
    this.observationRoot = root;
    this.observer.observe(root, {
      childList: true,
      subtree: true,
      // 不监听属性变化，减少触发频率
      attributes: false,
      characterData: false,
    });
  }

  private removeDetachedItems(root: HTMLElement): void {
    for (const element of this.filteredElements.keys()) {
      if (element === root || root.contains(element)) {
        this.filteredElements.delete(element);
      }
    }
    for (const item of this.pendingItems) {
      if (item === root || root.contains(item)) {
        this.pendingItems.delete(item);
      }
    }
  }

  /**
   * 强制重新扫描整个列表页：清空 data-filter-processed 标记后重跑过滤。
   * 11-16：清标改为「排空轮内执行」，请求本身只入队——任何并发/冷却窗口都不再可能
   * 造成「标已清、扫描丢」的空窗（旧实现先同步清全页标，再发一次可被丢弃的全量扫描）。
   */
  rescan(): void {
    this.requestFullRescan();
  }

  /** 全量重扫 + 清「已检」标：规则集变化后让所有卡片（含此前未匹配的）重新裁定。 */
  private requestFullRescan(): void {
    if (!this.isInitialized) return;
    this.pendingFullScan = true;
    this.pendingFullReset = true;
    this.scheduleDrain(0);
  }

  /**
   * 更新配置
   */
  updateConfig(newConfig: Partial<ContentFilterConfig>): void {
    this.config = { ...this.config, ...newConfig };

    if (this.isInitialized) {
      // 先恢复旧规则的既有效果，再排队「清标全量重评」（幂等，不会被并发请求吞掉）
      this.clearAllFilters();
      this.requestFullRescan();
    }
  }

  /**
   * 更新关键字规则
   */
  updateKeywordRules(keywordRules: KeywordFilterRule[]): void {
    this.config.keywordRules = keywordRules;

    if (this.isInitialized) {
      // 11-16：规则变更自带「清标+全量重评」，不再依赖调用方先外部清 data-filter-processed；
      // 重新启用/修改的规则对已处理卡片同样生效。
      this.clearAllFilters();
      this.requestFullRescan();
      log(`Updated ${keywordRules.length} keyword filter rules`);
    }
  }

  /**
   * 页面释放时作废「在途初始化」：不撤销已完成的装配（引擎仍是页面生命周期单例），
   * 只让尚未跑完的分批步骤停下，避免在不该接管的页面上重新挂观察器与继续改 DOM。
   */
  /**
   * 让出一次主线程，但把计时器登记下来：页面释放（cancelInitialization）时既撤掉
   * 计时器、又放行等待方，使在途初始化立刻在下一处代次检查停下。否则释放之后时钟里
   * 仍留有一枚没人认领的 0ms 计时器——站点生命周期用例锁的正是「释放后零计时器」。
   */
  private yieldInitialization(generation: number, scanGeneration: number): Promise<void> {
    if (this.initGeneration !== generation || this.scanGeneration !== scanGeneration) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      const settle = () => {
        this.pendingInitYields.delete(entry);
        resolve();
      };
      const entry = { settle, timer: 0 };
      entry.timer = window.setTimeout(settle, 0);
      this.pendingInitYields.add(entry);
    });
  }

  private settlePendingInitYields(): void {
    for (const entry of Array.from(this.pendingInitYields)) {
      window.clearTimeout(entry.timer);
      entry.settle();
    }
  }

  cancelInitialization(): void {
    this.initGeneration++;
    this.settlePendingInitYields();
    // 释放路径顺手撤掉「为这次装配排下的队」：观察器与已完成的装配不动，
    // 但已排的扫描计时器与待处理队列不该越过页面释放继续执行。
    if (this.filterDebounceTimer !== null) {
      clearTimeout(this.filterDebounceTimer);
      this.filterDebounceTimer = null;
      this.drainDelayMs = null;
    }
    this.pendingItems.clear();
    this.pendingFullScan = false;
    this.pendingFullReset = false;
    const waiters = this.idleWaiters;
    this.idleWaiters = [];
    for (const resolve of waiters) resolve();
  }

  /**
   * 销毁过滤系统
   */
  destroy(): void {
    this.initGeneration++;
    this.scanGeneration++;
    this.settlePendingInitYields();
    // 引擎销毁即撤销重排回调：关闭内容过滤/换页后不再替关键词隐藏请求重排。
    this.afterApplyHook = null;

    if (this.observer) {
      this.observer.disconnect();
      this.observer = null;
    }
    if (this.containerObserver) {
      this.containerObserver.disconnect();
      this.containerObserver = null;
    }
    this.observationRoot = null;

    if (this.filterDebounceTimer !== null) {
      clearTimeout(this.filterDebounceTimer);
      this.filterDebounceTimer = null;
      this.drainDelayMs = null;
    }

    this.pendingItems.clear();
    this.pendingFullScan = false;
    this.pendingFullReset = false;
    this.clearAllFilters();
    this.isInitialized = false;
    this.isApplyingFilters = false;
    // 排空等待者统一放行，避免调用方 await 悬挂
    const waiters = this.idleWaiters;
    this.idleWaiters = [];
    for (const resolve of waiters) {
      resolve();
    }
  }
}

// 导出默认实例
export const contentFilterManager = new ContentFilterManager();
