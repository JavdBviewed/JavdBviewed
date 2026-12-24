/**
 * @file syncSettingsPanel.ts
 * @description 数据同步页内嵌的「同步设置」面板：渲染 + 草稿状态，存储读写由外部注入
 * @module apps/dashboard/pages/dataSync
 *
 * 原「设置 → 同步设置」页并入数据同步页后的形状：
 * - 页头「同步设置」按钮展开本卡片并滚动过来；
 * - 卡片内分「高级地址」「高级参数」两个折叠分组，底部是测试功能与保存按钮；
 * - 演员同步开关不在这里，挂在 JavDB 站点工作区的「演员库」行（即时保存）。
 *
 * 表单采用显式保存：输入中的草稿不改存储，校验不过不会覆盖已保存值。
 */
import {
  SYNC_NUMERIC_FIELD_RULES,
  SYNC_NUMERIC_FIELDS,
  getSyncFormFieldError,
  validateSyncForm,
  type SyncNumericField,
  type SyncSettingsFormState,
} from '../settings/sync/syncSettingsModel';
import type { SyncTestResult } from '../settings/sync/syncSettingsActions';

/** 卡片根节点 id（展开/滚动与用例都按它找宿主）。 */
export const SYNC_SETTINGS_CARD_ID = 'sync-settings-card';
export const SYNC_SETTINGS_BODY_ID = 'sync-settings-body';
export const SYNC_SETTINGS_ADDRESSES_ID = 'sync-settings-addresses';
export const SYNC_SETTINGS_PARAMS_ID = 'sync-settings-params';

export type SyncSettingsFeedbackTone = 'success' | 'error' | 'info';

export type SyncSettingsFeedback = {
  tone: SyncSettingsFeedbackTone;
  text: string;
};

export type SyncSettingsGroup = 'addresses' | 'params';

/** 面板用到的外部能力：读缓存、保存、测试。渲染层不直接碰存储与网络。 */
export interface SyncSettingsPanelGateway {
  /** 首次渲染用本地设置即时显示 */
  readForm(): SyncSettingsFormState;
  /** 校验并保存整张表单；返回落盘后的表单（用于回填） */
  saveForm(form: SyncSettingsFormState): Promise<SyncSettingsFormState>;
  /** 演员同步开关即时保存；返回落盘后的真实开关值 */
  saveActorEnabled(enabled: boolean): Promise<boolean>;
  /** 测试演员同步连接 */
  testConnection(url: string): Promise<SyncTestResult>;
  /** 测试演员数据解析 */
  testParsing(): Promise<SyncTestResult>;
}

export const SYNC_SETTINGS_URL_FIELDS: readonly {
  key: 'wantWatchUrl' | 'watchedVideosUrl' | 'actorCollectionUrl';
  id: string;
  label: string;
  hint: string;
  actorOnly?: boolean;
}[] = [
  {
    key: 'wantWatchUrl',
    id: 'dataSyncWantWatchUrl',
    label: '想看列表 URL',
    hint: '想看视频列表的地址，程序会自动加页码参数。',
  },
  {
    key: 'watchedVideosUrl',
    id: 'dataSyncWatchedVideosUrl',
    label: '已看列表 URL',
    hint: '已观看视频列表的地址，程序会自动加页码参数。',
  },
  {
    key: 'actorCollectionUrl',
    id: 'actorSyncCollectionUrl',
    label: '收藏演员 URL',
    hint: '收藏演员列表的地址，程序会自动加页码参数。',
    actorOnly: true,
  },
];

export const SYNC_SETTINGS_NUMERIC_FIELDS: readonly {
  key: SyncNumericField;
  id: string;
  label: string;
  hint: string;
  actorOnly?: boolean;
}[] = [
  {
    key: 'requestInterval',
    id: 'dataSyncRequestInterval',
    label: '请求间隔 (秒)',
    hint: '每次请求之间的间隔时间，建议至少3秒。',
  },
  {
    key: 'batchSize',
    id: 'dataSyncBatchSize',
    label: '批量处理大小',
    hint: '每批处理的视频数量，建议 20-50。',
  },
  {
    key: 'maxRetries',
    id: 'dataSyncMaxRetries',
    label: '最大重试次数',
    hint: '网络请求失败时的最大重试次数。',
  },
  {
    key: 'actorRequestInterval',
    id: 'actorSyncRequestInterval',
    label: '演员同步请求间隔 (秒)',
    hint: '演员详情页请求间隔，建议至少3秒。',
    actorOnly: true,
  },
  {
    key: 'actorMaxRetries',
    id: 'actorSyncMaxRetries',
    label: '演员同步最大重试次数',
    hint: '演员数据获取失败时的最大重试次数。',
    actorOnly: true,
  },
];

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function isNumericField(field: keyof SyncSettingsFormState): field is SyncNumericField {
  return (SYNC_NUMERIC_FIELDS as readonly string[]).includes(field);
}

