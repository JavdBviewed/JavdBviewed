/**
 * @file listEnhancementManager.ts
 * @description listEnhancementManager
 * @module features/listEnhancement
 */
// src/features/listEnhancement/listEnhancementManager.ts

import { log } from '../contentState';
import { STORAGE_KEYS } from '../../utils/config';
import { showToast } from '../../platform/browser/toast';
import { actorManager } from '../actors';
import { actorQuickActionsManager } from '../actorEnhancement/actorQuickActionsManager';
import { newWorksManager } from '../newWorks';
import { processListItems, processVisibleItems } from './content/itemProcessor';
import { scheduleExistingItemsEnhancement } from './content/existingItemsScheduler';
import {
  appendSuperRankingTop250Page,
  getSuperRankingTop250PageInfo,
} from '../rankings';
import {
  activatePreviewVideoPreload,
  loadListPreviewVideo,
  releasePreviewVideoMedia,
} from '../previews';
import {
  createDefaultListEnhancementConfig,
  type ListDisplayControlConfig,
  type ListEnhancementConfig,
  type ListSortingConfig,
} from './domain/config';
import {
  createActorDataCache,
  createActorNameMarkPrep,
  extractActorsFromListItem,
  renderActorWatermark,
  type ActorNameMarkPrep,
} from './application/actorWatermark';
import { matchActorsFromTitle } from './application/actorMatching';
import {
  applyActorBasedHiding,
  clearListItemActorHiding,
  clearListItemCategoryHiding,
  decideCategoryHide,
  hideListItemByActor,
  hideListItemByCategory,
} from './application/actorHidingWorkflow';
import {
  createListScrollPagingController,
  type ListScrollPagingController,
} from './application/scrollPaging';
import {
  applyPopularityEffect,
  ensurePopularityStyles,
  reapplyPopularityEffects,
} from './application/popularityEffects';
import { ensureActorRowStyles, ensureWatermarkStyles } from './ui/styleInjection';
import {
  applyListDisplayControl,
  processListDisplayContainers,
} from './ui/listDisplayControl';
import {
  createPreviewHoverController,
  type PreviewHoverController,
} from './ui/previewHoverController';
import {
  createListClickEnhancementDelegator,
} from './ui/clickEnhancement';
import {
  extractListItemVideoInfo,
  optimizeListItemTitle,
} from './ui/listItemDom';
import {
  observeListItems,
} from './ui/listItemObserver';
import {
  createListScrollStateController,
  type ListScrollStateController,
} from './ui/listScrollState';
import {
  createListSortingController,
  type ListSortingController,
} from './ui/listSortingControls';
import { createActorWorkQueue, type ActorWorkQueue } from './application/actorWorkQueue';
import { subscribedActorIdsSource } from './application/subscribedActorIds';
import { createActorPenetrationRuntime, resolveActorLinkMark, type DetailActor } from './actorPenetration';
import { createActorVisibilityGate } from './application/actorVisibilityGate';
import { countContentPerformanceEvent } from '../../platform/tasks';
import { isCategoryFilterExemptPage, recomputeListHiding, readListHidingEnablement } from '../list-hiding';
import { contentFilterManager } from '../contentFilter';
import { STATE as _STATE } from '../contentState';

export type { ListEnhancementConfig } from './domain/config';

function normalizeListSortingConfig(config?: ListSortingConfig): ListSortingConfig {
  return {
    enabled: config?.enabled === true,
    appendStrategy: config?.appendStrategy === 'auto-resort' ? 'auto-resort' : 'prompt',
    autoResortPosition: config?.autoResortPosition === 'top' ? 'top' : 'preserve',
  };
}

class ListEnhancementManager {
  private config: ListEnhancementConfig = createDefaultListEnhancementConfig();
  private hasInitialized = false;
  
  // 保存上一次的列表显示控制配置，用于检测变化
  private lastDisplayControl: ListDisplayControlConfig | null = null;

