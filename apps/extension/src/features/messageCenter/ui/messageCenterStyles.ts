/**
 * @file messageCenterStyles.ts
 * @description 消息中心样式：只注入一次，全部类名带 jdb-msgc- 前缀，不污染其他页面
 * @module features/messageCenter
 */

export const MESSAGE_CENTER_STYLE_ID = 'jdb-msgc-style';

/** 幂等注入样式；已注入则不再重复 */
export function ensureMessageCenterStyles(): void {
  if (document.getElementById(MESSAGE_CENTER_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = MESSAGE_CENTER_STYLE_ID;
  style.textContent = MESSAGE_CENTER_CSS;
  document.head.appendChild(style);
}

export const MESSAGE_CENTER_CSS = `
/* ---------- 顶栏铃铛与角标 ---------- */
.jdb-msgc-bell {
  position: relative;
  width: 36px;
  height: 36px;
  min-width: 36px;
  min-height: 36px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border-radius: 50%;
  border: 1px solid var(--border-primary);
  background: var(--surface-primary);
  color: var(--text-secondary);
  cursor: pointer;
  box-shadow: var(--shadow-sm);
  transition: all 0.25s cubic-bezier(0.4, 0, 0.2, 1);
}
.jdb-msgc-bell:hover {
  background: var(--surface-secondary);
  border-color: var(--primary);
  color: var(--text-primary);
}
.jdb-msgc-bell:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
}
.jdb-msgc-bell i {
  font-size: 16px;
  line-height: 1;
}
.jdb-msgc-badge {
  position: absolute;
  top: -4px;
  right: -4px;
  min-width: 20px;
  height: 16px;
  padding: 0 5px;
  border-radius: 8px;
  background: var(--error);
  color: #fff;
  font-size: 10px;
  font-weight: 600;
  line-height: 16px;
  text-align: center;
  pointer-events: none;
}
.jdb-msgc-badge[hidden] {
  display: none;
}

/* ---------- 面板外壳 ---------- */
.jdb-msgc-overlay {
  position: fixed;
  inset: 0;
  z-index: 900;
}
.jdb-msgc-overlay[hidden] {
  display: none;
}
.jdb-msgc-panel {
  position: fixed;
  width: 420px;
  max-width: calc(100vw - 16px);
  max-height: min(600px, calc(100vh - 80px));
  display: flex;
  flex-direction: column;
  background: var(--surface-primary);
  border: 1px solid var(--border-primary);
  border-radius: var(--radius-lg, 12px);
  box-shadow: var(--shadow-xl);
  overflow: hidden;
  outline: none;
}

/* ---------- 头部 ---------- */
.jdb-msgc-head {
  padding: 14px 16px 10px;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}
.jdb-msgc-head-main {
  min-width: 0;
}
.jdb-msgc-title {
  font-size: 15px;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.3;
}
.jdb-msgc-subtitle {
  margin-top: 2px;
  font-size: 12px;
  color: var(--text-muted);
}
.jdb-msgc-linkbtn {
  padding: 2px 4px;
  border: none;
  background: transparent;
  color: var(--primary);
  font-size: 12px;
  cursor: pointer;
  border-radius: var(--radius-sm, 6px);
  white-space: nowrap;
}
.jdb-msgc-linkbtn:hover:not(:disabled) {
  background: var(--surface-secondary);
}
.jdb-msgc-linkbtn:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
}
.jdb-msgc-linkbtn:disabled {
  color: var(--text-muted);
  cursor: default;
}

/* ---------- 分类 chip ---------- */
.jdb-msgc-chiprow {
  display: flex;
  gap: 8px;
  padding: 0 16px 10px;
  overflow-x: auto;
  scrollbar-width: none;
}
.jdb-msgc-chiprow::-webkit-scrollbar {
  display: none;
}
.jdb-msgc-chip {
  flex: none;
  height: 28px;
  padding: 0 12px;
  border-radius: var(--radius-full, 999px);
  border: 1px solid var(--border-primary);
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
}
.jdb-msgc-chip:hover {
  background: var(--surface-secondary);
}
.jdb-msgc-chip[aria-pressed="true"] {
  background: var(--primary);
  border-color: var(--primary);
  color: #fff;
}
.jdb-msgc-chip:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
}

/* ---------- 搜索 ---------- */
.jdb-msgc-searchrow {
  padding: 0 16px 10px;
}
.jdb-msgc-search {
  width: 100%;
  height: 34px;
  padding: 0 10px;
  border: 1px solid var(--border-primary);
  border-radius: var(--radius-md, 8px);
  background: var(--surface-secondary);
  color: var(--text-primary);
  font-size: 12px;
  box-sizing: border-box;
}
.jdb-msgc-search:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: -2px;
}
.jdb-msgc-divider {
  height: 1px;
  background: var(--border-primary);
}

/* ---------- 状态条 ---------- */
.jdb-msgc-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 16px;
  background: #fef3c7;
  color: #b45309;
  font-size: 12px;
  line-height: 1.4;
}
.jdb-msgc-banner .jdb-msgc-linkbtn {
  color: #0f766e;
  font-weight: 600;
  flex: none;
}
.jdb-msgc-banner[hidden],
.jdb-msgc-hints[hidden] {
  display: none;
}
.jdb-msgc-sourcehint {
  padding: 6px 16px;
  font-size: 11px;
  color: var(--text-muted);
  line-height: 1.4;
}

/* ---------- 列表 ---------- */
.jdb-msgc-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 4px 0 6px;
}
.jdb-msgc-grouphead {
  padding: 8px 16px 4px;
  font-size: 11px;
  color: var(--text-muted);
  letter-spacing: 0.02em;
}
.jdb-msgc-item {
  display: flex;
  gap: 8px;
  padding: 10px 16px 10px 13px;
  cursor: pointer;
  outline: none;
}
.jdb-msgc-item:hover {
  background: var(--surface-secondary);
}
.jdb-msgc-itemimportantbg {
  background: color-mix(in srgb, var(--primary) 7%, var(--surface-primary));
}
.jdb-msgc-itemimportantbg:hover {
  background: color-mix(in srgb, var(--primary) 14%, var(--surface-primary));
}
.jdb-msgc-item:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: -2px;
  border-radius: var(--radius-sm, 6px);
}
.jdb-msgc-itembar {
  flex: none;
  width: 4px;
  border-radius: 2px;
  background: var(--primary);
}
.jdb-msgc-itemrecall-void .jdb-msgc-itembar,
.jdb-msgc-itemexpired .jdb-msgc-itembar {
  background: var(--border-hover, #cbd5e1);
}
.jdb-msgc-itemmain {
  flex: 1;
  min-width: 0;
}
.jdb-msgc-itemtop {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.jdb-msgc-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--primary);
}
.jdb-msgc-itemtitle {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  font-weight: 500;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.jdb-msgc-itemimportant .jdb-msgc-itemtitle {
  font-weight: 700;
}
.jdb-msgc-itemrecall-void .jdb-msgc-itemtitle,
.jdb-msgc-itemexpired .jdb-msgc-itemtitle {
  font-weight: 500;
}
.jdb-msgc-itemrecall-void .jdb-msgc-itemtitle {
  color: var(--text-muted);
}
.jdb-msgc-itemexpired .jdb-msgc-itemtitle {
  color: var(--text-secondary);
}
.jdb-msgc-importantbadge {
  flex: none;
  padding: 1px 6px;
  border-radius: var(--radius-full, 999px);
  background: color-mix(in srgb, var(--primary) 14%, transparent);
  color: var(--primary);
  font-size: 10px;
  font-weight: 600;
  line-height: 1.5;
  letter-spacing: 0.02em;
  white-space: nowrap;
}
.jdb-msgc-importantbadge-muted {
  background: var(--surface-secondary);
  color: var(--text-muted);
}
.jdb-msgc-srctag {
  flex: none;
  padding: 1px 6px;
  border-radius: var(--radius-full, 999px);
  border: 1px solid var(--border-primary);
  background: var(--surface-secondary);
  color: var(--text-secondary);
  font-size: 10px;
  line-height: 1.5;
}
.jdb-msgc-itemtime {
  flex: none;
  font-size: 11px;
  color: var(--text-muted);
  white-space: nowrap;
}
.jdb-msgc-summary {
  margin: 4px 0 0;
  font-size: 12px;
  line-height: 1.55;
  color: var(--text-secondary);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}
.jdb-msgc-itemstatus {
  margin-top: 4px;
  font-size: 11px;
  color: var(--text-muted);
  line-height: 1.4;
}

/* ---------- 展开区 ---------- */
.jdb-msgc-detail {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px dashed var(--border-primary);
}
.jdb-msgc-detailbody {
  font-size: 12px;
  line-height: 1.65;
  color: var(--text-primary);
  word-break: break-word;
}
.jdb-msgc-detailbody p {
  margin: 0 0 6px;
}
.jdb-msgc-detailbody p:last-child {
  margin-bottom: 0;
}
.jdb-msgc-detailbody[data-collapsed="true"] {
  max-height: 4.95em;
  overflow: hidden;
}
.jdb-msgc-detailtoggle {
  margin-top: 4px;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--primary);
  font-size: 12px;
  cursor: pointer;
  border-radius: var(--radius-sm, 6px);
}
.jdb-msgc-detailtoggle:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
}
.jdb-msgc-links {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 8px;
}
.jdb-msgc-link {
  display: inline-flex;
  align-items: center;
  padding: 4px 10px;
  border-radius: var(--radius-md, 8px);
  border: 1px solid var(--border-primary);
  background: var(--surface-secondary);
  color: var(--primary);
  font-size: 12px;
  text-decoration: none;
  cursor: pointer;
}
.jdb-msgc-link:hover {
  border-color: var(--primary);
}
.jdb-msgc-link:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
}
.jdb-msgc-link[aria-disabled="true"] {
  color: var(--text-muted);
  border-color: var(--border-secondary);
  background: transparent;
  text-decoration: line-through;
  cursor: not-allowed;
}
.jdb-msgc-linkhint {
  margin-top: 4px;
  font-size: 11px;
  color: var(--text-muted);
}
.jdb-msgc-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--border-secondary);
}
.jdb-msgc-action {
  padding: 3px 8px;
  border: none;
  border-radius: var(--radius-sm, 6px);
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;
}
.jdb-msgc-action:hover:not(:disabled) {
  background: var(--surface-secondary);
  color: var(--text-primary);
}
.jdb-msgc-action:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
}
.jdb-msgc-action:disabled {
  color: var(--text-muted);
  cursor: default;
}
.jdb-msgc-action-danger {
  color: var(--danger, var(--error));
}
.jdb-msgc-expirednote {
  margin-bottom: 8px;
  padding: 6px 10px;
  border-radius: var(--radius-sm, 6px);
  background: var(--surface-secondary);
  border: 1px solid var(--border-primary);
  font-size: 11px;
  color: var(--text-secondary);
}

/* ---------- 空态 / 失败态 ---------- */
.jdb-msgc-state {
  padding: 40px 20px;
  text-align: center;
}
.jdb-msgc-state-main {
  font-size: 13px;
  color: var(--text-primary);
}
.jdb-msgc-state-sub {
  margin-top: 6px;
  font-size: 12px;
  color: var(--text-muted);
}
.jdb-msgc-retry {
  margin-top: 12px;
  height: 32px;
  padding: 0 16px;
  border: none;
  border-radius: var(--radius-md, 8px);
  background: var(--primary);
  color: #fff;
  font-size: 12px;
  cursor: pointer;
}
.jdb-msgc-retry:hover {
  background: var(--primary-hover, var(--primary));
}
.jdb-msgc-retry:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
}

@media (max-width: 520px) {
  .jdb-msgc-panel {
    width: calc(100vw - 16px);
  }
}
`;