/** 输入中的数值草稿：留空/非数字保留为 NaN，校验时判失败，绝不写回存储。 */
function parseDraftNumber(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed) return Number.NaN;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

/**
 * 「同步设置」面板的状态与渲染。
 * 只持有表单草稿与界面状态，不读存储、不发请求；动作由数据同步页接线调用。
 */
export class SyncSettingsPanel {
  form: SyncSettingsFormState;
  savedForm: SyncSettingsFormState;
  expanded = false;
  addressesOpen = false;
  paramsOpen = false;
  saving = false;
  actorSaving = false;
  actorFeedback: SyncSettingsFeedback | null = null;
  status: SyncSettingsFeedback | null = null;
  testResult: SyncTestResult | null = null;
  testing: 'connection' | 'parsing' | null = null;

  constructor(readonly gateway: SyncSettingsPanelGateway) {
    const initial = gateway.readForm();
    this.form = { ...initial };
    this.savedForm = { ...initial };
  }

  isBusy(): boolean {
    return this.saving || this.actorSaving;
  }

  isDirty(): boolean {
    const keys = Object.keys(this.form) as (keyof SyncSettingsFormState)[];
    return keys.some(key => !Object.is(this.form[key], this.savedForm[key]));
  }

  validationErrors(): string[] {
    return validateSyncForm(this.form).errors;
  }

  setExpanded(expanded: boolean): void {
    if (this.expanded === expanded) return;
    this.expanded = expanded;
  }

  toggleExpanded(): void {
    this.expanded = !this.expanded;
  }

  toggleGroup(group: SyncSettingsGroup): boolean {
    if (group === 'addresses') {
      this.addressesOpen = !this.addressesOpen;
      return this.addressesOpen;
    }
    this.paramsOpen = !this.paramsOpen;
    return this.paramsOpen;
  }

  updateField(field: keyof SyncSettingsFormState, raw: string): void {
    if (field === 'actorEnabled') return;
    const nextValue = isNumericField(field) ? parseDraftNumber(raw) : raw;
    this.form = { ...this.form, [field]: nextValue } as SyncSettingsFormState;
    this.status = null;
  }

  markSaving(): void {
    this.saving = true;
    this.status = { tone: 'info', text: '正在保存…' };
  }

  markSaved(form: SyncSettingsFormState): void {
    this.saving = false;
    this.form = { ...form };
    this.savedForm = { ...form };
    this.status = { tone: 'success', text: '设置已保存' };
  }

  markSaveFailed(message: string): void {
    this.saving = false;
    this.status = { tone: 'error', text: `保存失败：${message}` };
  }

  markActorSaving(enabled: boolean): void {
    this.actorSaving = true;
    this.form = { ...this.form, actorEnabled: enabled };
    this.actorFeedback = { tone: 'info', text: '保存中…' };
  }

  markActorSaved(actualEnabled: boolean): void {
    this.actorSaving = false;
    this.form = { ...this.form, actorEnabled: actualEnabled };
    this.savedForm = { ...this.savedForm, actorEnabled: actualEnabled };
    this.actorFeedback = {
      tone: 'success',
      text: actualEnabled ? '已开启，已保存' : '已关闭，已保存',
    };
  }

  markActorSaveFailed(previousEnabled: boolean, message: string): void {
    this.actorSaving = false;
    this.form = { ...this.form, actorEnabled: previousEnabled };
    this.actorFeedback = { tone: 'error', text: `保存失败：${message}` };
  }

  markTesting(kind: 'connection' | 'parsing'): void {
    this.testing = kind;
    this.testResult = null;
  }

  markTestResult(result: SyncTestResult): void {
    this.testing = null;
    this.testResult = result;
  }

