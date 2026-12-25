/**
 * @file siteSyncView.ts
 * @description 数据同步页的渲染层：左侧站点栏 + 右侧站点同步区、今天、同步记录
 * @module apps/dashboard/pages/dataSync
 *
 * 页面布局（12-21 改版）：站点列在左侧，右侧默认显示第一站的同步区，点左侧任意一站
 * 就切到那一站；站点区始终在，不再有"收起一块容器"的状态。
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
import {
  SYNC_SETTINGS_MODAL_ID,
  SyncSettingsPanel,
} from './syncSettingsPanel';
import {
  SYNC_NUMERIC_FIELDS,
  getSyncFormFieldError,
  type SyncNumericField,
  type SyncSettingsFormState,
} from '../settings/sync/syncSettingsModel';
import { openLogCenter } from '../../../../dashboard/utils/logCenterLink';

/** 页面上可点的动作，全部由外部注入真实实现；渲染过程一次都不会调用它们。 */
export interface SiteSyncActions {
  /** 某一站的「拉回这一站的记录」；返回一句要提示给用户的话 */
  syncSite: (siteId: string) => Promise<string> | string;
  /** 某一站这一趟按钮上的字：按真跑的流程给，不用一句通用话 */
  sitePullActionLabel: (siteId: string) => string;
  /** 这一站的站点级那一趟到底会带回什么：一句人话，摆在同步区说明里 */
  sitePullHint: (siteId: string) => string;
  /** 同步区里某一行的「同步」 */
  syncContent: (siteId: string, rowName: string) => Promise<string> | string;
  /** 「获取登录态」：点一次就从本机浏览器取一次并传上云 */
  fetchSession: (siteId: string) => Promise<string> | string;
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
  /** 页内「同步设置」面板（状态/渲染；读写由接线层注入） */
  settings: SyncSettingsPanel;
}

const OVERVIEW_ID = 'sync-site-overview';

/** 右侧站点同步区的宿主标识（左侧点选时切的就是这一块）。 */
export const SITE_SYNC_CONTAINER_ID = 'sync-site-container';

const SITE_BADGES: Readonly<Record<string, { letter: string; bg: string; fg: string }>> = {
  javdb: { letter: 'J', bg: '#DBEAFE', fg: '#1D4ED8' },
  javbus: { letter: 'B', bg: '#DCFCE7', fg: '#15803D' },
  missav: { letter: 'M', bg: '#FFEDD5', fg: '#C2410C' },
  stripchat: { letter: 'S', bg: '#F3E8FF', fg: '#7C3AED' },
};

function siteBadge(card: SiteSyncCardModel): { letter: string; bg: string; fg: string } {
  const known = SITE_BADGES[card.siteId.toLowerCase()];
  if (known) return known;
  const first = card.name.trim().charAt(0).toUpperCase() || '?';
  return { letter: first, bg: '#F1F5F9', fg: '#64748B' };
}

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** 页面上统一的帮助图标：浅灰圆底 + 问号，悬浮看说明。 */
function helpIcon(label: string, tone: 'muted' | 'teal' = 'muted'): string {
  const cls = tone === 'teal' ? 'sync-help sync-help-teal' : 'sync-help';
  return `<span class="${cls}" role="img" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}">?</span>`;
}

/** 站点总览与右侧同步区的控制器：只管渲染与点击转接，不持有数据。 */
export class SiteSyncView {
  private model: SiteSyncModelInput | null = null;
  private history: readonly SyncRunRecord[] = [];
  private cards: SiteSyncCardModel[] = [];
  private readonly settingsPanel: SyncSettingsPanel;
  /** 左侧当前选中的站点；右侧同步区显示这一站。没选过时默认第一站。 */
  private selectedSiteId: string | null = null;
  private bound = false;
  /** 「同步设置」弹窗层挂到 body（祖先 .tab-content 的 contain: layout 会改变 fixed 后代的包含块） */
  private modalHost: HTMLElement | null = null;

  constructor(private readonly deps: SiteSyncViewDeps) {
    this.settingsPanel = deps.settings;
  }

