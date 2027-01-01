/**
 * @file messageCenterStyles.ts
 * @description 消息中心样式：只注入一次，全部类名带 jdb-msgc- 前缀，不污染其他页面
 * @module features/messageCenter
 */
import type { RemoteMessageSeverity } from '../domain/types';

export const MESSAGE_CENTER_STYLE_ID = 'jdb-msgc-style';

export interface MessageSeverityMeta {
  /** 徽标文案：重要 / 注意 / 普通 */
  label: string;
  /** 亮色主题配色 */
  color: string;
  /** 深色主题配色（同色系更亮的取值，保证深底可读） */
  darkColor: string;
}

/** 三级严重度统一口径：徽标文案与配色，样式与组件都从这里取 */
export const MESSAGE_SEVERITY_META: Record<RemoteMessageSeverity, MessageSeverityMeta> = {
  important: { label: '重要', color: '#b91c1c', darkColor: '#f87171' },
  notice: { label: '注意', color: '#b45309', darkColor: '#fbbf24' },
  normal: { label: '普通', color: '#1d4ed8', darkColor: '#93c5fd' },
};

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
  --jdb-msgc-sev-important: ${MESSAGE_SEVERITY_META.important.color};
  --jdb-msgc-sev-notice: ${MESSAGE_SEVERITY_META.notice.color};
  --jdb-msgc-sev-normal: ${MESSAGE_SEVERITY_META.normal.color};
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
[data-theme="dark"] .jdb-msgc-panel {
  --jdb-msgc-sev-important: ${MESSAGE_SEVERITY_META.important.darkColor};
  --jdb-msgc-sev-notice: ${MESSAGE_SEVERITY_META.notice.darkColor};
  --jdb-msgc-sev-normal: ${MESSAGE_SEVERITY_META.normal.darkColor};
}

/* ---------- 头部 ---------- */
.jdb-msgc-head {
  flex: none;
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
  flex: none;
  display: flex;
  gap: 8px;
  padding: 0 16px 10px;
  overflow-x: auto;
  overflow-y: hidden;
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
  flex: none;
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
  flex: none;
  height: 1px;
  background: var(--border-primary);
}

