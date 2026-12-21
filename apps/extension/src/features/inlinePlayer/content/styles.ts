/**
 * @file styles.ts
 * @description 页内播放入口与弹层样式（javbuddy 融合定稿 · 页内播放：入口 / 1120 弹层 / 源列表 / 三态）
 * @module features/inlinePlayer
 */

export const INLINE_PLAYER_STYLE_ID = 'jdb-inline-player-style';

export const INLINE_PLAYER_CSS = `
.jdb-ip-entry {
  position: absolute;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  border: 0;
  padding: 0 10px;
  cursor: pointer;
  font-family: inherit;
  line-height: 1;
  color: #ffffff;
  background: #0ea5e9;
  border-radius: 999px;
  transition: background 0.15s ease, color 0.15s ease;
  z-index: 60;
}
.jdb-ip-entry:hover { background: #0284c7; }
.jdb-ip-entry--list { left: 8px; bottom: 8px; height: 25px; font-size: 11.5px; font-weight: 600; border-radius: 999px; }
.jdb-ip-entry--detail { position: static; width: auto; height: 32px; padding: 0 12px; border-radius: 8px; font-size: 13px; font-weight: 700; gap: 6px; }
.jdb-ip-entry--playing { background: #0f172a; border: 1px solid #ffffff; }
.jdb-ip-entry--disabled,
.jdb-ip-entry--disabled:hover { background: #e2e8f0; color: #94a3b8; cursor: not-allowed; }
.jdb-ip-entry__icon { display: inline-flex; width: 11px; height: 11px; flex-shrink: 0; }
.jdb-ip-entry--detail .jdb-ip-entry__icon { width: 13px; height: 13px; }
.jdb-ip-entry__icon svg { width: 100%; height: 100%; display: block; }
.jdb-ip-hovering .preview-overlay,
.jdb-ip-hovering .x-preview-overlay { opacity: 0 !important; pointer-events: none !important; }

.jdb-ip-source-count {
  position: absolute;
  top: 8px;
  right: 8px;
  z-index: 60;
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.92);
  color: #0277bd;
  font-size: 10px;
  font-weight: 700;
  line-height: 1.5;
  pointer-events: none;
}
.jdb-ip-detail-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin: 8px 0; }
.jdb-ip-pot-btn {
  height: 32px;
  padding: 0 12px;
  border: 1px solid #0f172a1f;
  border-radius: 8px;
  background: #ffffff;
  color: #0277bd;
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.jdb-ip-pot-btn:hover { background: #f0f9ff; }
.jdb-ip-pot-btn:disabled { opacity: 0.5; cursor: not-allowed; }
.jdb-ip-entry-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 3px 9px;
  border-radius: 999px;
  background: #dcfce7;
  color: #166534;
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1.5;
  white-space: nowrap;
  flex-shrink: 0;
  width: auto;
  height: auto;
}

.jdb-ip-overlay {
  position: fixed;
  inset: 0;
  z-index: 2147483640;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  box-sizing: border-box;
  background: rgba(15, 23, 42, 0.85);
}
.jdb-ip-panel {
  --ip-bg: #ffffff;
  --ip-text: #1f2937;
  --ip-muted: #64748b;
  --ip-border: #0f172a1f;
  --ip-surface: #eef2f7;
  --ip-blue: #0277bd;
  --ip-accent: #0ea5e9;
  width: min(1120px, calc(100vw - 32px));
  max-height: calc(100vh - 32px);
  overflow: auto;
  border: 1px solid var(--ip-border);
  border-radius: 14px;
  background: var(--ip-bg);
  color: var(--ip-text);
  box-shadow: 0 24px 80px rgba(0, 0, 0, 0.55);
  position: relative;
}
html[data-theme="dark"] .jdb-ip-panel {
  --ip-bg: #1f2937;
  --ip-text: #e5e7eb;
  --ip-muted: #9ca3af;
  --ip-border: rgba(148, 163, 184, 0.22);
  --ip-surface: rgba(148, 163, 184, 0.12);
  --ip-blue: #bae6fd;
}
.jdb-ip-shell { display: flex; flex-direction: column; background: var(--ip-bg); }
.jdb-ip-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  height: 52px;
  padding: 0 16px;
  border-bottom: 1px solid var(--ip-border);
  box-sizing: border-box;
}
.jdb-ip-header-left { display: flex; align-items: center; gap: 10px; min-width: 0; }
.jdb-ip-header-right { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
.jdb-ip-code { color: var(--ip-text); font-size: 14px; font-weight: 700; line-height: 1.5; white-space: nowrap; }
.jdb-ip-title { color: var(--ip-muted); font-size: 12px; line-height: 1.5; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.jdb-ip-pot {
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--ip-border);
  border-radius: 8px;
  background: var(--ip-bg);
  color: var(--ip-blue);
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  line-height: 26px;
  cursor: pointer;
}
.jdb-ip-pot:hover { background: var(--ip-surface); }
.jdb-ip-close {
  width: 30px;
  height: 30px;
  border: 0;
  border-radius: 8px;
  background: var(--ip-surface);
  color: var(--ip-muted);
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
}
.jdb-ip-toast { padding: 6px 16px; color: var(--ip-blue); background: var(--ip-surface); font-size: 12px; }
.jdb-ip-body { display: flex; flex-direction: column; }
.jdb-ip-player-wrap { width: 100%; height: 520px; background: #0b0f14; }
.jdb-ip-player-wrap .ui-media-player { height: 520px; }
.jdb-ip-player-wrap .ui-media-player__close-fab { display: none; }

.jdb-ip-sources { display: flex; flex-direction: column; gap: 8px; padding: 12px 16px 16px; box-sizing: border-box; }
.jdb-ip-sources-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.jdb-ip-sources-title { color: var(--ip-text); font-size: 13px; font-weight: 700; line-height: 1.5; }
.jdb-ip-sources-hint { color: var(--ip-muted); font-size: 11.5px; line-height: 1.5; }
.jdb-ip-source {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 44px;
  padding: 0 12px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: var(--ip-surface);
  box-sizing: border-box;
  cursor: pointer;
}
.jdb-ip-source:focus-visible { outline: 2px solid var(--ip-accent); outline-offset: 1px; }
.jdb-ip-source.is-active { border: 1.5px solid var(--ip-accent); background: #f0f9ff; }
html[data-theme="dark"] .jdb-ip-source.is-active { background: rgba(14, 165, 233, 0.14); }
.jdb-ip-source-dot { width: 14px; height: 14px; border-radius: 999px; border: 1.5px solid #94a3b8; background: transparent; flex-shrink: 0; box-sizing: border-box; }
.jdb-ip-source.is-active .jdb-ip-source-dot { border-color: #0ea5e9; background: #0ea5e9; }
.jdb-ip-source-badge { display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 22px; border-radius: 6px; background: #ffffff; color: #0277bd; font-size: 10px; flex-shrink: 0; }
.jdb-ip-source-name { color: var(--ip-text); font-size: 12.5px; font-weight: 600; line-height: 1.5; white-space: nowrap; }
.jdb-ip-source-sub { color: var(--ip-muted); font-size: 11.5px; line-height: 1.5; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.jdb-ip-source-spacer { flex: 1; min-width: 0; }
.jdb-ip-source-status { display: inline-flex; align-items: center; padding: 2px 8px; border-radius: 999px; font-size: 10.5px; font-weight: 600; line-height: 1.5; white-space: nowrap; background: #fef3c7; color: #92400e; }
.jdb-ip-source-status--active { background: #e1f5fe; color: #0277bd; }
.jdb-ip-source-status--ok { background: #dcfce7; color: #166534; }
.jdb-ip-source-status--fail { background: #fee2e2; color: #991b1b; }
.jdb-ip-source-select {
  flex-shrink: 0;
  padding: 4px 8px;
  border: 1px solid var(--ip-border);
  border-radius: 6px;
  background: transparent;
  color: var(--ip-blue);
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 600;
  line-height: 1.4;
  cursor: pointer;
}
.jdb-ip-sources-note { color: var(--ip-muted); font-size: 11.5px; line-height: 1.5; }

.jdb-ip-state { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; min-height: 360px; padding: 40px 24px; text-align: center; box-sizing: border-box; }
.jdb-ip-state-title { color: var(--ip-text); font-size: 13px; font-weight: 700; line-height: 1.5; }
.jdb-ip-state-diag { max-width: 720px; color: var(--ip-muted); font-size: 12px; line-height: 1.5; word-break: break-all; }
.jdb-ip-state-hint { max-width: 720px; padding: 8px 12px; border-radius: 8px; background: #fef3c7; color: #92400e; font-size: 11.5px; line-height: 1.7; }
.jdb-ip-progress { width: min(330px, 100%); height: 4px; border-radius: 2px; background: #e5e7eb; overflow: hidden; }
.jdb-ip-progress span { display: block; width: 110px; height: 4px; border-radius: 2px; background: var(--ip-accent); animation: jdb-ip-indeterminate 1.2s ease-in-out infinite alternate; }
@keyframes jdb-ip-indeterminate { from { transform: translateX(-30%); } to { transform: translateX(230%); } }
.jdb-ip-pills { display: flex; align-items: center; justify-content: center; gap: 8px; flex-wrap: wrap; }
.jdb-ip-pill { display: inline-flex; align-items: center; padding: 2px 9px; border-radius: 999px; font-size: 10.5px; font-weight: 600; line-height: 1.5; background: #fef3c7; color: #92400e; }
.jdb-ip-pill--ok { background: #dcfce7; color: #166534; }
.jdb-ip-pill--fail { background: #fee2e2; color: #991b1b; }
.jdb-ip-actions { display: flex; gap: 8px; flex-wrap: wrap; justify-content: center; margin-top: 4px; }
.jdb-ip-btn {
  height: 30px;
  padding: 0 12px;
  border: 1px solid var(--ip-border);
  border-radius: 8px;
  background: var(--ip-bg);
  color: var(--ip-blue);
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  line-height: 28px;
  cursor: pointer;
}
.jdb-ip-btn:hover:not(:disabled) { background: var(--ip-surface); }
.jdb-ip-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.jdb-ip-btn-next, .jdb-ip-btn-pot { background: #0ea5e9; color: #ffffff; border-color: #0ea5e9; }
.jdb-ip-btn-next:hover:not(:disabled), .jdb-ip-btn-pot:hover:not(:disabled) { background: #0284c7; }
`;
