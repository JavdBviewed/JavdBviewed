/**
 * @file EnhancementFeatureCard.tsx
 * @description 功能增强设置卡片的统一视觉与展开交互
 * @module apps/dashboard/pages/settings/enhancement
 */
import { Children, createContext, useContext, type ReactNode, useEffect, useRef, useState } from 'react';
import { VIDEO_SITE_IDS } from '../../../../../features/siteSupport/domain/dataKinds';
import type { CardPriorityInfo } from './listCardPriority';
import { AlertBox } from '../shared/AlertBox';

export type EnhancementFeatureMeta = {
  icon: string;
  status: string;
  tone: 'available' | 'beta' | 'neutral';
  effect?: string;
  /** 适用站点：由内容接线证据得出，不填则不渲染该行；命中词表的站点名渲染为胶囊，括注与词表外口径按原样纯文本呈现。 */
  sites?: string;
  usage?: string;
  usageHelp?: string[];
  riskNotice?: string;
};

export type EnhancementFeatureCardProps = {
  title: string;
  description?: ReactNode;
  meta: EnhancementFeatureMeta;
  /** 调度中心优先级徽章（仅 list 子页传入；其余子页不传=不渲染，零影响） */
  priorityBadge?: CardPriorityInfo | null;
  children: ReactNode;
};

/**
 * 已知站点词表（大小写容错）：仅用于拆分胶囊，展示仍按原文逐字保真。
 * 词表从站点名册派生（名册里带影片数据的站点），不再手写一份站点名单。
 */
const SITE_VOCAB_TOKEN_RE = new RegExp(`^(?:${VIDEO_SITE_IDS.join('|')})$`, 'i');

// 暴露给防再抄锁用例（`tests/dom/siteIdentitySingleSource.test.ts`）：词表必须命中线路三站、且不含直播站。
export { SITE_VOCAB_TOKEN_RE };

export type EnhancementSitesParsed = { capsules: string[]; note: string } | null;

/**
 * 解析「适用站点」展示串为胶囊组 + 括注小字（11-20-sites-capsule）：
 * - 首个全/半角左括号前为站点段，按 `+` 分隔（分隔符两侧空白容错），每段须完整命中词表；
 * - 括号起到行尾的内容为括注，逐字保留；
 * - 任何不满足上述形态的串（词表外站点、悬挂分隔符等）返回 null，由调用方整体降级纯文本，不吞字。
 */