/* ---------- 状态条 ---------- */
.jdb-msgc-banner {
  flex: none;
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
  --jdb-msgc-sev: var(--jdb-msgc-sev-normal);
  display: flex;
  gap: 8px;
  padding: 10px 16px 10px 13px;
  cursor: pointer;
  outline: none;
}
.jdb-msgc-item:hover {
  background: var(--surface-secondary);
}
.jdb-msgc-sev-important {
  --jdb-msgc-sev: var(--jdb-msgc-sev-important);
}
.jdb-msgc-sev-notice {
  --jdb-msgc-sev: var(--jdb-msgc-sev-notice);
}
.jdb-msgc-sev-normal {
  --jdb-msgc-sev: var(--jdb-msgc-sev-normal);
}
.jdb-msgc-itembg {
  background: color-mix(in srgb, var(--jdb-msgc-sev) 7%, var(--surface-primary));
}
.jdb-msgc-itembg:hover {
  background: color-mix(in srgb, var(--jdb-msgc-sev) 13%, var(--surface-primary));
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
  background: var(--jdb-msgc-sev);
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
.jdb-msgc-sev-notice .jdb-msgc-itemtitle {
  font-weight: 600;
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
.jdb-msgc-severitybadge {
  flex: none;
  padding: 0;
  background: transparent;
  color: var(--jdb-msgc-sev);
  font-size: 10.5px;
  font-weight: 500;
  line-height: 1.5;
  letter-spacing: 0.02em;
  white-space: nowrap;
}
.jdb-msgc-severitybadge-important {
  color: var(--jdb-msgc-sev-important);
}
.jdb-msgc-severitybadge-notice {
  color: var(--jdb-msgc-sev-notice);
}
.jdb-msgc-severitybadge-normal {
  color: var(--jdb-msgc-sev-normal);
}
.jdb-msgc-severitybadge-muted,
.jdb-msgc-itemrecall-void .jdb-msgc-severitybadge,
.jdb-msgc-itemexpired .jdb-msgc-severitybadge {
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
/* 条目快捷删除：列表行右侧常驻小图标，悬停/聚焦加强；点击不展开正文 */
.jdb-msgc-quickdelete {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  margin: -2px -2px -2px 0;
  padding: 0;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--text-muted);
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
  opacity: 0.65;
  transition: background-color 0.15s ease, color 0.15s ease, opacity 0.15s ease;
}
.jdb-msgc-item:hover .jdb-msgc-quickdelete,
.jdb-msgc-quickdelete:focus-visible {
  opacity: 1;
}
.jdb-msgc-quickdelete:hover {
  color: var(--danger, var(--error));
  background: color-mix(in srgb, var(--danger, var(--error)) 12%, transparent);
}
.jdb-msgc-quickdelete:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 1px;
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

/* ---------- 面板底部：查看全部消息 ---------- */
.jdb-msgc-foot {
  flex: none;
  padding: 8px 16px;
  border-top: 1px solid var(--border-primary);
  text-align: center;
}
.jdb-msgc-footbtn {
  padding: 4px 10px;
  border: none;
  border-radius: var(--radius-sm, 6px);
  background: transparent;
  color: var(--primary);
  font-size: 12px;
  cursor: pointer;
}
.jdb-msgc-footbtn:hover {
  background: var(--surface-secondary);
}
.jdb-msgc-footbtn:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
}

/* ---------- 全部消息全屏视图 ---------- */
.jdb-msgc-alloverlay {
  position: fixed;
  inset: 0;
  z-index: 950;
  display: flex;
  padding: 24px 16px;
  box-sizing: border-box;
  background: var(--surface-secondary, #f8fafc);
  overflow: auto;
}
.jdb-msgc-alloverlay[hidden] {
  display: none;
}
.jdb-msgc-allview {
  --jdb-msgc-sev-important: ${MESSAGE_SEVERITY_META.important.color};
  --jdb-msgc-sev-notice: ${MESSAGE_SEVERITY_META.notice.color};
  --jdb-msgc-sev-normal: ${MESSAGE_SEVERITY_META.normal.color};
  width: 100%;
  max-width: 760px;
  margin: 0 auto;
  max-height: calc(100vh - 48px);
  display: flex;
  flex-direction: column;
  background: var(--surface-primary);
  border: 1px solid var(--border-primary);
  border-radius: var(--radius-lg, 12px);
  box-shadow: var(--shadow-xl);
  overflow: hidden;
  outline: none;
}
[data-theme="dark"] .jdb-msgc-allview {
  --jdb-msgc-sev-important: ${MESSAGE_SEVERITY_META.important.darkColor};
  --jdb-msgc-sev-notice: ${MESSAGE_SEVERITY_META.notice.darkColor};
  --jdb-msgc-sev-normal: ${MESSAGE_SEVERITY_META.normal.darkColor};
}
.jdb-msgc-allhead {
  flex: none;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 14px 20px 10px;
}
.jdb-msgc-allhead .jdb-msgc-head-main {
  flex: 1;
  min-width: 0;
}
.jdb-msgc-allback {
  flex: none;
  height: 30px;
  padding: 0 10px;
  border: 1px solid var(--border-primary);
  border-radius: var(--radius-md, 8px);
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;
}
.jdb-msgc-allback:hover {
  background: var(--surface-secondary);
  color: var(--text-primary);
}
.jdb-msgc-allback:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
}
.jdb-msgc-allview .jdb-msgc-chiprow,
.jdb-msgc-allview .jdb-msgc-searchrow {
  padding-left: 20px;
  padding-right: 20px;
}
.jdb-msgc-allview .jdb-msgc-body {
  padding-bottom: 16px;
}
.jdb-msgc-allview .jdb-msgc-grouphead,
.jdb-msgc-allview .jdb-msgc-item {
  padding-left: 20px;
  padding-right: 20px;
}
.jdb-msgc-allview .jdb-msgc-state {
  padding: 64px 20px;
}
@media (max-width: 520px) {
  .jdb-msgc-alloverlay {
    padding: 8px;
  }
  .jdb-msgc-allview {
    max-height: calc(100vh - 16px);
  }
  .jdb-msgc-allhead {
    flex-wrap: wrap;
  }
}

@media (max-width: 520px) {
  .jdb-msgc-panel {
    width: calc(100vw - 16px);
  }
}
`;
