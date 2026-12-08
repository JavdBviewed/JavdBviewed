/**
 * @file siteSyncView.ts
 * @description 数据同步页的渲染层：站点总览与单站视图，两个画面在同一块区域里切换
 * @module apps/dashboard/pages/dataSync
 *
 * 渲染本身不做任何"自动"的事：不排定时器、不开页即同步。所有动作都要用户点一下才发生。
 */
import type { SiteSyncCardModel, SiteSyncModelInput, TodayMetricModel } from './siteSyncModel';
import type { SyncRunRecord } from '../../../../platform/storage/syncHistory';
import { buildSyncHistoryRows } from './syncHistoryModel';
import { MEDIA_METADATA_SYNC_MOUNT_ID } from '../../components/mountMediaMetadataBatches';
import {
  buildLastSyncSummary,
  buildSiteCards,
  buildSiteContentRows,
  buildSiteStatusLine,
  buildTodayMetrics,
} from './siteSyncModel';

/** 页面上可点的动作，全部由外部注入真实实现；渲染过程一次都不会调用它们。 */
export interface SiteSyncActions {
  /** 顶部「把全部数据与云端核对一遍」：走云端那一趟，不是按站点拉取 */
  syncAll: () => Promise<string> | string;
  /** 某一站的「拉回这一站的记录」；返回一句要提示给用户的话 */
  syncSite: (siteId: string) => Promise<string> | string;
  /** 这一站的站点级那一趟到底会带回什么：一句人话，摆在单站视图那一枚按钮上方 */
  /** 某一站这一趟按钮上的字：按真跑的流程给，不用一句通用话 */
  sitePullActionLabel: (siteId: string) => string;
  sitePullHint: (siteId: string) => string;
  /** 单站视图里某一行的「同步」 */
  syncContent: (siteId: string, rowName: string) => Promise<string> | string;
  /** 每张站点卡与单站视图的「获取登录态」：点一次就从本机浏览器取一次并传上云 */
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
const DETAIL_ID = 'sync-site-detail';

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** 站点总览与单站视图的控制器：只管渲染与点击转接，不持有数据。 */
export class SiteSyncView {
  private model: SiteSyncModelInput | null = null;
  private history: readonly SyncRunRecord[] = [];
  private cards: SiteSyncCardModel[] = [];
  private activeSiteId: string | null = null;
  private bound = false;

  constructor(private readonly deps: SiteSyncViewDeps) {}

  /** 换一份数据重画；保持当前停留的画面。 */
  render(model: SiteSyncModelInput, history: readonly SyncRunRecord[] = []): void {
    this.model = model;
    this.history = history;
    this.cards = buildSiteCards(model);
    if (this.activeSiteId && !this.cards.some(card => card.siteId === this.activeSiteId)) {
      this.activeSiteId = null;
    }
    this.bindOnce();
    this.paint();
  }

  /** 进入某一站的视图。 */
  enterSite(siteId: string): void {
    if (!this.cards.some(card => card.siteId === siteId)) return;
    this.activeSiteId = siteId;
    this.paint();
  }

  /** 回到站点总览。 */
  backToOverview(): void {
    this.activeSiteId = null;
    this.paint();
  }

  private overviewRoot(): HTMLElement | null {
    return document.getElementById(OVERVIEW_ID);
  }

  private detailRoot(): HTMLElement | null {
    return document.getElementById(DETAIL_ID);
  }

  private bindOnce(): void {
    if (this.bound) return;
    this.bound = true;
    const overview = this.overviewRoot();
    overview?.addEventListener('click', event => {
      const target = (event.target as HTMLElement | null)?.closest('[data-sync-action]');
      if (!target) return;
      const action = target.getAttribute('data-sync-action');
      if (action === 'sync-all') void this.run(this.deps.actions.syncAll());
      if (action === 'fetch-all') void this.run(this.deps.actions.fetchAllSessions());
      // 卡片上的「立即同步」与单站视图共用同一个动作：总览里也要接住，
      // 不能摆一个点了没反应的按钮（置灰卡另有说明文案）。
      if (action === 'sync-site') void this.run(this.deps.actions.syncSite(target.getAttribute('data-site') || ''));
      if (action === 'fetch-session') void this.run(this.deps.actions.fetchSession(target.getAttribute('data-site') || ''));
      if (action === 'enter') this.enterSite(target.getAttribute('data-site') || '');
    });
    const detail = this.detailRoot();
    detail?.addEventListener('click', event => {
      const target = (event.target as HTMLElement | null)?.closest('[data-sync-action]');
      if (!target) return;
      const action = target.getAttribute('data-sync-action');
      if (action === 'back') this.backToOverview();
      if (action === 'sync-site') void this.run(this.deps.actions.syncSite(target.getAttribute('data-site') || ''));
      if (action === 'fetch-session') void this.run(this.deps.actions.fetchSession(target.getAttribute('data-site') || ''));
      if (action === 'sync-content') {
        void this.run(this.deps.actions.syncContent(
          target.getAttribute('data-site') || '',
          target.getAttribute('data-row') || '',
        ));
      }
    });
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
    const detail = this.detailRoot();
    if (!overview || !detail) return;
    const showDetail = this.activeSiteId !== null;
    overview.hidden = showDetail;
    detail.hidden = !showDetail;
    // 媒体影片资料同步是全局任务，不属于任何一站：进单站画面时一起收起来，
    // 否则站点视图里会冒出一块与这一站无关的内容；回总览再出现。
    const globalTasks = document.getElementById(MEDIA_METADATA_SYNC_MOUNT_ID);
    if (globalTasks) globalTasks.hidden = showDetail;
    if (showDetail) {
      detail.innerHTML = this.renderDetail(this.activeSiteId || '');
      return;
    }
    overview.innerHTML = this.renderOverview();
  }