  /** 换一份数据重画；选中的站点如果还在清单里就保持选中，否则回到第一站。 */
  render(model: SiteSyncModelInput, history: readonly SyncRunRecord[] = []): void {
    this.model = model;
    this.history = history;
    this.cards = buildSiteCards(model);
    if (!this.selectedSiteId || !this.cards.some(card => card.siteId === this.selectedSiteId)) {
      this.selectedSiteId = this.cards[0]?.siteId ?? null;
    }
    this.bindOnce();
    this.paint();
  }

  /** 左侧点了一站：只切右侧同步区。 */
  selectSite(siteId: string): void {
    if (!this.cards.some(card => card.siteId === siteId)) return;
    if (this.selectedSiteId === siteId) return;
    this.selectedSiteId = siteId;
    this.paint();
  }

  /** 打开「同步设置」弹窗；页头按钮与旧路由深链都用这一个入口。 */
  openSettings(): void {
    this.settingsPanel.openModal();
    this.paintModal();
    const modal = document.getElementById(SYNC_SETTINGS_MODAL_ID);
    if (modal && typeof modal.focus === 'function') {
      modal.focus();
    }
  }

  /** 关闭「同步设置」弹窗；底层页面内容与滚动位置保持原样。 */
  closeSettings(restoreFocus = true): void {
    if (!this.settingsPanel.modalOpen) return;
    this.settingsPanel.closeModal();
    this.paintModal();
    if (!restoreFocus) return;
    const opener = document.querySelector<HTMLElement>('[data-sync-action="open-sync-settings"]');
    if (opener && typeof opener.focus === 'function') {
      opener.focus();
    }
  }

  /** 页面释放时清掉挂到 body 的弹窗层，避免残留。 */
  dispose(): void {
    this.settingsPanel.closeModal();
    this.removeModalHost();
    this.bound = false;
  }

  private overviewRoot(): HTMLElement | null {
    return document.getElementById(OVERVIEW_ID);
  }

  /** 弹窗层挂 body，保证 fixed 遮罩按视口居中，不被 .tab-content 的 contain 限制。 */
  private paintModal(): void {
    if (!this.settingsPanel.modalOpen) {
      this.removeModalHost();
      return;
    }
    if (!this.modalHost || !this.modalHost.isConnected) {
      const host = document.createElement('div');
      host.className = 'sync-settings-modal-host';
      document.body.appendChild(host);
      this.bindRootListeners(host);
      this.modalHost = host;
    }
    this.modalHost.innerHTML = this.settingsPanel.renderModal();
  }

  private removeModalHost(): void {
    this.modalHost?.remove();
    this.modalHost = null;
  }

  private bindRootListeners(root: HTMLElement): void {
    root.addEventListener('click', event => this.handleRootClick(event));
    root.addEventListener('input', event => this.handleSettingsInput(event.target));
    root.addEventListener('change', event => this.handleActorToggle(event.target));
    root.addEventListener('keydown', event => this.handleRootKeydown(event));
  }

  private bindOnce(): void {
    if (this.bound) return;
    this.bound = true;
    const overview = this.overviewRoot();
    if (overview) this.bindRootListeners(overview);
  }

  private handleRootClick(event: MouseEvent): void {
    const rawTarget = event.target as HTMLElement | null;
    const target = rawTarget?.closest('[data-sync-action]');
    if (!target) {
      // 点击遮罩空白处关闭弹窗；点在弹窗内部不会命中遮罩本身。
      if (rawTarget?.classList.contains('sync-settings-modal-overlay')) {
        this.closeSettings();
      }
      return;
    }
    const action = target.getAttribute('data-sync-action');
    const siteId = target.getAttribute('data-site') || '';
    if (action === 'select-site') {
      this.selectSite(siteId);
      return;
    }
    if (action === 'open-sync-settings') {
      this.openSettings();
      return;
    }
    if (action === 'close-sync-settings') {
      this.closeSettings();
      return;
    }
    if (action === 'save-sync-settings') {
      void this.saveSyncSettings();
      return;
    }
    if (action === 'open-sync-logs') {
      openLogCenter({ category: 'SYNC' });
      return;
    }
    if (action === 'sync-site') void this.run(this.deps.actions.syncSite(siteId));
    if (action === 'fetch-session') void this.run(this.deps.actions.fetchSession(siteId));
    if (action === 'sync-content') {
      void this.run(this.deps.actions.syncContent(siteId, target.getAttribute('data-row') || ''));
    }
  }

