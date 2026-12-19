/**
 * @file siteSyncView.ts
 * @description 数据同步页的渲染层：站点总览 + 卡片行下方那块通用站点容器
 * @module apps/dashboard/pages/dataSync
 *
 * 12-13 起这一页不再"整页切到单站视图"：整张站点卡就是入口，点一下在卡片行下方
 * 16px 处滑出一块站点容器（同一时间只开一个，换站只换内容、外壳不重建）。
 * 容器是通用于所有站点的：头行（站点名 + 这一站能同步什么 + 关闭）、一句按站点给的说明、
 * 动态行列表、底部动作条——站点之间只有文案与行不同，形状是同一个。
 *
 * 渲染本身不做任何"自动"的事：不排定时器、不开页即同步。所有动作都要用户点一下才发生。
 */
import type { SiteSyncCardModel, SiteSyncModelInput, TodayMetricModel } from './siteSyncModel';
import type { SyncRunRecord } from '../../../../platform/storage/syncHistory';
import { buildSyncHistoryRows } from './syncHistoryModel';
import {
  buildSiteCards,
  buildSiteContentRows,
  buildTodayMetrics,
} from './siteSyncModel';

/** 页面上可点的动作，全部由外部注入真实实现；渲染过程一次都不会调用它们。 */
export interface SiteSyncActions {
  /** 顶部「把全部数据与云端核对一遍」：走云端那一趟，不是按站点拉取 */
  syncAll: () => Promise<string> | string;
  /** 某一站的「拉回这一站的记录」；返回一句要提示给用户的话 */
  syncSite: (siteId: string) => Promise<string> | string;
  /** 某一站这一趟按钮上的字：按真跑的流程给，不用一句通用话 */
  sitePullActionLabel: (siteId: string) => string;
  /** 这一站的站点级那一趟到底会带回什么：一句人话，摆在容器那一枚按钮上方与行尾说明里 */
  sitePullHint: (siteId: string) => string;
  /** 容器里某一行的「同步」 */
  syncContent: (siteId: string, rowName: string) => Promise<string> | string;
  /** 容器底部与卡片上的「获取登录态」：点一次就从本机浏览器取一次并传上云 */
  fetchSession: (siteId: string) => Promise<string> | string;
  /** 总览顶部「全部获取」：把这一页列出的站点逐站取一次 */
  fetchAllSessions: () => Promise<string> | string;
  /** 这一站现在有没有可点的单独动作 */
  canSyncSite: (siteId: string) => boolean;
  /** 这一站没有单独动作时，为什么没有 */
  siteActionHint: (siteId: string) => string;
}

/** 渲染需要的东西：模型 + 动作 + 提示条。 */
export interface SiteSyncViewDeps {
  actions: SiteSyncActions;
  /** 轻提示（用现成的 toast，不用 alert） */
  notify: (text: string, tone?: 'info' | 'warn' | 'error') => void;
}

const OVERVIEW_ID = 'sync-site-overview';

/**
 * 卡片行下方那块容器外壳的宿主标识。
 *
 * 外壳一直留在总览里（收起时高度 0），内容由 `renderSiteContainer` 写进它的内层；
 * 换站只换内层，外壳不重建——否则每换一次站，滑出动画都会从头再来一遍。
 */
export const SITE_SYNC_CONTAINER_ID = 'sync-site-container';

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** 站点总览与站点容器的控制器：只管渲染与点击转接，不持有数据。 */
export class SiteSyncView {
  private model: SiteSyncModelInput | null = null;
  private history: readonly SyncRunRecord[] = [];
  private cards: SiteSyncCardModel[] = [];
  /** 现在打开的是哪一站的容器；null = 都收着。同一时间只会有一个值，所以同时只开一个 */
  private openSiteId: string | null = null;
  private bound = false;
  /** 容器开着时才挂上的两个全局监听（点外部 / Esc）；收起即解绑，不在页面上攒监听 */
  private onDocumentClick: ((event: MouseEvent) => void) | null = null;
  private onDocumentKeydown: ((event: KeyboardEvent) => void) | null = null;

  constructor(private readonly deps: SiteSyncViewDeps) {}

  /** 换一份数据重画；已经开着的那一站如果还在清单里就照旧开着。 */
  render(model: SiteSyncModelInput, history: readonly SyncRunRecord[] = []): void {
    this.model = model;
    this.history = history;
    this.cards = buildSiteCards(model);
    if (this.openSiteId && !this.cards.some(card => card.siteId === this.openSiteId)) {
      this.openSiteId = null;
    }
    this.bindOnce();
    this.paint();
  }

