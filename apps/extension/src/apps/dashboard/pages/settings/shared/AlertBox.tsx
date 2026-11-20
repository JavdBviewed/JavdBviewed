/**
 * @file AlertBox.tsx
 * @description 设置页通用高亮框（四态）：info/success/warn/danger。
 *   React 形态封装 dashboard 共享框体系 `.c-alert`（styles/04-components/alert.css，
 *   随 dashboard.css 在文档级加载），零新框样式、零新 token；
 *   颜色全部走语义 token（--success/--warning/--error/--info 及 *-light 浅底），日夜主题自动切换。
 *   设置页内「状态/警示」类裸文本高亮（✓/⚠️ 前缀说明行）一律使用本组件，勿再裸写 input-description p。
 *   注意与 SettingsHighlightNotice 区分：后者是页面顶部横幅（必带标题 + Beta 徽章），本组件是字段级/块内高亮框。
 * @module apps/dashboard/pages/settings/shared
 */
import type { ReactNode } from 'react';

export type AlertBoxType = 'info' | 'success' | 'warn' | 'danger';

/** tone → 共享 .c-alert 修饰类（命名以 alert.css 为准：warning/error 非 warn/danger） */
const TONE_CLASS: Record<AlertBoxType, string> = {
  info: 'c-alert--info',
  success: 'c-alert--success',
  warn: 'c-alert--warning',
  danger: 'c-alert--error',
};

/** tone 缺省图标（文本自带符号时用 icon={null} 关闭，避免双图标） */
const TONE_ICON: Record<AlertBoxType, string> = {
  info: 'ℹ️',
  success: '✓',
  warn: '⚠️',
  danger: '✕',
};

export type AlertBoxProps = {
  /** 语义态，缺省 info */
  type?: AlertBoxType;
  /** 可选加粗标题行 */
  title?: ReactNode;
  /** 图标：缺省按 tone 自动；null=不渲染（文案自带 ✓/⚠️ 符号时用）；其余值自定义 */
  icon?: ReactNode | null;
  /** 无障碍角色，缺省 note（与原裸文本 role="note" 语义一致） */
  role?: 'note' | 'status';
  /** 追加布局类（仅 margin/flex 等工具类，勿传自带框样式的类） */
  className?: string;
  children: ReactNode;
};

export function AlertBox({
  type = 'info',
  title,
  icon,
  role = 'note',
  className = '',
  children,
}: AlertBoxProps) {
  const classes = ['c-alert', TONE_CLASS[type]];
  if (className) classes.push(className);
  const glyph = icon === null ? null : icon ?? TONE_ICON[type];

  return (
    <div className={classes.join(' ')} role={role}>
      {glyph !== null ? (
        <div className="c-alert__icon" aria-hidden="true">
          {glyph}
        </div>
      ) : null}
      <div className="c-alert__content">
        {title ? <div className="c-alert__title">{title}</div> : null}
        <div className="c-alert__message">{children}</div>
      </div>
    </div>
  );
}