  private renderOverview(): string {
    const cards = this.cards.map(card => this.renderCard(card)).join('');
    const metrics = buildTodayMetrics(this.model as SiteSyncModelInput)
      .map(metric => this.renderMetric(metric)).join('');
    return [
      `<div class="sync-hero">`,
      `<div class="sync-hero-text">`,
      `<span class="sync-eyebrow">DATA SYNC · 多站点</span>`,
      `<h3 class="sync-title">数据同步中心</h3>`,
      `<p class="sync-desc">各站点的登录状态、可同步内容与最近一次同步集中在这里。新增站点适配器后会自动出现在下方，不需要改这个页面。</p>`,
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
      : `<button type="button" class="sync-btn sync-btn-secondary" disabled title="${escapeHtml(this.deps.actions.siteActionHint(card.siteId))}">还没有单独拉取</button>`;
    // 「获取登录态」不置灰：这一站到底登记没登记，点了要听得到回话（三种结果分开说）。
    // 摆一个灰按钮什么信息都不给，等于把"还没登记要取哪些登录态"糊成"不能点"。
    const fetchButton = `<button type="button" class="sync-btn sync-btn-secondary" data-sync-action="fetch-session" data-site="${escapeHtml(card.siteId)}">获取登录态</button>`;
    return [
      `<div class="sync-site-card" data-site-card="${escapeHtml(card.siteId)}">`,
      `<div class="sync-site-head"><span class="sync-site-name">${escapeHtml(card.name)}</span>`,
      `<span class="sync-site-session">${escapeHtml(card.sessionText)}</span></div>`,
      `<span class="sync-pill sync-pill-${card.stateTone}" data-site-state="${escapeHtml(card.siteId)}">${escapeHtml(card.stateText)}</span>`,
      `<div class="sync-last" data-site-last-sync="${escapeHtml(card.siteId)}">${escapeHtml(card.lastSyncText)}</div>`,
      `<div class="sync-kinds-label">可同步内容</div>`,
      `<div class="sync-chips">${chips}</div>`,
      `<div class="sync-note">${escapeHtml(card.noteText)}</div>`,
      `<div class="sync-card-actions">`,
      `<button type="button" class="sync-btn sync-btn-dark" data-sync-action="enter" data-site="${escapeHtml(card.siteId)}">进入该站点</button>`,
      syncButton,
      fetchButton,
      `</div>`,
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

  private renderDetail(siteId: string): string {
    const card = this.cards.find(item => item.siteId === siteId);
    if (!card) return '';
    const model = this.model as SiteSyncModelInput;
    const entry = model.sites.find(item => item.siteId === siteId);
    const rows = entry ? buildSiteContentRows(entry, model) : [];
    const summary = entry ? buildLastSyncSummary(entry, model) : null;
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
      `<div class="sync-crumb">`,
      `<button type="button" class="sync-back" data-sync-action="back">返回站点总览</button>`,
      `<span class="sync-crumb-site">${escapeHtml(card.name)}</span>`,
      `<span class="sync-crumb-status">${escapeHtml(buildSiteStatusLine(card))}</span>`,
      // 单站视图里也给这一站一个「获取登录态」：与卡片上那个按钮同一个动作
      `<button type="button" class="sync-btn sync-btn-secondary" data-sync-action="fetch-session" data-site="${escapeHtml(siteId)}">获取登录态</button>`,
      `</div>`,
      // 站点级那一趟在单站视图里也要点得到：行里那句「跟着上面那一次一起处理」指的就是这一枚。
      // 卡片上那枚是同一个动作，不另开第二条流程。
      `<div class="sync-panel sync-site-pull-panel">`,
      `<h4 class="sync-panel-title">把这一站的账号记录拉回来</h4>`,
      `<p class="sync-panel-note">${escapeHtml(this.deps.actions.sitePullHint(siteId))}</p>`,
      canSync
        ? `<button type="button" class="sync-btn sync-btn-primary" data-sync-action="sync-site" data-site="${escapeHtml(siteId)}">${escapeHtml(this.deps.actions.sitePullActionLabel(siteId))}</button>`
        : `<button type="button" class="sync-btn sync-btn-primary" disabled title="${escapeHtml(hint)}">还没有单独拉取</button>`,
      `</div>`,
      `<div class="sync-panel"><h4 class="sync-panel-title">这一站存着哪些内容</h4>${rowHtml}</div>`,
      summary ? [
        `<div class="sync-panel sync-last-sync-panel">`,
        `<h4 class="sync-panel-title">最近一次同步</h4>`,
        `<p class="sync-summary-line">${escapeHtml(summary.siteText)}</p>`,
        `<p class="sync-summary-line">${escapeHtml(summary.cloudText)}</p>`,
        summary.reasonText ? `<p class="sync-summary-reason">${escapeHtml(summary.reasonText)}</p>` : '',
        `</div>`,
      ].join('') : '',
      `<div class="sync-explain">`,
      `<h4 class="sync-explain-title">这个站点的数据从哪来</h4>`,
      `<p class="sync-explain-body">${escapeHtml(card.noteText)}。${escapeHtml(card.sessionText)}。</p>`,
      `<p class="sync-explain-body">某一项失败只影响那一项，其它照常；这一站取不到数据时其它站点不受影响。</p>`,
      `</div>`,
    ].join('');
  }
}