  /**
   * 点开某一站的容器。已经开着别的站时只换内容：
   * 外壳与滑出动画不重来，用户看到的还是同一块地方换了字。
   */
  openSite(siteId: string): void {
    if (!this.cards.some(card => card.siteId === siteId)) return;
    this.openSiteId = siteId;
    this.paintContainer();
    this.paintCardState();
    this.bindDismissers();
  }

  /** 收起容器：点外部、按 Esc、点容器右上角那个 × 都走这里。 */
  closeSite(): void {
    if (this.openSiteId === null) return;
    this.openSiteId = null;
    this.paintContainer();
    this.paintCardState();
    this.unbindDismissers();
  }

  private overviewRoot(): HTMLElement | null {
    return document.getElementById(OVERVIEW_ID);
  }

  private containerShell(): HTMLElement | null {
    return document.getElementById(SITE_SYNC_CONTAINER_ID);
  }

  private bindOnce(): void {
    if (this.bound) return;
    this.bound = true;
    const overview = this.overviewRoot();
    overview?.addEventListener('click', event => {
      const target = (event.target as HTMLElement | null)?.closest('[data-sync-action]');
      if (!target) return;
      const action = target.getAttribute('data-sync-action');
      const siteId = target.getAttribute('data-site') || '';
      if (action === 'sync-all') void this.run(this.deps.actions.syncAll());
      if (action === 'fetch-all') void this.run(this.deps.actions.fetchAllSessions());
      if (action === 'sync-site') void this.run(this.deps.actions.syncSite(siteId));
      if (action === 'fetch-session') void this.run(this.deps.actions.fetchSession(siteId));
      if (action === 'sync-content') {
        void this.run(this.deps.actions.syncContent(siteId, target.getAttribute('data-row') || ''));
      }
      // 整张卡就是入口：卡里的按钮各自带 data-sync-action，closest 先命中按钮，
      // 所以点「同步」「获取登录态」不会顺手把容器也打开。
      if (action === 'open-site') this.openSite(siteId);
      if (action === 'close-site') this.closeSite();
    });
    // 卡片可聚焦，键盘 Enter / 空格与点一下等价（卡里按钮自己处理键，见下面那句 return）。
    overview?.addEventListener('keydown', event => {
      if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Spacebar') return;
      const target = event.target as HTMLElement | null;
      if (!target || target.closest('button')) return;
      const card = target.closest('[data-sync-action="open-site"]');
      if (!card) return;
      event.preventDefault();
      this.openSite(card.getAttribute('data-site') || '');
    });
  }

