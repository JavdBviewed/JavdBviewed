/**
 * @file syncSettingsPanel.ts
 * @description 数据同步页「同步设置」弹窗：同步参数渲染 + 草稿状态，存储读写由外部注入
 * @module apps/dashboard/pages/dataSync
 *
 * 原「设置 → 同步设置」页并入数据同步页后的形状：
 * - 页头「同步设置」按钮打开居中弹窗，内含 5 个同步参数（所有站点共用）与保存/取消；
 * - 数据同步地址由程序内置，不在界面提供；
 * - 关闭弹窗只隐藏这一层，底层页面状态与滚动位置保持不变。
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

/** 弹窗与正文宿主 id（深链展开、用例与滚动锁定都按它们找）。 */
export const SYNC_SETTINGS_MODAL_ID = 'sync-settings-modal';
export const SYNC_SETTINGS_BODY_ID = 'sync-settings-body';

export type SyncSettingsFeedbackTone = 'success' | 'error' | 'info';

export type SyncSettingsFeedback = {
  tone: SyncSettingsFeedbackTone;
  text: string;
};

/** 面板用到的外部能力：读缓存、保存。渲染层不直接碰存储。 */
export interface SyncSettingsPanelGateway {
  /** 首次渲染用本地设置即时显示 */
  readForm(): SyncSettingsFormState;
  /** 校验并保存整张表单；返回落盘后的表单（用于回填） */
  saveForm(form: SyncSettingsFormState): Promise<SyncSettingsFormState>;
}

export const SYNC_SETTINGS_PARAM_FIELDS: readonly {
  key: SyncNumericField;
  id: string;
  label: string;
  hint: string;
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
  },
  {
    key: 'actorMaxRetries',
    id: 'actorSyncMaxRetries',
    label: '演员同步最大重试次数',
    hint: '演员数据获取失败时的最大重试次数。',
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
 * 「同步设置」弹窗的状态与渲染。
 * 只持有表单草稿与界面状态，不读存储、不发请求；动作由数据同步页接线调用。
 */
export class SyncSettingsPanel {
  form: SyncSettingsFormState;
  savedForm: SyncSettingsFormState;
  modalOpen = false;
  saving = false;
  status: SyncSettingsFeedback | null = null;

  constructor(readonly gateway: SyncSettingsPanelGateway) {
    const initial = gateway.readForm();
    this.form = { ...initial };
    this.savedForm = { ...initial };
  }

  isBusy(): boolean {
    return this.saving;
  }

  isDirty(): boolean {
    const keys = Object.keys(this.form) as (keyof SyncSettingsFormState)[];
    return keys.some(key => !Object.is(this.form[key], this.savedForm[key]));
  }

  validationErrors(): string[] {
    return validateSyncForm(this.form).errors;
  }

  openModal(): void {
    this.modalOpen = true;
  }

  closeModal(): void {
    this.modalOpen = false;
  }

  updateField(field: keyof SyncSettingsFormState, raw: string): void {
    if (!isNumericField(field)) return;
    this.form = { ...this.form, [field]: parseDraftNumber(raw) };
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

  /** 弹窗打开时返回整块 HTML；关闭时返回空串，页面上不留隐藏的弹窗层。 */
  renderModal(): string {
    if (!this.modalOpen) return '';
    const busy = this.isBusy();
    const stateTone = busy ? 'info' : this.isDirty() ? 'warn' : 'ok';
    const stateText = busy ? '保存中…' : this.isDirty() ? '有未保存的修改' : '已保存';
    const status = this.status;

    return [
      `<div class="sync-settings-modal-overlay" data-sync-settings-modal-overlay>`,
      `<section class="sync-settings-modal" id="${SYNC_SETTINGS_MODAL_ID}" role="dialog" aria-modal="true" aria-labelledby="sync-settings-title" tabindex="-1">`,
      `<div class="sync-settings-modal-head">`,
      `<div class="sync-settings-modal-head-main">`,
      `<div class="sync-settings-title-row">`,
      `<h4 class="sync-settings-title" id="sync-settings-title">同步参数</h4>`,
      `<span class="sync-settings-state" data-sync-settings-state data-tone="${stateTone}">${escapeHtml(stateText)}</span>`,
      `</div>`,
      `<p class="sync-settings-desc">所有站点共用同一套同步参数：请求间隔、批量大小与重试次数。改完点「保存设置」生效。</p>`,
      `</div>`,
      `<button type="button" class="sync-settings-modal-close" data-sync-action="close-sync-settings" aria-label="关闭同步设置">×</button>`,
      `</div>`,
      `<div class="sync-settings-modal-body" id="${SYNC_SETTINGS_BODY_ID}">`,
      `<p class="sync-settings-note">所有站点共用这些设置。数值超出范围或留空时会在输入框下提示错误；校验不通过不会写入已保存的设置。</p>`,
      `<div class="sync-settings-grid">${this.renderParamFields()}</div>`,
      `</div>`,
      `<div class="sync-settings-modal-footer">`,
      `<span class="sync-settings-feedback" id="sync-settings-feedback" role="status" data-tone="${status?.tone ?? ''}"${status ? '' : ' hidden'}>${escapeHtml(status?.text ?? '')}</span>`,
      `<div class="sync-settings-modal-actions">`,
      `<button type="button" class="sync-btn sync-btn-secondary" data-sync-action="close-sync-settings">取消</button>`,
      `<button type="button" class="sync-btn sync-btn-primary" data-sync-action="save-sync-settings"${busy ? ' disabled' : ''}>${this.saving ? '保存中…' : '保存设置'}</button>`,
      `</div>`,
      `</div>`,
      `</section>`,
      `</div>`,
    ].join('');
  }

  private renderParamFields(): string {
    return SYNC_SETTINGS_PARAM_FIELDS.map(field => {
      const rule = SYNC_NUMERIC_FIELD_RULES[field.key];
      const error = getSyncFormFieldError(this.form, field.key);
      const value = Number.isFinite(this.form[field.key]) ? String(this.form[field.key]) : '';
      const errorId = `syncSettingError_${field.key}`;
      return [
        `<label class="sync-settings-field" for="${field.id}">`,
        `<span class="sync-settings-field-label">${escapeHtml(field.label)}</span>`,
        `<input type="number" id="${field.id}" class="sync-settings-input" data-sync-settings-field="${field.key}" value="${escapeHtml(value)}" min="${rule.min}" max="${rule.max}" step="1" inputmode="numeric" aria-invalid="${error ? 'true' : 'false'}" aria-describedby="${errorId}">`,
        `<span class="sync-settings-field-hint">${escapeHtml(field.hint)}</span>`,
        `<span class="sync-settings-field-error" id="${errorId}"${error ? '' : ' hidden'}>${escapeHtml(error ?? '')}</span>`,
        `</label>`,
      ].join('');
    }).join('');
  }
}