  private readonly scrollStateController: ListScrollStateController = createListScrollStateController({
    document,
    window,
    restoreDelayMs: 100,
  });
  private readonly previewHoverController: PreviewHoverController = createPreviewHoverController({
    window,
    getPreviewDelay: () => Number(this.config.previewDelay || 0),
    getPreferredPreviewSource: () => this.config.preferredPreviewSource || 'auto',
    isScrolling: () => this.scrollStateController.isScrolling(),
    loadPreviewVideo: (coverElement, videoInfo, options) => loadListPreviewVideo(coverElement, videoInfo, options),
    activatePreviewVideoPreload,
    releasePreviewVideoMedia,
    runtimeSendMessage: (message) => chrome.runtime.sendMessage(message),
  });
  private readonly listClickDelegator = createListClickEnhancementDelegator();
  private readonly listSortingController: ListSortingController = createListSortingController({
    document,
    window,
    config: normalizeListSortingConfig(this.config.sorting),
    logger: (...args) => log(...args),
  });
  private readonly scrollPagingController: ListScrollPagingController = createListScrollPagingController({
    document,
    window,
    threshold: 200,
    logger: (...args) => log(...args),
    getSuperRankingPageInfo: () => getSuperRankingTop250PageInfo(),
    appendSuperRankingPage: page => appendSuperRankingTop250Page(page),
    fetchText: async url => {
      const response = await fetch(url);
      // F4（10-30 RC-C）：回传 status，loadNextPage 可显式分类非 2xx（429 冷却防静默重发）；
      // 不回传则走旧语义（仅 html），既有调用兼容。
      return { html: await response.text(), status: response.status };
    },
    processVisibleItems: () => processVisibleItems(),
    clearActorCaches: () => this.actorNameMarkPrep.clearActorCaches(),
    onItemsAppended: event => {
      this.listSortingController.handleItemsAppended(event);
      // 缺陷1：超排页（.jdb-super-ranking-grid）无 MutationObserver 覆盖，新卡增强只能在此补齐：
      // enhanceItem（data-list-enhanced 守卫幂等，含演员穿透入队）+ processListItems（data-processed 守卫）。
      // fetched 分支新卡同时被 observer 覆盖，重复调用由守卫 no-op。
      if (event.items.length === 0) return;
      event.items.forEach(item => this.enhanceItem(item));
      processListItems(event.items.filter(item => Boolean(extractListItemVideoInfo(item))));
      // 自动翻页/超排追加的卡片直接交给内容过滤引擎，不再只依赖 DOM 观察器根覆盖到追加容器
      try {
        contentFilterManager.notifyItemsAppended(event.items);
      } catch (error) {
        log('Failed to notify content filter about appended items:', error);
      }
    },
    onActorIndexCleared: () => this.actorNameMarkPrep.invalidateActorNameMarkPrep(),
  });
  private readonly actorDataCache = createActorDataCache({
    getAllActors: () => actorManager.getAllActorsIndex(),
    getSubscriptions: () => newWorksManager.getSubscriptions(),
    logger: (...args) => log(...args),
  });
  private readonly actorWorkQueue: ActorWorkQueue = createActorWorkQueue({
    concurrency: 2,
    logger: error => log('Actor enhancement task failed:', error),
  });
  /** new_works_subscriptions 的 storage.onChanged 只接一次。 */
  private subscriptionsListenerAttached = false;
  // 类别黑名单隐藏队列（P1）：与 actorWorkQueue 分离，并发 2，按 item 键去重。
  // 决策纯本地（类别来自穿透运行时同一 fetch 的解析结果），无独立请求。
  private readonly categoryWorkQueue: ActorWorkQueue = createActorWorkQueue({
    concurrency: 2,
    logger: error => log('Category filter task failed:', error),
  });
  /** 类别黑名单（'c4=17' 形式 entryKey 集合）；由 categoryFilter effect 同步。 */
  private categoryBlackSet = new Set<string>();
  private readonly actorPenetration = createActorPenetrationRuntime({
    logger: (...args) => log(...args),
    onActorsRendered: (item, actors) => {
      this.schedulePostPenetrationRehide(item, actors);
    },
    onCategoriesResolved: (item, categories) => {
      this.scheduleCategoryFilterDecision(item, categories);
    },
    getActorMark: (actorId) => {
      if (!this.config.enableActorNameMarks || !this.actorNameMarkPrep.isPrepped()) return undefined;
      return resolveActorLinkMark(
        actorId,
        this.actorDataCache.getActorByIdSync(actorId),
        { subscribedActorIds: this.actorNameMarkPrep.getSubscribedActorIds() },
      );
    },
  });
  // 名标记预热状态（预热标记 + 订阅集合）与相关成员自线② Stage B 外移至 application/actorWatermark。
  private readonly actorNameMarkPrep: ActorNameMarkPrep = createActorNameMarkPrep({
    actorDataCache: this.actorDataCache,
    canReapplyRowMarks: () =>
      !!this.config.enableActorNameMarks && this.config.enableActorPenetration === true,
    reapplyRowMarks: () => this.reapplyActorRowMarks(),
  });
  private readonly actorVisibilityGate = createActorVisibilityGate();
  private readonly forceActorHidingItems = new WeakSet<HTMLElement>();