  /** 容器开着的时候才需要"点外部"与 Esc：收起时这两条监听一律不在。 */
  private bindDismissers(): void {
    if (this.onDocumentClick) return;
    this.onDocumentClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      // 容器里面、站点卡上面都算"里面"：点卡是换内容，点容器是在用容器
      if (target.closest(`#${SITE_SYNC_CONTAINER_ID}`)) return;
      if (target.closest('[data-site-card]')) return;
      this.closeSite();
    };
    this.onDocumentKeydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') this.closeSite();
    };
    document.addEventListener('click', this.onDocumentClick);
    document.addEventListener('keydown', this.onDocumentKeydown);
  }

  private unbindDismissers(): void {
    if (this.onDocumentClick) document.removeEventListener('click', this.onDocumentClick);
    if (this.onDocumentKeydown) document.removeEventListener('keydown', this.onDocumentKeydown);
    this.onDocumentClick = null;
    this.onDocumentKeydown = null;
  }

  private async run(task: string | Promise<string>): Promise<void> {
    try {
      const text = await task;
      if (text) this.deps.notify(text, 'info');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.deps.notify(message || '操作没有完成', 'error');
    }
  }

  private paint(): void {
    const overview = this.overviewRoot();
    if (!overview) return;
    overview.innerHTML = this.renderOverview();
    this.paintContainer();
    this.paintCardState();
    if (this.openSiteId !== null) this.bindDismissers();
    else this.unbindDismissers();
  }

  /** 把这一站的内容写进容器内层；外壳、空位与动画都不重建。 */
  private paintContainer(): void {
    const shell = this.containerShell();
    if (!shell) return;
    const inner = shell.querySelector('[data-site-container]') as HTMLElement | null;
    if (!inner) return;
    const siteId = this.openSiteId;
    if (!siteId) {
      inner.innerHTML = '';
      shell.removeAttribute('data-open-site');
      shell.classList.remove('is-open');
      shell.setAttribute('aria-hidden', 'true');
      return;
    }
    inner.innerHTML = this.renderSiteContainer(siteId);
    shell.setAttribute('data-open-site', siteId);
    shell.setAttribute('aria-hidden', 'false');
    shell.classList.add('is-open');
  }

  /** 被点开的那张卡描边主色：同一时间只有一张（`aria-expanded` 也跟着这张走）。 */
  private paintCardState(): void {
    const overview = this.overviewRoot();
    if (!overview) return;
    for (const card of Array.from(overview.querySelectorAll('[data-site-card]'))) {
      const isOpen = card.getAttribute('data-site-card') === this.openSiteId;
      card.classList.toggle('is-open', isOpen);
      card.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    }
  }

  private renderOverview(): string {
    const cards = this.cards.map(card => this.renderCard(card)).join('');
    const metrics = buildTodayMetrics(this.model as SiteSyncModelInput)
      .map(metric => this.renderMetric(metric)).join('');
    return [
      // 这一页整体还在测试中（多站点融合 + 同步通道都在开发），与「功能增强」同款 Beta 高亮块
      `<div class="sync-beta-notice" role="note">`,
      `<span class="sync-beta-badge">Beta</span>`,
      `<div class="sync-beta-body">`,
      `<p class="sync-beta-title">数据同步与多站点融合仍在测试中</p>`,
      `<p class="sync-beta-text">JavDB / JavBus / MissAV / StripChat 的登录态、清单与记录同步还在开发：可能出现取不全、重复，或要重新取一次登录态。遇到问题请带上页面截图与同步记录反馈。</p>`,
      `</div>`,
      `</div>`,
      `<div class="sync-hero">`,
      `<div class="sync-hero-text">`,
      `<span class="sync-eyebrow">DATA SYNC · 多站点</span>`,
      `<h3 class="sync-title">数据同步中心</h3>`,
      `<p class="sync-desc">各站点的登录状态、可同步内容与最近一次同步集中在这里。点卡片看这一站能同步什么。</p>`,
      `</div>`,
      `<div class="sync-hero-actions">`,
      // 12-08：这一枚走的是云端那一趟（把本机的与云端的互相比一遍），
      // 站点卡上那一枚走的是「把这一站账号里的记录拉回来」——两件事以前都叫「立即同步」，
      // 现在两个名字各自说清做哪件事，不再共用一个「全部」。
      `<button type="button" class="sync-btn sync-btn-primary" data-sync-action="sync-all">把全部数据与云端核对一遍</button>`,
      `<button type="button" class="sync-btn sync-btn-secondary" data-sync-action="fetch-all">逐站取登录态</button>`,
      `</div>`,
      `</div>`,
      `<div class="sync-section-label">站点（${this.cards.length}）</div>`,
      `<div class="sync-site-grid">${cards}</div>`,
      // 通用站点容器：卡片行下方 16px。外壳一直在、收起时高度 0，
      // 点卡片才把这一站的内容写进来；换站只换内层，外壳不重建。
      `<div class="sync-site-container-shell" id="${SITE_SYNC_CONTAINER_ID}" aria-hidden="true">`,
      `<div class="sync-site-container-clip"><div class="sync-site-container" data-site-container></div></div>`,
      `</div>`,
      `<div class="sync-section-label sync-today-label">今天</div>`,
      `<div class="sync-today-grid">${metrics}</div>`,
      `<div class="sync-section-label sync-history-heading">同步记录</div>`,
      this.renderHistory(),
      this.renderExplainCard(),
    ].join('');
  }

  /**
   * 同步记录：一条一行，新的在上。
   *
   * 这一块只回答"什么时候同步过、什么状态、进度到哪"——不加筛选、不分页、不做开关。
   */
  private renderHistory(): string {
    const rows = buildSyncHistoryRows(this.history, this.model?.now ?? Date.now());
    if (rows.length === 0) {
      return `<div class="sync-history" id="sync-history"><div class="sync-history-empty">还没有同步记录：跑过一次同步之后，这里会一条一条记下来</div></div>`;
    }
    const items = rows.map(row => [
      `<div class="sync-history-row" data-sync-history="${escapeHtml(row.id)}">`,
      `<span class="sync-history-time">${escapeHtml(row.timeText)}</span>`,
      `<span class="sync-history-label">${escapeHtml(row.label)}</span>`,
      `<span class="sync-history-outcome sync-history-outcome-${row.tone}">${escapeHtml(row.outcomeText)}</span>`,
      `<span class="sync-history-detail"${row.detailTip ? ` title="${escapeHtml(row.detailTip)}"` : ''}>${escapeHtml(row.detailText)}</span>`,
      `<span class="sync-history-duration">${escapeHtml(row.durationText)}</span>`,
      `</div>`,
    ].join('')).join('');
    return `<div class="sync-history" id="sync-history">${items}</div>`;
  }

  private renderCard(card: SiteSyncCardModel): string {
    // 空标签时那句话由模型给：分得清"这一站本来就没有影片类内容"与"这一站没登记"。
    const chips = card.kindChips.length
      ? card.kindChips.map(chip => `<span class="sync-chip">${escapeHtml(chip)}</span>`).join('')
      : `<span class="sync-chip sync-chip-muted">${escapeHtml(card.kindChipsNote)}</span>`;
    const canSync = this.deps.actions.canSyncSite(card.siteId);
    // 卡片这一枚 = 站点级那一趟 = 把这一站账号里的记录拉回来，名字里带上"这一站"，
    // 不再与顶部那一枚共用「立即同步」这个说法（12-08 重名不同事）。
    const syncButton = canSync
      ? `<button type="button" class="sync-btn sync-btn-secondary" data-sync-action="sync-site" data-site="${escapeHtml(card.siteId)}">${escapeHtml(this.deps.actions.sitePullActionLabel(card.siteId))}</button>`
      // 设计稿口径（12-14）：没有单独拉取的站不放灰按钮——灰按钮读起来像"权限不够"，
      // 改用一行淡字说明这一站的能力边界。
      : `<span class="sync-card-no-pull" title="${escapeHtml(this.deps.actions.siteActionHint(card.siteId))}">这一站还没有单独拉取流程</span>`;
    // 「获取登录态」不置灰：这一站到底登记没登记，点了要听得到回话（三种结果分开说）。
    // 摆一个灰按钮什么信息都不给，等于把"还没登记要取哪些登录态"糊成"不能点"。
    const fetchButton = `<button type="button" class="sync-btn sync-btn-secondary" data-sync-action="fetch-session" data-site="${escapeHtml(card.siteId)}">获取登录态</button>`;
    return [
      // 整张卡就是入口：卡里的按钮各自带 data-sync-action，点它们不会顺手打开容器。
      `<div class="sync-site-card" data-site-card="${escapeHtml(card.siteId)}" data-sync-action="open-site" data-site="${escapeHtml(card.siteId)}" tabindex="0" role="button" aria-expanded="false" aria-label="${escapeHtml(`点开看 ${card.name} 能同步什么`)}">`,
      `<div class="sync-site-head"><span class="sync-site-name">${escapeHtml(card.name)}</span>`,
      `<span class="sync-site-session">${escapeHtml(card.sessionText)}</span></div>`,
      `<span class="sync-pill sync-pill-${card.stateTone}" data-site-state="${escapeHtml(card.siteId)}">${escapeHtml(card.stateText)}</span>`,
      `<div class="sync-last" data-site-last-sync="${escapeHtml(card.siteId)}">${escapeHtml(card.lastSyncText)}</div>`,
      `<div class="sync-kinds-label">可同步内容</div>`,
      `<div class="sync-chips">${chips}</div>`,
      `<div class="sync-note">${escapeHtml(card.noteText)}</div>`,
      `<div class="sync-card-actions">`,
      syncButton,
      fetchButton,
      `</div>`,
      `<span class="sync-card-hint">点击卡片看这一站能同步什么</span>`,
      `</div>`,
    ].join('');
  }

  private renderMetric(metric: TodayMetricModel): string {
    return [
      `<div class="sync-metric">`,
      `<div class="sync-metric-label">${escapeHtml(metric.label)}</div>`,
      `<div class="sync-metric-value">${escapeHtml(metric.valueText)}</div>`,
      `<div class="sync-metric-note">${escapeHtml(metric.noteText)}</div>`,
      `</div>`,
    ].join('');
  }

  private renderExplainCard(): string {
    return [
      `<div class="sync-explain">`,
      `<h4 class="sync-explain-title">两种"登录"不是一回事</h4>`,
      `<p class="sync-explain-body">上云用的是 Jav 助手自己的账号；上面每个站点的登录态只决定"这个站点能不能取数据"。某个站点取不到数据时，其它站点照常同步。</p>`,
      `<p class="sync-explain-body">这一页只说本机查得到的事实：有没有存着这一站的登录态、什么时候存的通道登记。登录态到底还有没有效，要真去站点试一次才知道，那一页在云端管理台。</p>`,
      `<p class="sync-explain-body">浏览器采集的站点不需要把登录态传到云端：数据在你已打开的页面里读取后进入演员库。</p>`,
      `</div>`,
    ].join('');
  }

  /**
   * 站点容器：通用于所有站点，站点之间只有文案与行不同。
   *
   * 形状照设计稿：头行（站点名 + 这一站能同步什么 + 关闭 ×）→ 一句说明（按站点给）
   * → 动态行列表 → 底部动作条。行列表继续读 `buildSiteContentRows`，
   * 每一行画不画按钮由 `syncRowExecutors` 那张表决定——
   * 没有现成执行者的行不画按钮（连灰的都不画），行尾写一句它在哪儿做。
   */
  private renderSiteContainer(siteId: string): string {
    const card = this.cards.find(item => item.siteId === siteId);
    if (!card) return '';
    const model = this.model as SiteSyncModelInput;
    const entry = model.sites.find(item => item.siteId === siteId);
    const rows = entry ? buildSiteContentRows(entry, model) : [];
    const canSync = this.deps.actions.canSyncSite(siteId);
    const hint = this.deps.actions.siteActionHint(siteId);

    const rowHtml = rows.map(row => [
      `<div class="sync-row" data-row="${escapeHtml(row.name)}">`,
      `<span class="sync-row-name">${escapeHtml(row.name)}</span>`,
      `<span class="sync-row-desc">${escapeHtml(row.description)}</span>`,
      `<span class="sync-row-count">${row.countText === null ? '暂无按站点的计数' : escapeHtml(row.countText)}</span>`,
      row.hasOwnSync && canSync
        ? `<button type="button" class="sync-btn sync-btn-secondary" data-sync-action="sync-content" data-site="${escapeHtml(siteId)}" data-row="${escapeHtml(row.name)}">同步</button>`
        // 没有「按这一站单独做这一项」的现成流程，就不画按钮：摆一枚灰按钮或一枚派发别件事的按钮，
        // 都是让行名继续骗人。这里改把人话写在行尾（出处：syncRowExecutors.ts）。
        : `<span class="sync-row-handled"${hint ? ` title="${escapeHtml(hint)}"` : ''}>${escapeHtml(row.handledElsewhere)}</span>`,
      `</div>`,
    ].join('')).join('');

    return [
      `<div class="sync-site-container-head">`,
      `<span class="sync-site-container-name">${escapeHtml(card.name)}</span>`,
      `<span class="sync-site-container-sub">这一站能同步什么</span>`,
      `<button type="button" class="sync-site-container-close" data-sync-action="close-site" aria-label="收起这一站">×</button>`,
      `</div>`,
      // 说明句按站点给：与站点级那一枚按钮同一份出处（sitePullHint），渲染层不写死某一站的说法。
      // 没有单独拉取能力时改说"为什么没有"（siteActionHint）：那一刻页面里并没有那一枚按钮，
      // 再讲"这一枚会带回什么"就是一句指向空处的话。
      `<p class="sync-site-container-hint">${escapeHtml(canSync ? this.deps.actions.sitePullHint(siteId) : hint)}</p>`,
      `<div class="sync-site-account" data-site-account="${escapeHtml(siteId)}">`,
      `<div class="sync-site-account-title">站点账号</div>`,
      `<div class="sync-site-account-grid">`,
      `<div><span>账号</span><strong>${escapeHtml(card.accountText)}</strong></div>`,
      `<div><span>邮箱</span><strong>${escapeHtml(card.emailText)}</strong></div>`,
      `<div><span>登录态</span><strong data-site-login-state="${escapeHtml(siteId)}" data-active="${card.loginActive ? 'true' : 'false'}">${card.loginActive ? '● ' : '○ '}${escapeHtml(card.loginStateText)}</strong></div>`,
      `<div><span>来源</span><strong>${escapeHtml(card.sourceText)}</strong></div>`,
      `<div><span>有效期</span><strong>${escapeHtml(card.validUntilText)}</strong></div>`,
      `</div></div>`,
      `<div class="sync-site-container-rows">${rowHtml}</div>`,
      `<div class="sync-site-container-actions">`,
      `<button type="button" class="sync-btn sync-btn-secondary" data-sync-action="fetch-session" data-site="${escapeHtml(siteId)}">获取登录态</button>`,
      canSync
        ? `<button type="button" class="sync-btn sync-btn-primary" data-sync-action="sync-site" data-site="${escapeHtml(siteId)}">${escapeHtml(this.deps.actions.sitePullActionLabel(siteId))}</button>`
        // 这一站没有单独拉取能力时，底部只留「获取登录态」+ 一句淡字说明它为什么没有，
        // 不画一枚灰按钮冒充能力。
        : `<span class="sync-site-container-note"${hint ? ` title="${escapeHtml(hint)}"` : ''}>这一站还没有单独拉取流程</span>`,
      `</div>`,
    ].join('');
  }
}