  /** 页面上「同步设置」卡片的整块 HTML（放在登录说明卡之后）。 */
  renderCard(): string {
    const actorOff = !this.form.actorEnabled;
    const busy = this.isBusy();
    const stateTone = busy ? 'info' : this.isDirty() ? 'warn' : 'ok';
    const stateText = busy ? '保存中…' : this.isDirty() ? '有未保存的修改' : '已保存';
    const status = this.status;

    return [
      `<section class="sync-settings" id="${SYNC_SETTINGS_CARD_ID}" aria-labelledby="sync-settings-title">`,
      `<div class="sync-settings-head">`,
      `<div class="sync-settings-head-main">`,
      `<div class="sync-settings-title-row">`,
      `<h4 class="sync-settings-title" id="sync-settings-title">同步设置</h4>`,
      `<span class="sync-settings-state" data-sync-settings-state data-tone="${stateTone}">${escapeHtml(stateText)}</span>`,
      `</div>`,
      `<p class="sync-settings-desc">配置 JavDB 的观看记录、想看列表和演员数据同步。改完点「保存设置」生效；JavDB「演员库」一行的演员同步开关是即时保存的。</p>`,
      `</div>`,
      `<button type="button" class="sync-btn sync-btn-secondary sync-settings-toggle" data-sync-action="toggle-sync-settings" aria-expanded="${this.expanded ? 'true' : 'false'}" aria-controls="${SYNC_SETTINGS_BODY_ID}">${this.expanded ? '收起' : '展开'}</button>`,
      `</div>`,
      `<div class="sync-settings-body" id="${SYNC_SETTINGS_BODY_ID}"${this.expanded ? '' : ' hidden'}>`,
      this.renderAddressesGroup(actorOff),
      this.renderParamsGroup(actorOff),
      this.renderTests(actorOff),
      `<div class="sync-settings-footer">`,
      `<span class="sync-settings-feedback" id="sync-settings-feedback" role="status" data-tone="${status?.tone ?? ''}"${status ? '' : ' hidden'}>${escapeHtml(status?.text ?? '')}</span>`,
      `<button type="button" class="sync-btn sync-btn-primary" data-sync-action="save-sync-settings"${busy ? ' disabled' : ''}>${this.saving ? '保存中…' : '保存设置'}</button>`,
      `</div>`,
      `</div>`,
      `</section>`,
    ].join('');
  }

  /** JavDB 站点工作区「演员库」行里的开关与即时保存反馈。 */
  renderActorControls(): string {
    const enabled = this.form.actorEnabled;
    const disabled = this.saving || this.actorSaving;
    const feedback = this.actorFeedback;
    return [
      `<label class="c-switch sync-row-switch" for="actorSyncEnabled" title="开启后，点右侧「同步」会从 JavDB 收藏演员页取回演员数据">`,
      `<input type="checkbox" id="actorSyncEnabled" class="c-switch__input" data-sync-settings-toggle="actorEnabled"${enabled ? ' checked' : ''}${disabled ? ' disabled' : ''}>`,
      `<span class="c-switch__label sync-row-switch-label">演员同步</span>`,
      `</label>`,
      feedback
        ? `<span class="sync-row-switch-feedback" data-actor-sync-feedback role="status" data-tone="${feedback.tone}">${escapeHtml(feedback.text)}</span>`
        : '',
    ].join('');
  }

  private renderAddressesGroup(actorOff: boolean): string {
    const fields = SYNC_SETTINGS_URL_FIELDS.map(field => {
      const disabled = field.actorOnly === true && actorOff;
      const value = this.form[field.key];
      const hint = disabled
        ? `${field.hint} 演员同步未开启：先在 JavDB 的「演员库」一行打开开关。`
        : field.hint;
      return [
        `<label class="sync-settings-field" for="${field.id}">`,
        `<span class="sync-settings-field-label">${escapeHtml(field.label)}</span>`,
        `<input type="url" id="${field.id}" class="sync-settings-input" data-sync-settings-field="${field.key}" value="${escapeHtml(value)}" autocomplete="off" spellcheck="false"${disabled ? ' disabled' : ''}>`,
        `<span class="sync-settings-field-hint">${escapeHtml(hint)}</span>`,
        `</label>`,
      ].join('');
    }).join('');

    return [
      `<div class="sync-settings-group">`,
      `<button type="button" class="sync-settings-group-head" data-sync-settings-group="addresses" aria-expanded="${this.addressesOpen ? 'true' : 'false'}" aria-controls="${SYNC_SETTINGS_ADDRESSES_ID}">`,
      `<span class="sync-settings-group-title">高级地址</span>`,
      `<span class="sync-settings-group-hint">默认由站点适配自动获取，通常无需修改；默认地址取不到数据时再手工覆盖</span>`,
      `<span class="sync-settings-group-chevron" aria-hidden="true">›</span>`,
      `</button>`,
      `<div class="sync-settings-group-body" id="${SYNC_SETTINGS_ADDRESSES_ID}"${this.addressesOpen ? '' : ' hidden'}>`,
      `<p class="sync-settings-group-note">以下地址默认自动获取，通常无需修改。只有默认地址打不开或取不到数据时才需要手工填写；程序会自动在地址后加页码。</p>`,
      fields,
      `</div>`,
      `</div>`,
    ].join('');
  }