  /**
   * 配置变化时的副作用注册表。
   * 每个 concern 自注册一条 effect：watch 判定是否变化，apply 执行重放。
   * updateConfig 只按数组顺序依次执行命中的 effect —— 新增功能不再改这个方法主体。
   * 顺序即执行顺序（如 nameMarks 重放需晚于 penetration 重置）。
   */
  private readonly configEffects: ReadonlyArray<{
    name: string;
    watch: (oldCfg: ListEnhancementConfig, cur: ListEnhancementConfig) => boolean;
    apply: () => void;
  }> = [
    {
      name: 'scrollPaging',
      watch: (o, c) => o.enableScrollPaging !== c.enableScrollPaging,
      apply: () => {
        if (this.config.enableScrollPaging && this.config.enabled) {
          this.initScrollPaging();
          log('Scroll paging enabled and initialized');
        } else {
          this.cleanupScrollPaging();
          log('Scroll paging disabled and cleaned up');
        }
      },
    },
    {
      name: 'actorFilter',
      watch: (o, c) =>
        o.hideBlacklistedActorsInList !== c.hideBlacklistedActorsInList ||
        o.hideNonFavoritedActorsInList !== c.hideNonFavoritedActorsInList ||
        o.hideUnrecognizedActorsInList !== c.hideUnrecognizedActorsInList ||
        o.hideSubscribedActorsInList !== c.hideSubscribedActorsInList,
      apply: () => {
        log('Actor filter config changed, reapplying filters...');
        this.recomputeAllListHiding();
        this.reapplyActorHidingForAll();
      },
    },
    {
      name: 'actorNameMarks',
      watch: (o, c) =>
        (o.enableActorNameMarks !== false) !== (c.enableActorNameMarks !== false),
      apply: () => {
        this.actorNameMarkPrep.resetActorNameMarkPrep();
        if (this.config.enableActorNameMarks !== false) {
          void this.actorNameMarkPrep.warmActorNameMarkData();
        }
      },
    },
    {
      name: 'actorPenetration',
      watch: (o, c) =>
        (o.enableActorPenetration === true) !== (c.enableActorPenetration === true),
      apply: () => {
        this.actorPenetration.reset();
        // 开关翻转时清掉旧挂起的穿透延后任务（关闭防复活渲染；开启后下方重新入队）
        this.actorVisibilityGate.cancelAll('actorPenetration');
        const items = document.querySelectorAll<HTMLElement>('.movie-list .item');
        if (this.config.enableActorPenetration !== true) {
          items.forEach(item => {
            this.actorPenetration.clear(item);
            // 09-29：关穿透=类别过滤（白/黑）整体未生效，即时清残留类别隐藏标记
            clearListItemCategoryHiding(item);
          });
        } else if (this.hasInitialized) {
          items.forEach(item => {
            const info = extractListItemVideoInfo(item);
            if (info?.code) this.enqueueActorPenetration(item, info);
          });
        }
      },
    },
    {
      name: 'categoryFilter',
      watch: (o, c) =>
        this.categoryFilterEnabledOf(o) !== this.categoryFilterEnabledOf(c) ||
        JSON.stringify(o.categoryFilter?.black ?? []) !== JSON.stringify(c.categoryFilter?.black ?? []),
      apply: () => {
        this.categoryBlackSet = new Set(
          Array.isArray(this.config.categoryFilter?.black)
            ? this.config.categoryFilter!.black.filter((k): k is string => typeof k === 'string')
            : [],
        );
        this.reapplyCategoryFilterForAll();
      },
    },
    {
      name: 'actorNameMarksReplay',
      watch: (o, c) =>
        (o.enableActorNameMarks !== false) !== (c.enableActorNameMarks !== false),
      apply: () => this.actorNameMarkPrep.reapplyActorRowMarksIfReady(),
    },
    {
      name: 'listDisplay',
      watch: (o, c) => {
        const last = this.lastDisplayControl;
        const cur = c.listDisplayControl;
        const changed = !last || (
          last.enabled !== cur?.enabled ||
          last.columnCount !== cur?.columnCount ||
          last.containerWidth !== cur?.containerWidth ||
          last.enableContainerExpansion !== cur?.enableContainerExpansion
        );
        if (changed && cur) {
          this.lastDisplayControl = {
            enabled: cur.enabled,
            columnCount: cur.columnCount,
            containerWidth: cur.containerWidth,
            enableContainerExpansion: cur.enableContainerExpansion ?? false,
          };
        }
        log('Display control changed:', changed);
        return changed;
      },
      apply: () => {
        log('Applying list display styles due to config change...');
        this.applyListDisplayStyles();
      },
    },
    {
      name: 'popularity',
      watch: (o, c) =>
        JSON.stringify(o.popularityEffects || null) !== JSON.stringify(c.popularityEffects || null),
      apply: () => {
        ensurePopularityStyles(this.config.popularityEffects);
        reapplyPopularityEffects(this.config.popularityEffects);
      },
    },
    {
      name: 'sorting',
      watch: (o, c) =>
        JSON.stringify(o.sorting || null) !== JSON.stringify(c.sorting || null) && this.hasInitialized,
      apply: () => this.listSortingController.updateConfig(normalizeListSortingConfig(this.config.sorting)),
    },
  ];