export function parseEnhancementSitesLine(raw: string): EnhancementSitesParsed {
  const boundary = raw.search(/[（(]/);
  const head = boundary === -1 ? raw : raw.slice(0, boundary);
  const note = boundary === -1 ? '' : raw.slice(boundary).trimEnd();
  const tokens = head.split('+');
  const capsules: string[] = [];
  for (const token of tokens) {
    const trimmed = token.trim();
    if (!SITE_VOCAB_TOKEN_RE.test(trimmed)) return null;
    capsules.push(trimmed);
  }
  if (capsules.length === 0) return null;
  return { capsules, note };
}

/** 站点行渲染：命中词表→胶囊组+括注小字；否则原样纯文本（降级形态）。 */
function renderSiteCapsules(raw: string): ReactNode {
  const parsed = parseEnhancementSitesLine(raw);
  if (!parsed) return raw;
  return (
    <>
      <span className="enhancement-sites-capsules">
        {parsed.capsules.map((name, index) => (
          <span key={`${name}-${index}`} className="enhancement-sites-capsule">
            {name}
          </span>
        ))}
      </span>
      {parsed.note ? <span className="enhancement-sites-note">{parsed.note}</span> : null}
    </>
  );
}

/**
 * 当前被选中的功能卡卡名（由增强设置页写入；页面外单独使用卡片时为 null）。
 * 卡片用它判断自己的子设置到底上不上屏，不再只看自己的悬停态。
 */
export const ENHANCEMENT_STAGE_CARD_CONTEXT = createContext<string | null>(null);

/**
 * 功能增强卡片：首个子节点作为主开关，其余内容作为可展开的子配置。
 */
export function EnhancementFeatureCard({
  title,
  description,
  meta,
  priorityBadge = null,
  children,
}: EnhancementFeatureCardProps) {
  const [masterToggle, ...details] = Children.toArray(children);
  const [expanded, setExpanded] = useState(false);
  const cardRef = useRef<HTMLElement | null>(null);
  const openTimer = useRef<number | null>(null);
  const closeTimer = useRef<number | null>(null);
  const openedAt = useRef(0);

  const clearTimers = () => {
    if (openTimer.current !== null) window.clearTimeout(openTimer.current);
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    openTimer.current = null;
    closeTimer.current = null;
  };

  const open = (immediate = false) => {
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    closeTimer.current = null;
    if (expanded || openTimer.current !== null) return;
    const reveal = () => {
      openTimer.current = null;
      openedAt.current = Date.now();
      setExpanded(true);
    };
    if (immediate) reveal();
    else openTimer.current = window.setTimeout(reveal, 120);
  };

  const close = () => {
    if (openTimer.current !== null) window.clearTimeout(openTimer.current);
    openTimer.current = null;
    if (!expanded || closeTimer.current !== null) return;
    const minimumOpenRemaining = Math.max(0, 420 - (Date.now() - openedAt.current));
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = null;
      setExpanded(false);
    }, Math.max(180, minimumOpenRemaining));
  };

  useEffect(() => clearTimers, []);

  useEffect(() => {
    const section = cardRef.current;
    if (!section) return undefined;
    const reveal = () => open(true);
    if (section.dataset.enhancementReveal === '1') {
      delete section.dataset.enhancementReveal;
      reveal();
    }
    section.addEventListener('jdb:enhancement:reveal-card', reveal);
    return () => section.removeEventListener('jdb:enhancement:reveal-card', reveal);
  });

  const stageCardTitle = useContext(ENHANCEMENT_STAGE_CARD_CONTEXT);
  // 子设置是否真的在屏幕上：自己展开（hover/聚焦）或这张卡被选中常驻展开（V4 一页只显一张卡，
  // 选中卡的子设置由 CSS 常驻放开）。aria-hidden 必须跟着这个判据走，
  // 只看 hover 态会把肉眼可见的子设置标成读不到。
  const detailsVisible = expanded || (stageCardTitle !== null && stageCardTitle === title);

  return (
    <section
      ref={cardRef}
      className="enhancement-feature-card"
      data-ui-pattern="setting-section"
      data-enhancement-feature={title}
      data-expanded={expanded ? '1' : '0'}
      onMouseEnter={() => open()}
      onMouseLeave={close}
      onFocusCapture={() => open(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) close();
      }}
    >
      <div className="enhancement-feature-card__header">
        <div className="enhancement-feature-info">
          <div className="enhancement-feature-title">
            <h3 className="enhancement-feature-name">{meta.icon} {title}</h3>
            <span className={`enhancement-feature-status ${meta.tone}`}>{meta.status}</span>
            {priorityBadge ? (
              <span
                className={`enhancement-feature-priority is-${priorityBadge.phase}`}
                title={priorityBadge.tooltip}
              >
                {priorityBadge.phase}
              </span>
            ) : null}
          </div>
        </div>
        <div className="enhancement-feature-card__header-actions">
          {meta.usageHelp ? (
            <details className="enhancement-usage-help enhancement-feature-card__help">
              <summary
                className="enhancement-feature-card__help-trigger"
                title="使用帮助"
                aria-label="使用帮助"
              >
                <i className="fas fa-question-circle" aria-hidden="true" />
              </summary>
              <div className="enhancement-feature-card__help-popover">
                <ol>
                  {meta.usageHelp.map((item) => <li key={item}>{item}</li>)}
                </ol>
              </div>
            </details>
          ) : null}
          <div className="enhancement-feature-card__master">{masterToggle}</div>
        </div>
      </div>
      {meta.effect || description || meta.usage || meta.sites ? (
        <p className="input-description enhancement-feature-card__description">
          {meta.effect || description ? (
            <>
              <strong>效果：</strong>{meta.effect ?? description}
            </>
          ) : null}
          {meta.usage ? <><br /><strong>使用：</strong>{meta.usage}</> : null}
          {meta.sites ? <><br /><strong>适用站点：</strong>{renderSiteCapsules(meta.sites)}</> : null}
        </p>
      ) : null}
      {meta.riskNotice ? (
        <AlertBox type="warn" title="调用限制提示" className="enhancement-feature-card__risk-notice">
          {meta.riskNotice}
        </AlertBox>
      ) : null}
      {details.length > 0 ? (
        <div
          className={`enhancement-feature-card__details${detailsVisible ? ' is-open' : ''}`}
          aria-hidden={!detailsVisible}
        >
          {details}
        </div>
      ) : null}
    </section>
  );
}
