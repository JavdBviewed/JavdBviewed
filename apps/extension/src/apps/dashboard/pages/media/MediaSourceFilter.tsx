/**
 * @file MediaSourceFilter.tsx
 * @description 媒体库工具条的「来源」多选控件：点按钮展开面板逐项勾选，命中任一来源即展示
 * @module apps/dashboard/pages/media
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  formatMediaSourceSelectionLabel,
  MEDIA_SOURCE_ALL_LABEL,
  mediaSourceSelectionCoversAll,
  normalizeMediaSourceSelection,
  type MediaSourceChannel,
  type MediaSourceSelection,
} from './mediaBrowseModel';

export type MediaSourceFilterProps = {
  /** 已登记的可选来源（各 Emby / Jellyfin 服务器与 115 片库）。 */
  channels: MediaSourceChannel[];
  /** 当前勾选的来源；空列表 = 没有做来源筛选。 */
  selection: MediaSourceSelection;
  onSelectionChange: (next: MediaSourceSelection) => void;
};

/**
 * 「来源」多选下拉：面板里每项一个勾选框，带全选与清空。
 * 未勾选与逐个勾满都显示「全部来源」，但面板里的勾选状态能把两者区分开。
 */
export function MediaSourceFilter({
  channels,
  selection,
  onSelectionChange,
}: MediaSourceFilterProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const picked = useMemo(
    () => normalizeMediaSourceSelection(selection, channels),
    [selection, channels],
  );
  const coversAll = mediaSourceSelectionCoversAll(picked, channels);
  const buttonLabel = formatMediaSourceSelectionLabel(picked, channels);
  // 面板顶部的计数只在打开时读一次，用来区分「没做筛选」和「逐个全勾上」。
  const headMeta = picked.length === 0
    ? '未筛选'
    : `已选 ${picked.length} / ${channels.length}`;

  // 点面板外面或按 Esc 收起，沿用详情页播放来源菜单那一套做法，不额外加遮罩层。
  useEffect(() => {
    if (!open) return undefined;
    const closeOnOutsidePointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', closeOnOutsidePointerDown);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsidePointerDown);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [open]);

  const toggleSource = (id: string) => {
    const next = new Set(picked);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onSelectionChange(normalizeMediaSourceSelection(Array.from(next), channels));
  };

  return (
    <div className="ml-select-wrap ml-source-wrap" ref={rootRef}>
      <span className="ml-select-label">来源</span>
      <button
        type="button"
        className="ml-select ml-source-trigger"
        aria-label="来源筛选"
        aria-haspopup="true"
        aria-expanded={open}
        data-media-filter={picked.length > 0 ? picked.join('+') : 'all'}
        data-media-source-open={open ? '1' : '0'}
        title={buttonLabel}
        onClick={() => setOpen((current) => !current)}
      >
        {buttonLabel}
      </button>
      {open ? (
        <div className="ml-source-panel" role="group" aria-label="选择来源">
          <div className="ml-source-panel-head">
            <span>选择来源</span>
            <span className="ml-source-panel-meta">{headMeta}</span>
          </div>
          <div className="ml-source-panel-list">
            <label className="ml-source-option">
              <input
                type="checkbox"
                checked={picked.length === 0}
                data-media-source-option="all"
                onChange={() => onSelectionChange([])}
              />
              <span>{MEDIA_SOURCE_ALL_LABEL}</span>
            </label>
            {channels.map((channel) => (
              <label key={channel.id} className="ml-source-option">
                <input
                  type="checkbox"
                  checked={picked.includes(channel.id)}
                  data-media-source-option={channel.id}
                  onChange={() => toggleSource(channel.id)}
                />
                <span>{channel.label}</span>
              </label>
            ))}
            {channels.length === 0 ? (
              <p className="ml-source-panel-empty">
                还没有可筛选的来源，先到设置里添加 Emby / Jellyfin 或 115 片库。
              </p>
            ) : null}
          </div>
          <div className="ml-source-panel-foot">
            <button
              type="button"
              className="ml-source-panel-btn"
              disabled={channels.length === 0 || coversAll}
              onClick={() => onSelectionChange(channels.map((channel) => channel.id))}
            >
              全选
            </button>
            <button
              type="button"
              className="ml-source-panel-btn"
              disabled={picked.length === 0}
              onClick={() => onSelectionChange([])}
            >
              清空
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