  updateConfig(newConfig: Partial<ListEnhancementConfig>): void {
    const oldConfig = { ...this.config };
    this.config = { ...this.config, ...newConfig };
    log('List enhancement config updated:', this.config);

    for (const effect of this.configEffects) {
      if (effect.watch(oldConfig, this.config)) {
        effect.apply();
      }
    }
  }

  // 🆕 应用列表显示样式 - 分两步实现
  private applyListDisplayStyles(): void {
    applyListDisplayControl({
      document,
      window,
      control: this.config.listDisplayControl,
      logger: (...args) => log(...args),
    });
  }
  // ====== 演员水印相关 ======

  private async applyActorWatermark(item: HTMLElement, videoInfo: { code: string; title: string; url: string }): Promise<void> {
    try {
      ensureWatermarkStyles();
      const [actorIndex, subscribedActorIds] = await Promise.all([
        this.actorDataCache.ensureActorIndex(),
        this.actorDataCache.ensureSubscriptions(),
      ]);
      const coverElement = item.querySelector('.cover') as HTMLElement | null;
      if (!coverElement) return;

      // 1) 优先DOM抓取（列表/首页可靠）
      let actors = await extractActorsFromListItem(item, {
        getActorById: id => this.actorDataCache.getActorById(id),
      });
      if (actors.length === 0) {
        // 2) 回退：标题解析（快速路径A -> 加权D）
        actors = matchActorsFromTitle(videoInfo.title, actorIndex);
      }
      // 演员页兜底：若标题未能匹配到演员，则使用当前演员ID
      if ((actors.length === 0) && /^\/actors\//.test(window.location.pathname)) {
        const m = window.location.pathname.match(/\/actors\/(\w+)/);
        if (m && m[1]) {
          try {
            const rec = await this.actorDataCache.getActorById(m[1]);
            if (rec) {
              actors = [rec];
            }
          } catch {}
        }
      }
      actors = actors.slice(0, 6);
      if (actors.length === 0) return;

      const matched = actors.map(a => {
        const isBlack = !!a.blacklisted;
        const isSub = subscribedActorIds.has(a.id);
        return { actor: a, isBlack, isSub };
      });

      if (matched.length === 0) return;

      renderActorWatermark(coverElement, matched, {
        opacity: this.config.actorWatermarkOpacity ?? 0.8,
        position: this.config.actorWatermarkPosition || 'top-right',
      });
    } catch (e) {
      log('applyActorWatermark failed:', e);
    }
  }

  /**
   * 订阅数据变化（new_works_subscriptions）→ 失效订阅缓存；
   * 仅当「隐藏已订阅演员的作品」开着才重放演员隐藏（关时零成本，存量行为不变）。
   * 模式参照 features/list-hiding/mediaLibraryHiding.ts 的 storage.onChanged 失效。
   */
  private attachSubscriptionsStorageListener(): void {
    if (this.subscriptionsListenerAttached) return;
    if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) return;
    this.subscriptionsListenerAttached = true;

    const handler = (
      changes: { [key: string]: chrome.storage.StorageChange | undefined },
      areaName: string,
    ): void => {
      if (areaName !== 'local') return;
      if (!changes[STORAGE_KEYS.NEW_WORKS_SUBSCRIPTIONS]) return;
      subscribedActorIdsSource.invalidate();
      if (this.config.hideSubscribedActorsInList === true) {
        log('Subscriptions changed, reapplying actor hiding...');
        this.reapplyActorHidingForAll();
      }
    };

