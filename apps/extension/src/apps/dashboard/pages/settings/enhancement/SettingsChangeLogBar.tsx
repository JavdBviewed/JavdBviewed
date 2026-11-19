/**
 * @file SettingsChangeLogBar.tsx
 * @description V4 底栏「最近变更」条：展示环形日志最近 N 条 + 清空（两步式确认）。
 *              数据源 settingsChangeLog（chrome.storage.local: settings_change_log_v1，本机版，跨端同步仅类型预留）。
 * @module apps/dashboard/pages/settings/enhancement
 */
import { useState } from 'react';
import type { SettingsChangeEntry } from './settingsChangeLog';

function formatEntryTime(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatValue(value: unknown): string {
  if (value === null) return '空';
  if (typeof value === 'boolean') return value ? '开' : '关';
  if (typeof value === 'string') return value.length > 12 ? `${value.slice(0, 12)}…` : value;
  if (Array.isArray(value)) return `${value.length} 项`;
  return String(value);
}

type ChangeLogBarProps = {
  entries: SettingsChangeEntry[];
  onClear: () => void;
};

export function SettingsChangeLogBar({ entries, onClear }: ChangeLogBarProps) {
  const [confirming, setConfirming] = useState(false);

  return (
    <footer className="enh-v4-changelog" data-enh-v4="changelog">
      <span className="enh-v4-changelog-label">最近变更</span>
      <span className="enh-v4-changelog-list" data-enh-changelog-list="1">
        {entries.length === 0 ? (
          <span className="enh-v4-changelog-empty">暂无变更记录</span>
        ) : (
          entries.slice(0, 5).map((entry, index) => (
            <span
              className="enh-v4-changelog-item"
              data-enh-changelog-item={index}
              key={`${entry.ts}-${entry.field}-${index}`}
              title={`${entry.cardId || '未归类'} · ${entry.field}`}
            >
              <span className="enh-v4-changelog-time">{formatEntryTime(entry.ts)}</span>
              <span className="enh-v4-changelog-card">{entry.cardId || '未归类'}</span>
              <span className="enh-v4-changelog-diff">
                {formatValue(entry.from)} → {formatValue(entry.to)}
              </span>
            </span>
          ))
        )}
      </span>
      <button
        type="button"
        className={`enh-v4-changelog-clear${confirming ? ' is-confirming' : ''}`}
        data-enh-changelog-clear={confirming ? 'confirm' : 'idle'}
        disabled={entries.length === 0}
        onClick={() => {
          if (confirming) {
            setConfirming(false);
            onClear();
          } else {
            setConfirming(true);
            window.setTimeout(() => setConfirming(false), 4000);
          }
        }}
      >
        {confirming ? '确认清空' : '清空'}
      </button>
    </footer>
  );
}