  private renderParamsGroup(actorOff: boolean): string {
    const fields = SYNC_SETTINGS_NUMERIC_FIELDS.map(field => {
      const rule = SYNC_NUMERIC_FIELD_RULES[field.key];
      const disabled = field.actorOnly === true && actorOff;
      const error = getSyncFormFieldError(this.form, field.key);
      const value = Number.isFinite(this.form[field.key]) ? String(this.form[field.key]) : '';
      const hint = disabled
        ? `${field.hint} 演员同步未开启：先在 JavDB 的「演员库」一行打开开关。`
        : field.hint;
      const errorId = `syncSettingError_${field.key}`;
      return [
        `<label class="sync-settings-field" for="${field.id}">`,
        `<span class="sync-settings-field-label">${escapeHtml(field.label)}</span>`,
        `<input type="number" id="${field.id}" class="sync-settings-input" data-sync-settings-field="${field.key}" value="${escapeHtml(value)}" min="${rule.min}" max="${rule.max}" step="1" inputmode="numeric" aria-invalid="${error ? 'true' : 'false'}" aria-describedby="${errorId}"${disabled ? ' disabled' : ''}>`,
        `<span class="sync-settings-field-hint">${escapeHtml(hint)}</span>`,
        `<span class="sync-settings-field-error" id="${errorId}"${error ? '' : ' hidden'}>${escapeHtml(error ?? '')}</span>`,
        `</label>`,
      ].join('');
    }).join('');

    return [
      `<div class="sync-settings-group">`,
      `<button type="button" class="sync-settings-group-head" data-sync-settings-group="params" aria-expanded="${this.paramsOpen ? 'true' : 'false'}" aria-controls="${SYNC_SETTINGS_PARAMS_ID}">`,
      `<span class="sync-settings-group-title">高级参数</span>`,
      `<span class="sync-settings-group-hint">请求间隔、批量大小与重试次数；默认值即可满足大多数情况</span>`,
      `<span class="sync-settings-group-chevron" aria-hidden="true">›</span>`,
      `</button>`,
      `<div class="sync-settings-group-body" id="${SYNC_SETTINGS_PARAMS_ID}"${this.paramsOpen ? '' : ' hidden'}>`,
      `<p class="sync-settings-group-note">数值超出范围或留空时会在输入框下提示错误；校验不通过不会写入已保存的设置。</p>`,
      `<div class="sync-settings-grid">${fields}</div>`,
      `</div>`,
      `</div>`,
    ].join('');
  }

  private renderTests(actorOff: boolean): string {
    const testing = this.testing;
    const result = this.testResult;
    const disabled = actorOff || testing !== null;
    const hint = actorOff
      ? '演员同步未开启：先在 JavDB 的「演员库」一行打开开关，再来测试。'
      : '测试当前填写的收藏演员地址能否访问，以及演员数据解析是否可用。';
    return [
      `<div class="sync-settings-tests">`,
      `<div class="sync-settings-tests-head">`,
      `<span class="sync-settings-tests-title">测试功能</span>`,
      `<span class="sync-settings-tests-hint">${escapeHtml(hint)}</span>`,
      `</div>`,
      `<div class="sync-settings-tests-actions">`,
      `<button type="button" class="sync-btn sync-btn-secondary" id="testActorSyncConnection" data-sync-action="test-actor-connection"${disabled ? ' disabled' : ''}>${testing === 'connection' ? '测试中…' : '测试演员同步连接'}</button>`,
      `<button type="button" class="sync-btn sync-btn-secondary" id="testActorSyncParsing" data-sync-action="test-actor-parsing"${disabled ? ' disabled' : ''}>${testing === 'parsing' ? '测试中…' : '测试演员数据解析'}</button>`,
      `</div>`,
      `<p class="sync-settings-test-result" id="actorSyncTestResults" role="status" data-tone="${result?.tone ?? ''}"${result ? '' : ' hidden'}>${escapeHtml(result?.message ?? '')}</p>`,
      `</div>`,
    ].join('');
  }
}