    try {
      chrome.storage.onChanged.addListener(handler);
    } catch {
      this.subscriptionsListenerAttached = false;
    }
  }

  initialize(): void {
    if (!this.config.enabled) {
      return;
    }

    log('Initializing list enhancement features...');
    this.hasInitialized = true;
    this.initListPageActorQuickActions();
    this.attachSubscriptionsStorageListener();

    // 初始化滚动监听（防止滚动时触发预览）
    this.scrollStateController.init();

    // 🆕 应用列表显示控制样式
    this.applyListDisplayStyles();
    
    // 保存初始配置
    if (this.config.listDisplayControl) {
      this.lastDisplayControl = {
        enabled: this.config.listDisplayControl.enabled,
        columnCount: this.config.listDisplayControl.columnCount,
        containerWidth: this.config.listDisplayControl.containerWidth,
        enableContainerExpansion: this.config.listDisplayControl.enableContainerExpansion ?? false
      };
    }

    // 处理现有的影片项目
    this.processExistingItems();

    this.listSortingController.updateConfig(normalizeListSortingConfig(this.config.sorting));
    this.listSortingController.init();

    // 监听新添加的项目
    this.observeNewItems();

    // 初始化滚动翻页功能
    if (this.config.enableScrollPaging) {
      this.initScrollPaging();
    }

    // 若启用演员水印，初始化一次样式
    if (this.config.enableActorWatermark) {
      ensureWatermarkStyles();
    }

    ensurePopularityStyles(this.config.popularityEffects);
    reapplyPopularityEffects(this.config.popularityEffects);

    log('List enhancement initialized successfully');
  }

  private processExistingItems(): void {
    const items = [...document.querySelectorAll<HTMLElement>('.movie-list .item')];
    countContentPerformanceEvent('listEnhancement.existingItems', items.length);
    // S1-1b：enhance 分块（首块同步，后续 idle 回调），拆掉冷启动单次长任务；
    // 全部 enhance 完成后再走 processListItems（保持既有先后关系）。
    scheduleExistingItemsEnhancement({
      items,
      enhance: item => this.enhanceItem(item),
      onAllEnhanced: () => {
        processListItems(items.filter(item => Boolean(extractListItemVideoInfo(item))));
      },
    });
  }

  private observeNewItems(): void {
    observeListItems({
      document,
      enhanceItem: item => this.enhanceItem(item),
      onNewItems: items => {
        this.processContainerAttributes();
        processListItems(items.filter(item => Boolean(extractListItemVideoInfo(item))));
        // 与滚动翻页 onItemsAppended 同一批口径：观察器捕获的新卡（含直接 append 的）显式送
        // 内容过滤引擎增量队列——幂等由引擎已检守卫保证，重复调用为 no-op；
        // 内容过滤子开关关闭时引擎内部短路，此处不新加开关。
        try {
          contentFilterManager.notifyItemsAppended(items);
        } catch (error) {
          log('Failed to notify content filter about appended items:', error);
        }
      },
    });
  }

  // 🆕 处理容器的data属性（用于列表显示控制）
  private processContainerAttributes(): void {
    const control = this.config.listDisplayControl;
    if (!control || !control.enabled) return;

    const processed = processListDisplayContainers(document);
    if (processed > 0) {
      log('[LIST DISPLAY] Added data-x-cols-override to new container');
    }
  }

  private enhanceItem(item: HTMLElement): void {
    // 避免重复处理
    if (item.hasAttribute('data-list-enhanced')) {
      return;
    }
    item.setAttribute('data-list-enhanced', 'true');
    countContentPerformanceEvent('listEnhancement.enhanceItem');

    // 获取影片信息
    const videoInfo = extractListItemVideoInfo(item);
    if (!videoInfo) return;

    // 高质量封面（已弃用 - JavDB 现已默认使用高质量封面）
    // if (this.config.enableHighQualityCover) {
    //   this.enhanceItemCover(item);
    // }

    // 应用各种增强功能
    if (this.config.enableClickEnhancement && this.config.enableClickEnhancementList !== false) {
      this.enhanceClicks(item, videoInfo);
    }

    if (this.config.enableVideoPreview && this.config.enableVideoPreviewList !== false) {
      this.enhanceVideoPreview(item, videoInfo);
    }

    if (this.config.enableListOptimization) {
      this.optimizeListItem(item, videoInfo);
    }

    applyPopularityEffect(item, this.config.popularityEffects);

    this.enqueueActorEnhancement(item, videoInfo);
    this.enqueueActorPenetration(item, videoInfo);
  }

  private enqueueActorEnhancement(
    item: HTMLElement,
    videoInfo: { code: string; title: string; url: string },
    forceActorHiding = false,
    fromVisibilityGate = false,
  ): void {
    if (!this.config.enableActorWatermark && !this.isActorHidingEnabled() && !forceActorHiding) return;

    if (
      !fromVisibilityGate &&
      !forceActorHiding &&
      this.config.enableActorWatermark &&
      !this.isActorHidingEnabled() &&
      this.actorVisibilityGate.defer(item, () => {
        this.enqueueActorEnhancement(item, videoInfo, false, true);
      }, 'actorEnhancement')
    ) {
      countContentPerformanceEvent('listEnhancement.actorDeferred');
      return;
    }

    if (forceActorHiding) {
      this.forceActorHidingItems.add(item);
    }

    countContentPerformanceEvent('listEnhancement.actorEnqueue');
    this.actorWorkQueue.enqueue(async () => {
      try {
        if (!item.isConnected) return;
        if (this.config.enableActorWatermark) {
          await this.applyActorWatermark(item, videoInfo);
        }
        if (this.forceActorHidingItems.has(item) || this.isActorHidingEnabled()) {
          await this.applyActorBasedHiding(item, videoInfo);
        }
      } finally {
        this.forceActorHidingItems.delete(item);
      }
    }, item);
  }

  /**
   * 演员穿透：仅在功能开启时执行。
   * 通过可见性门控 + 演员工作队列，保证详情请求只发生在可见/即将可见卡片上，
   * 且受并发限制；解析成功后渲染卡片演员行。
   */
  /**
   * 列表页初始化演员悬浮快捷面板。
   * actorQuickActionsManager 默认只在影片详情页 init（MutationObserver 监听动态演员链接）；
   * 列表页的穿透演员行是 JS 插入的，需要同样的监听才能在悬浮时弹出面板。
   * 仅在列表页调用一次，不影响影片页行为。
   */
  private initListPageActorQuickActions(): void {
    try {
      const isListPage =
        document.querySelector('.movie-list') !== null ||
        window.location.pathname.match(/\/(list|new|rank|tag|search)\b/) !== null ||
        window.location.search.includes('list=1');
      if (!isListPage) return;
      // 穿透已开启（initialize 仅在 config.enabled 时调用）；
      // ensureInit 幂等，列表/影片两条路径互不重复初始化
      void actorQuickActionsManager.ensureInit('list');
    } catch (e) {
      log('initListPageActorQuickActions failed:', e);
    }
  }

  private enqueueActorPenetration(
    item: HTMLElement,
    videoInfo: { code: string; title: string; url: string },
  ): void {
    if (!this.config.enableActorPenetration) return;
    if (!videoInfo.code) return;

    ensureActorRowStyles();
    // 首次进入穿透时预热名称标识数据（演员索引 + 订阅），不阻塞入队；
    // 就绪后重放已渲染行，为标识缺失的卡片补全着色
    if (
      !this.actorNameMarkPrep.isPrepped() &&
      this.config.enableActorNameMarks !== false &&
      this.config.enableActorPenetration === true
    ) {
      this.actorNameMarkPrep.markPrepped();
      void this.actorNameMarkPrep.warmActorNameMarkData()
        .then(() => this.actorNameMarkPrep.reapplyActorRowMarksIfReady())
        .catch(err => log('warmActorNameMarkData failed:', err));
    }

    const run = () => {
      if (!item.isConnected) return;
      // 挂起期间开关已关（如 settings-updated 切换穿透）：直接丢弃，防旧延后任务复活渲染
      if (!this.config.enableActorPenetration) return;
      this.actorPenetration
        .process({ item, code: videoInfo.code, detailUrl: videoInfo.url })
        .catch(err => log('actorPenetration process failed:', err));
    };

    // 复用可见性门控：卡片进入视口附近才触发详情请求（concern 独立，
    // reapplyActorHidingForAll 只取消 actorEnhancement concern，不误杀穿透/类别重放）
    if (this.actorVisibilityGate.defer(item, run, 'actorPenetration')) {
      countContentPerformanceEvent('actorPenetration.deferred');
      return;
    }
    run();
  }

  private isActorHidingEnabled(): boolean {
    return (
      !!this.config.hideBlacklistedActorsInList ||
      !!this.config.hideNonFavoritedActorsInList ||
      this.config.hideUnrecognizedActorsInList === true ||
      this.config.hideSubscribedActorsInList === true
    );
  }

  /**
   * 解析某份配置里类别过滤的启用态（09-29-cftabs）：显式 categoryFilter.enabled 优先，
   * 缺失时回退旧键 enableCategoryFilter（部分更新路径/旧数据兜底，与读时迁移口径一致）。
   */
  private categoryFilterEnabledOf(cfg: ListEnhancementConfig): boolean {
    const explicit = (cfg.categoryFilter as { enabled?: unknown } | undefined)?.enabled;
    if (typeof explicit === 'boolean') return explicit;
    return cfg.enableCategoryFilter === true;
  }

  /** 当前类别过滤总开关（enabled 缺失时按旧键 enableCategoryFilter 兜底，口径与设置页一致）。 */
  private categoryFilterEnabled(): boolean {
    return this.categoryFilterEnabledOf(this.config);
  }

  /**
   * 类别过滤是否处于激活态（09-29-cftabs）：总开关开 + 勾选集合非空 + 演员穿透开。
   * 共同前提=穿透开（依赖穿透的详情请求/缓存，穿透关闭时整体不生效——
   * UI 以「未生效」提示表达，不静默重置已勾选类别）。
   */
  private isCategoryFilterActive(): boolean {
    return (
      this.categoryFilterEnabled() &&
      this.categoryBlackSet.size > 0 &&
      this.config.enableActorPenetration === true
    );
  }

  /** 当前页面是否豁免类别黑名单（搜索页 / 想看已看聚合页），与状态隐藏同范围。 */
  private isCategoryFilterExemptHere(): boolean {
    try {
      return isCategoryFilterExemptPage(window.location.pathname, _STATE.isSearchPage === true);
    } catch {
      return false;
    }
  }

  /**
   * 穿透运行时解析出类别后的本地隐藏决策入口（P1）。
   * 仅打/清来源标记，真正的显隐由 recomputeListHiding 依开关统一裁定。
   * categoryWorkQueue 按 item 键去重（渲染风暴期同一卡片不重复决策）。
   */
  private scheduleCategoryFilterDecision(item: HTMLElement, categories: string[]): void {
    if (!this.isCategoryFilterActive()) return;
    if (this.isCategoryFilterExemptHere()) return;
    if (!item.isConnected) return;
    this.categoryWorkQueue.enqueue(async () => {
      if (!item.isConnected) return;
      if (!this.isCategoryFilterActive() || this.isCategoryFilterExemptHere()) {
        // 决策期间开关/黑名单已变化或页面变为豁免：清掉可能残留的类别标记。
        clearListItemCategoryHiding(item);
        return;
      }
      const hide = decideCategoryHide(categories, this.categoryBlackSet);
      if (hide) {
        hideListItemByCategory(item);
      } else {
        clearListItemCategoryHiding(item);
      }
    }, item);
  }

  /**
   * 类别过滤开关/黑名单变化时全量重放（P1）。
   * 激活：逐卡触发穿透 process（缓存命中→onCategoriesResolved 即时重放；
   * 未命中→走穿透现有门控/并发/缓存链路，不另起请求通道）。
   * 未激活：清除全部类别来源标记并即时恢复显隐。
   */
  private reapplyCategoryFilterForAll(): void {
    if (!this.hasInitialized) return;
    const items = Array.from(document.querySelectorAll<HTMLElement>('.movie-list .item'));
    if (!this.isCategoryFilterActive()) {
      this.categoryWorkQueue.clearPending();
      items.forEach(item => clearListItemCategoryHiding(item));
      return;
    }
    if (this.isCategoryFilterExemptHere()) return;
    items.forEach(item => {
      const info = extractListItemVideoInfo(item);
      if (!info?.code) return;
      this.enqueueActorPenetration(item, info);
    });
  }

  /**
   * 演员穿透行渲染完成后补一次本地重决策（09-26-display-settings-audit B4 修复）：
   * 初始隐藏决策可能早于穿透行渲染（只能按标题近似），渲染出真实演员链接后
   * 用真实 id 重判一次，消除「先开穿透再开过滤」与「同时开」的结果差异。
   * 纯本地计算、无网络请求；actorWorkQueue 按 item 键去重，
   * 渲染风暴期同一卡片已有待决/进行中任务时直接跳过（防反复决策）。
   */
  private schedulePostPenetrationRehide(item: HTMLElement, actors: DetailActor[]): void {
    if (!this.isActorHidingEnabled()) return;
    if (!item.isConnected) return;
    if (!actors.some(a => a.id)) return; // 无真实演员 id，重决策无增益
    const info = extractListItemVideoInfo(item);
    if (!info?.code) return;
    this.actorWorkQueue.enqueue(async () => {
      if (!item.isConnected) return;
      await this.applyActorBasedHiding(item, info);
    }, item);
  }

  /** 名称标识数据变化/预热完成后，重放已渲染的穿透行以刷新/清除着色。 */
  private reapplyActorRowMarks(): void {
    document.querySelectorAll<HTMLElement>('.movie-list .item').forEach(item => {
      const container = item.querySelector<HTMLElement>('.x-ap-actor-row-container');
      if (!container) return;
      const info = extractListItemVideoInfo(item);
      if (!info?.code) return;
      // 命中缓存时 process 不会重新 fetch，直接重渲染；未命中则走正常穿透流程
      this.actorPenetration
        .process({ item, code: info.code, detailUrl: info.url })
        .catch(err => log('actorPenetration reapply failed:', err));
    });
  }

  // ====== 基于演员的隐藏逻辑 ======
  private async applyActorBasedHiding(item: HTMLElement, videoInfo: { code: string; title: string; url: string }): Promise<void> {
    await applyActorBasedHiding({
      item,
      videoInfo,
      hideByBlacklist: !!this.config.hideBlacklistedActorsInList,
      hideByNonFavorited: !!this.config.hideNonFavoritedActorsInList,
      hideUnrecognized: this.config.hideUnrecognizedActorsInList === true,
      // 09-30-popup-actorfilter-subscribed：只计 enabled===true 的订阅（数据源自带惰性读/缓存/失效）
      hideBySubscribed: this.config.hideSubscribedActorsInList === true,
      getSubscribedActorIds: () => subscribedActorIdsSource.get(),
      ensureActorIndex: () => this.actorDataCache.ensureActorIndex(),
      getActorById: id => this.actorDataCache.getActorById(id),
      hideItemByActor: hideListItemByActor,
      clearActorOnlyHiding: clearListItemActorHiding,
      logger: (...args) => log(...args),
    });
  }

  /** 依据当前开关对所有列表卡片重算隐藏（状态/VR/演员/关键字等来源）。 */
  public recomputeAllListHiding(): void {
    const enablement = readListHidingEnablement(_STATE.settings);
    document.querySelectorAll<HTMLElement>('.movie-list .item').forEach(item => {
      recomputeListHiding(item, enablement);
    });
  }

  // 对外暴露：重应用当前页面所有条目的演员隐藏规则
  public reapplyActorHidingForAll(): void {
    try {
      // 只取消「演员增强」concern 的挂起任务（本次强制重放将覆盖它）；
      // 穿透/类别过滤重放的挂起任务保留——缓存命中重放是纯本地的，
      // 误杀会导致视口外卡片的类别黑名单 live 决策永久丢失直到 reload（08-29 D 修复）。
      this.actorVisibilityGate.cancelAll('actorEnhancement');
      this.actorWorkQueue.clearPending();
      const items = document.querySelectorAll('.movie-list .item');
      items.forEach((el) => {
        const item = el as HTMLElement;
        const info = extractListItemVideoInfo(item);
        if (!info) return;
        this.enqueueActorEnhancement(item, info, true);
      });
    } catch (e) {
      log('reapplyActorHidingForAll failed:', e);
    }
  }

  private enhanceClicks(item: HTMLElement, videoInfo: { code: string; title: string; url: string }): void {
    this.listClickDelegator.attach(item, {
      videoInfo,
      enableRightClickBackground: this.config.enableRightClickBackground,
      navigateTo: url => {
        window.location.href = url;
      },
      openFc2Dialog: async (movieId, code, url) => {
        const { fc2BreakerService } = await import('../fc2Breaker');
        await fc2BreakerService.showFC2Dialog(movieId, code, url);
      },
      sendRuntimeMessage: message => chrome.runtime.sendMessage(message),
      showToast,
      openWindow: url => {
        window.open(url, '_blank');
      },
      logger: (...args) => log(...args),
      now: () => performance.now(),
      setTimeout: (handler, timeout) => window.setTimeout(handler, timeout),
    });
  }

  private enhanceVideoPreview(item: HTMLElement, videoInfo: { code: string; title: string; url: string }): void {
    const coverElement = item.querySelector('.cover') as HTMLElement;
    if (!coverElement) return;

    countContentPerformanceEvent('listEnhancement.previewAttach');
    this.previewHoverController.attach(coverElement, videoInfo);
  }

  private optimizeListItem(item: HTMLElement, videoInfo: { code: string; title: string; url: string }): void {
    optimizeListItemTitle(item, videoInfo);
  }

  private initScrollPaging(): void {
    this.scrollPagingController.init();
  }

  private cleanupScrollPaging(): void {
    this.scrollPagingController.cleanup();
  }
}

export const listEnhancementManager = new ListEnhancementManager();
