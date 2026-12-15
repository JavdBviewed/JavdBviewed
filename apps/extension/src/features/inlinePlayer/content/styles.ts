/**
 * @file styles.ts
 * @description 页内播放入口胶囊与弹层样式（按设计稿「页内播放 · 入口设计」：列表 56×25 / 详情 148×44）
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
  padding: 0;
  cursor: pointer;
  font-family: inherit;
  line-height: 1;
  color: #fff;
  background: #0F172ACC;
  backdrop-filter: blur(4px);
  transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease;
  z-index: 60;
}
.jdb-ip-entry:hover {
  background: #3B82F6;
  color: #fff;
}
.jdb-ip-entry--list {
  left: 8px;
  bottom: 8px;
  width: 56px;
  height: 25px;
  border-radius: 6px;
  font-size: 12px;
}
.jdb-ip-entry--detail {
  right: 16px;
  bottom: 16px;
  width: 148px;
  height: 44px;
  border-radius: 22px;
  font-size: 14px;
  background: #00000059;
}
.jdb-ip-entry--detail:hover {
  background: #3B82F6;
}
.jdb-ip-entry--playing {
  background: #0F172A99;
  border: 1px solid #FFFFFF;
}
.jdb-ip-entry--detail.jdb-ip-entry--playing {
  background: #00000040;
  border: 1px solid #FFFFFFB3;
}
.jdb-ip-entry--disabled,
.jdb-ip-entry--disabled:hover {
  background: #E2E8F0;
  color: #94A3B8;
  cursor: not-allowed;
}
.jdb-ip-entry__icon {
  display: inline-flex;
  width: 12px;
  height: 12px;
  flex-shrink: 0;
}
.jdb-ip-entry--detail .jdb-ip-entry__icon {
  width: 19px;
  height: 19px;
}
.jdb-ip-entry__icon svg {
  width: 100%;
  height: 100%;
  display: block;
}
/* 入口悬停时压住列表悬停预览层，指针事件归入口 */
.jdb-ip-hovering .preview-overlay,
.jdb-ip-hovering .x-preview-overlay {
  opacity: 0 !important;
  pointer-events: none !important;
}

.jdb-ip-overlay {
  position: fixed;
  inset: 0;
  z-index: 2147483640;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(2, 6, 23, 0.72);
}
.jdb-ip-panel {
  width: min(1120px, calc(100vw - 32px));
  border-radius: 14px;
  overflow: hidden;
  background: #0b0f14;
  color: #f8fafc;
  box-shadow: 0 24px 80px rgba(0, 0, 0, 0.55);
  display: flex;
  flex-direction: column;
}
.jdb-ip-header {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 52px;
  padding: 0 16px;
  border-bottom: 1px solid rgba(148, 163, 184, 0.18);
  font-size: 14px;
}
.jdb-ip-code {
  font-weight: 700;
}
.jdb-ip-title {
  color: #cbd5e1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
}
.jdb-ip-body {
  display: flex;
  flex-direction: column;
  min-height: 520px;
}
.jdb-ip-body .ui-media-player {
  height: 520px;
}
.jdb-ip-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  min-height: 520px;
  padding: 24px;
  text-align: center;
  color: #cbd5e1;
  font-size: 14px;
}
.jdb-ip-state__title {
  font-size: 16px;
  font-weight: 600;
  color: #f8fafc;
}
.jdb-ip-state__diag {
  max-width: 720px;
  font-size: 12px;
  color: #94a3b8;
  word-break: break-all;
}
.jdb-ip-actions {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  justify-content: center;
  margin-top: 4px;
}
.jdb-ip-btn {
  border: 1px solid rgba(148, 163, 184, 0.4);
  border-radius: 999px;
  padding: 7px 16px;
  background: rgba(15, 23, 42, 0.7);
  color: #f8fafc;
  font-size: 13px;
  cursor: pointer;
}
.jdb-ip-btn:hover:not(:disabled) {
  background: #3B82F6;
  border-color: #3B82F6;
}
.jdb-ip-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.jdb-ip-close {
  position: absolute;
  right: 16px;
  top: 12px;
  width: 32px;
  height: 32px;
  border-radius: 999px;
  border: 1px solid rgba(148, 163, 184, 0.4);
  background: rgba(2, 6, 23, 0.72);
  color: #f8fafc;
  font-size: 14px;
  cursor: pointer;
  z-index: 5;
}
.jdb-ip-panel {
  position: relative;
}
`;