  private handleRootKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Escape' || !this.settingsPanel.modalOpen) return;
    event.preventDefault();
    this.closeSettings();
  }

  private handleSettingsInput(rawTarget: EventTarget | null): void {
    const input = rawTarget as HTMLInputElement | null;
    const field = input?.getAttribute('data-sync-settings-field');
    if (!input || !field) return;
    this.settingsPanel.updateField(field as keyof SyncSettingsFormState, input.value);
    this.patchSettingsFieldFeedback(field);
    this.patchSettingsStateLabel();
    const feedback = document.querySelector<HTMLElement>('#sync-settings-feedback');
    if (feedback) {
      feedback.hidden = true;
      feedback.textContent = '';
    }
  }

  private patchSettingsFieldFeedback(field: string): void {
    if (!(SYNC_NUMERIC_FIELDS as readonly string[]).includes(field)) return;
    const error = getSyncFormFieldError(this.settingsPanel.form, field as SyncNumericField);
    const errorEl = document.getElementById(`syncSettingError_${field}`);
    if (errorEl) {
      errorEl.textContent = error ?? '';
      errorEl.hidden = !error;
    }
    const input = document.querySelector<HTMLInputElement>(`[data-sync-settings-field="${field}"]`);
    input?.setAttribute('aria-invalid', error ? 'true' : 'false');
  }

  private patchSettingsStateLabel(): void {
    const stateEl = document.querySelector<HTMLElement>('[data-sync-settings-state]');
    if (!stateEl) return;
    const busy = this.settingsPanel.isBusy();
    const dirty = this.settingsPanel.isDirty();
    stateEl.textContent = busy ? '保存中…' : dirty ? '有未保存的修改' : '已保存';
    stateEl.setAttribute('data-tone', busy ? 'info' : dirty ? 'warn' : 'ok');
  }

  private handleActorToggle(rawTarget: EventTarget | null): void {
    const input = rawTarget as HTMLInputElement | null;
    if (!input || input.getAttribute('data-sync-settings-toggle') !== 'actorEnabled') return;
    if (this.settingsPanel.isBusy()) return;
    void this.setActorSyncEnabled(input.checked);
  }

  private async setActorSyncEnabled(enabled: boolean): Promise<void> {
    const panel = this.settingsPanel;
    const previous = panel.savedForm.actorEnabled;
    panel.markActorSaving(enabled);
    this.paint();
    try {
      const actual = await panel.gateway.saveActorEnabled(enabled);
      panel.markActorSaved(actual);
      this.deps.notify(actual ? '演员同步已开启并保存' : '演员同步已关闭并保存', 'info');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      panel.markActorSaveFailed(previous, message || '操作没有完成');
      this.deps.notify(`演员同步开关保存失败：${message || '操作没有完成'}`, 'error');
    }
    this.paint();
  }

  private async saveSyncSettings(): Promise<void> {
    const panel = this.settingsPanel;
    if (panel.isBusy()) return;
    const errors = panel.validationErrors();
    if (errors.length > 0) {
      panel.status = { tone: 'error', text: `保存失败：${errors[0]}` };
      this.paint();
      this.deps.notify(errors[0] || '校验失败', 'warn');
      return;
    }
    panel.markSaving();
    this.paint();
    try {
      const saved = await panel.gateway.saveForm(panel.form);
      panel.markSaved(saved);
      this.deps.notify('同步设置已保存', 'info');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      panel.markSaveFailed(message || '操作没有完成');
      this.deps.notify(`同步设置保存失败：${message || '操作没有完成'}`, 'error');
    }
    this.paint();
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
    this.paintModal();
  }

  private renderOverview(): string {
    const selectedId = this.selectedSiteId;
    const metrics = buildTodayMetrics(this.model as SiteSyncModelInput)
      .map(metric => this.renderMetric(metric)).join('');
    return [
      `<div class="sync-shell">`,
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
      `<div class="sync-title-row">`,
      `<h3 class="sync-title">数据同步中心</h3>`,
      helpIcon('这里只报本机查得到的事实：有没有存着登录态、什么时候登记过会话通道。'),
      `</div>`,
      `<p class="sync-desc">各站的登录状态、可同步内容与最近一次同步集中在这里。左边选站点，右边看这一站能做什么。</p>`,
      `</div>`,
      `<div class="sync-hero-actions">`,
      `<button type="button" class="sync-btn sync-btn-secondary" data-sync-action="open-sync-settings">同步设置</button>`,
      `</div>`,
      `</div>`,
      `<div class="sync-layout">`,
      `<aside class="sync-sidebar" aria-label="站点列表">`,
      `<div class="sync-sidebar-head">`,
      `<span class="sync-sidebar-title">站点</span>`,
      helpIcon('站点随扩展版本内置；点一个站点，在右边看这一站能同步什么。'),
      `<span class="sync-sidebar-count">${this.cards.length} 个</span>`,
      `</div>`,
      `<div class="sync-site-nav" role="tablist" aria-label="站点">`,
      `${this.cards.map(card => this.renderSiteNavItem(card)).join('')}`,
      `</div>`,
      `<p class="sync-sidebar-hint">站点随扩展版本内置；登录态是否有效，要真去站点试一次才知道。</p>`,
      `</aside>`,
      `<section class="sync-site-workspace" id="${SITE_SYNC_CONTAINER_ID}" role="tabpanel" data-open-site="${escapeHtml(selectedId ?? '')}">`,
      selectedId ? this.renderSiteWorkspace(selectedId) : `<p class="sync-empty">清单里还没有站点：站点随扩展版本内置，装好后会出现在左侧。</p>`,
      `</section>`,
      `</div>`,
      `<section class="sync-today-block" aria-label="今天">`,
      `<div class="sync-section-label sync-today-label">今天</div>`,
      `<div class="sync-today-grid">${metrics}</div>`,
      `</section>`,
      `<section class="sync-history-block" aria-label="同步记录">`,
      `<div class="sync-section-label sync-history-heading">同步记录${helpIcon('这里只记录跑过的同步、结果与耗时。')}<button type="button" class="sync-history-log-link" data-sync-action="open-sync-logs">查看日志</button></div>`,
      this.renderHistory(),
      `</section>`,
      this.renderExplainCard(),
      `</div>`,
    ].join('');
  }

  private renderSiteNavItem(card: SiteSyncCardModel): string {
    const badge = siteBadge(card);
    const active = card.siteId === this.selectedSiteId;
    return [
      `<button type="button" class="sync-site-nav-item${active ? ' is-active' : ''}" role="tab" aria-selected="${active ? 'true' : 'false'}" aria-controls="${SITE_SYNC_CONTAINER_ID}" data-site-card="${escapeHtml(card.siteId)}" data-sync-action="select-site" data-site="${escapeHtml(card.siteId)}" title="${escapeHtml(card.stateText)}">`,
      `<span class="sync-site-nav-badge" style="background:${badge.bg};color:${badge.fg}">${escapeHtml(badge.letter)}</span>`,
      `<span class="sync-site-nav-body">`,
      `<span class="sync-site-name">${escapeHtml(card.name)}</span>`,
      `<span class="sync-site-nav-state">${escapeHtml(card.stateText)}</span>`,
      `</span>`,
      `<span class="sync-site-nav-chevron" aria-hidden="true">›</span>`,
      `</button>`,
    ].join('');
  }

  private renderMetric(metric: TodayMetricModel): string {
    return [
      `<div class="sync-metric">`,
      `<div class="sync-metric-head">`,
      `<div class="sync-metric-label">${escapeHtml(metric.label)}</div>`,
      helpIcon(metric.noteText),
      `</div>`,
      `<div class="sync-metric-value">${escapeHtml(metric.valueText)}</div>`,
      `<div class="sync-metric-note">${escapeHtml(metric.noteText)}</div>`,
      `</div>`,
    ].join('');
  }

  private renderHistory(): string {
    const rows = buildSyncHistoryRows(this.history, this.model?.now ?? Date.now());
    if (rows.length === 0) {
      return [
        `<div class="sync-history" id="sync-history">`,
        `<div class="sync-history-empty">`,
        `<span class="sync-history-empty-icon" aria-hidden="true">↻</span>`,
        `<span class="sync-history-empty-text"><strong>还没有同步记录</strong><small>跑过一次同步之后，这里会一条一条记下来</small></span>`,
        `</div>`,
        `</div>`,
      ].join('');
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

  private renderExplainCard(): string {
    return [
      `<section class="sync-explain">`,
      `<div class="sync-explain-head">`,
      helpIcon('上云用的是 Jav 助手自己的账号；站点登录态只决定这一站能不能取数据。', 'teal'),
      `<h4 class="sync-explain-title">两种"登录"不是一回事</h4>`,
      `</div>`,
      `<ul class="sync-explain-list">`,
      `<li>上云用的是 Jav 助手自己的账号；每个站点的登录态只决定「这个站点能不能取数据」。某个站点取不到数据时，其它站点照常同步。</li>`,
      `<li>这一页只说本机查得到的事实：有没有存着这一站的登录态、什么时候登记过会话通道。登录态到底还有没有效，要真去站点试一次才知道，那一页在云端管理台。</li>`,
      `<li>浏览器采集的站点不需要把登录态传到云端：数据在你已打开的页面里读取后进入演员库。</li>`,
      `</ul>`,
      `</section>`,
    ].join('');
  }

  /**
   * 右侧站点同步区：站点头 + 这一站能同步什么 + 账号与登录态明细 + 可同步内容 + 底部动作。
   *
   * 行列表继续读 `buildSiteContentRows`，每一行画不画按钮由 `syncRowExecutors` 那张表决定——
   * 没有现成执行者的行不画按钮（连灰的都不画），行尾写一句它在哪儿做。
   */
  private renderSiteWorkspace(siteId: string): string {
    const card = this.cards.find(item => item.siteId === siteId);
    if (!card) return '';
    const model = this.model as SiteSyncModelInput;
    const entry = model.sites.find(item => item.siteId === siteId);
    const canSync = this.deps.actions.canSyncSite(siteId);
    const rows = entry ? buildSiteContentRows(entry, model, { hasSiteSync: canSync }) : [];
    const hint = this.deps.actions.siteActionHint(siteId);
    const badge = siteBadge(card);

    const rowHtml = rows.map(row => {
      const withActorSwitch = row.name === '演员库' && siteId === 'javdb';
      const actorDisabled = withActorSwitch && !this.settingsPanel.form.actorEnabled;
      const syncButton = row.hasOwnSync && canSync
        ? `<button type="button" class="sync-btn sync-btn-secondary" data-sync-action="sync-content" data-site="${escapeHtml(siteId)}" data-row="${escapeHtml(row.name)}"${actorDisabled ? ' title="演员同步未开启：打开本行开关后再点「同步」"' : ''}>同步</button>`
        // 没有「按这一站单独做这一项」的现成流程，就不画按钮：摆一枚灰按钮或一枚派发别件事的按钮，
        // 都是让行名继续骗人。这里改把人话写在行尾（出处：syncRowExecutors.ts）。
        : `<span class="sync-row-handled"${hint ? ` title="${escapeHtml(hint)}"` : ''}>${escapeHtml(row.handledElsewhere)}</span>`;
      const rowControls = withActorSwitch
        ? `<div class="sync-row-controls">${this.settingsPanel.renderActorControls()}${syncButton}</div>`
        : syncButton;
      return [
        `<div class="sync-row" data-row="${escapeHtml(row.name)}"${row.description ? ` title="${escapeHtml(row.description)}"` : ''}>`,
        `<span class="sync-row-name">${escapeHtml(row.name)}</span>`,
        `<span class="sync-row-count">${row.countText === null ? '暂无按站点的计数' : escapeHtml(row.countText)}</span>`,
        rowControls,
        `</div>`,
      ].join('');
    }).join('');

    return [
      `<div class="sync-site-head">`,
      `<span class="sync-site-badge" style="background:${badge.bg};color:${badge.fg}">${escapeHtml(badge.letter)}</span>`,
      `<div class="sync-site-head-main">`,
      `<div class="sync-site-head-title">`,
      `<span class="sync-site-container-name">${escapeHtml(card.name)}</span>`,
      `<span class="sync-pill sync-pill-${card.stateTone}" data-site-state="${escapeHtml(siteId)}">${escapeHtml(card.stateText)}</span>`,
      `</div>`,
      `</div>`,
      `</div>`,
      // 说明句按站点给：与站点级那一枚按钮同一份出处（sitePullHint），渲染层不写死某一站的说法。
      // 没有单独拉取能力时改说"为什么没有"（siteActionHint）：那一刻页面里并没有那一枚按钮，
      // 再讲"这一枚会带回什么"就是一句指向空处的话。
      `<p class="sync-site-container-hint">${escapeHtml(canSync ? this.deps.actions.sitePullHint(siteId) : hint)}</p>`,
      `<div class="sync-site-account" data-site-account="${escapeHtml(siteId)}">`,
      `<div class="sync-site-account-head">`,
      `<span class="sync-site-account-title">站点账号</span>`,
      `<span class="sync-site-account-status" data-active="${card.loginActive ? 'true' : 'false'}"><span class="sync-site-account-dot"></span>${escapeHtml(card.loginStateText)}</span>`,
      `</div>`,
      `<div class="sync-site-account-grid">`,
      `<div><span>账号</span><strong>${escapeHtml(card.accountText)}</strong></div>`,
      `<div><span>邮箱</span><strong>${escapeHtml(card.emailText)}</strong></div>`,
      `<div><span>来源</span><strong>${escapeHtml(card.sourceText)}</strong></div>`,
      `<div><span>登录态</span><strong data-site-login-state="${escapeHtml(siteId)}" data-active="${card.loginActive ? 'true' : 'false'}">${card.loginActive ? '● ' : '○ '}${escapeHtml(card.loginStateText)}</strong></div>`,
      `<div><span>有效期</span><strong>${escapeHtml(card.validUntilText)}</strong></div>`,
      `<div><span>上次同步</span><strong data-site-last-sync="${escapeHtml(siteId)}">${escapeHtml(card.lastSyncText)}</strong></div>`,
      `</div>`,
      `</div>`,
      `<div class="sync-site-rows-title">可同步内容${helpIcon('只有存在单独执行流程的项目才显示「同步」按钮，其它项目在行尾写明在哪里做。')}</div>`,
      `<div class="sync-site-container-rows">${rowHtml}</div>`,
      `<div class="sync-site-container-actions">`,
      `<span class="sync-site-actions-note">登录态没生效时，同步会提示你先去站点登录。</span>`,
      `<button type="button" class="sync-btn sync-btn-secondary" data-sync-action="fetch-session" data-site="${escapeHtml(siteId)}">获取登录态</button>`,
      canSync
        ? `<button type="button" class="sync-btn sync-btn-primary" data-sync-action="sync-site" data-site="${escapeHtml(siteId)}">${escapeHtml(this.deps.actions.sitePullActionLabel(siteId))}</button>`
        // 这一站没有单独拉取能力时，动作条只留「获取登录态」+ 一句淡字说明它为什么没有，
        // 不画一枚灰按钮冒充能力。
        : `<span class="sync-site-container-note"${hint ? ` title="${escapeHtml(hint)}"` : ''}>这一站同步功能暂不可用</span>`,
      `</div>`,
    ].join('');
  }
}
