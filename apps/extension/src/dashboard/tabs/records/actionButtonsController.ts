import type { VideoRecord } from '../../../types';

export type RecordsActionButtonHandler = (record: VideoRecord, button: HTMLButtonElement) => void | Promise<void>;

/** 行内五个动作的名字（能力表与置灰说明都按这个键说话）。 */
export type RecordsActionButtonKind = 'favorite' | 'edit' | 'refresh' | 'delete' | 'addToList';

/**
 * 一行的动作能力。缺省（不传）= 旧库行：五个动作都可点、都走旧库写路径。
 */
export interface RecordsActionButtonCapability {
  /** 这个动作在这一行做不到 → 按钮置灰，值就是悬停里那句原因（不摆点了没反应的假按钮）。 */
  disabledReasons?: Readonly<Partial<Record<RecordsActionButtonKind, string>>>;
  /** 这个动作的写路径由行外面接（站点行走站点写通道）→ 这里渲染按钮但不绑旧库 handler。 */
  hostWired?: readonly RecordsActionButtonKind[];
}

export interface CreateRecordsActionButtonsOptions {
  record: VideoRecord;
  onToggleFavorite: RecordsActionButtonHandler;
  onEdit: RecordsActionButtonHandler;
  onRefresh: RecordsActionButtonHandler;
  onDelete: RecordsActionButtonHandler;
  onOpenListPicker: RecordsActionButtonHandler;
  /** 缺省 = 旧库行；站点行走这份能力表（见 siteRecordsModel.siteRowActionCapability）。 */
  capability?: RecordsActionButtonCapability;
}

interface RecordsActionButtonDefinition {
  kind: RecordsActionButtonKind;
  className: string;
  title: string;
  html: string;
  dataRecordId?: string;
  onClick: RecordsActionButtonHandler;
}

function createRecordsActionButton(
  record: VideoRecord,
  definition: RecordsActionButtonDefinition,
  capability?: RecordsActionButtonCapability,
): HTMLButtonElement {
  const button = document.createElement('button');
  button.className = definition.className;
  button.innerHTML = definition.html;
  button.title = definition.title;

  if (definition.dataRecordId) {
    button.setAttribute('data-record-id', definition.dataRecordId);
  }

  const disabledReason = capability?.disabledReasons?.[definition.kind];
  if (disabledReason) {
    // 做不到的动作照实置灰，悬停说清为什么——与演员卡片那个同步按钮同一口径（actors/cardViewModel.ts）。
    button.disabled = true;
    button.title = disabledReason;
    button.setAttribute('aria-disabled', 'true');
    return button;
  }

  if (capability?.hostWired?.includes(definition.kind)) {
    // 按钮照原样出现，写路径由行外接线；这里绑旧库动作会把站点记录误写进本机记录里。
    return button;
  }

  button.addEventListener('click', (event) => {
    event.stopPropagation();
    void definition.onClick(record, button);
  });

  return button;
}

export function createRecordsActionButtons(options: CreateRecordsActionButtonsOptions): HTMLDivElement {
  const { record } = options;
  const container = document.createElement('div');
  container.className = 'action-buttons-container';

  const favoriteIconStyle = record.isFavorite ? 'fas' : 'far';
  const definitions: RecordsActionButtonDefinition[] = [
    {
      kind: 'favorite',
      className: `action-button favorite-button${record.isFavorite ? ' favorited' : ''}`,
      html: `<i class="${favoriteIconStyle} fa-heart"></i>`,
      title: record.isFavorite ? '取消收藏' : '添加到收藏',
      onClick: options.onToggleFavorite,
    },
    {
      kind: 'edit',
      className: 'action-button edit-button',
      html: '<i class="fas fa-edit"></i>',
      title: '编辑记录',
      onClick: options.onEdit,
    },
    {
      kind: 'refresh',
      className: 'action-button sync-button',
      html: '<i class="fas fa-sync-alt"></i>',
      title: '刷新源数据',
      onClick: options.onRefresh,
    },
    {
      kind: 'delete',
      className: 'action-button delete-button',
      html: '<i class="fas fa-trash"></i>',
      title: '删除记录',
      onClick: options.onDelete,
    },
    {
      kind: 'addToList',
      className: 'action-button add-to-list-btn',
      html: '<i class="fas fa-list-ul"></i>',
      title: '添加到清单',
      dataRecordId: record.id,
      onClick: options.onOpenListPicker,
    },
  ];

  definitions.forEach((definition) => {
    container.appendChild(createRecordsActionButton(record, definition, options.capability));
  });

  return container;
}
