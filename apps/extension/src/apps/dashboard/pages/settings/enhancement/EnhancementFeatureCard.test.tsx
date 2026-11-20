/**
 * @vitest-environment jsdom
 * @file EnhancementFeatureCard.test.tsx
 * @description 功能增强卡片通用壳的渲染契约与默认 hover 抽屉行为（09-29：alwaysExpanded 机制已整体移除）
 * @module apps/dashboard/pages/settings/enhancement
 */
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EnhancementFeatureCard, parseEnhancementSitesLine } from './EnhancementFeatureCard';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('EnhancementFeatureCard', () => {
  it('renders the master control and each detail child exactly once', () => {
    const html = renderToStaticMarkup(
      createElement(
        EnhancementFeatureCard,
        {
          title: '测试卡片',
          meta: { icon: '✨', status: '可用', tone: 'available', effect: '测试效果' },
        },
        createElement('button', { id: 'master-control', type: 'button' }, '开关'),
        createElement('div', { id: 'detail-control' }, '配置'),
      ),
    );

    expect(html.match(/id="master-control"/g)).toHaveLength(1);
    expect(html.match(/id="detail-control"/g)).toHaveLength(1);
    expect(html).toContain('data-enhancement-feature="测试卡片"');
    expect(html).toContain('enhancement-feature-status available');
  });

  it('places usage help in the header as an icon-only disclosure control', () => {
    const html = renderToStaticMarkup(
      createElement(EnhancementFeatureCard, {
        title: '媒体库匹配',
        meta: {
          icon: '📚',
          status: '可用',
          tone: 'available',
          usageHelp: ['先完成媒体库索引。'],
        },
      }, createElement('button', { type: 'button' }, '开关')),
    );

    expect(html).toContain('enhancement-feature-card__header-actions');
    expect(html).toContain('enhancement-feature-card__help-popover');
    expect(html).toContain('title="使用帮助"');
    expect(html).toContain('fas fa-question-circle');
    expect(html).not.toContain('<summary>使用帮助</summary>');
  });
});

describe('EnhancementFeatureCard 默认 hover 抽屉（09-29：alwaysExpanded 机制移除后全部卡片的契约）', () => {
  let container: HTMLDivElement;
  let root: Root;

  function mount(node: ReactNode) {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root.render(node);
    });
  }

  function renderCard() {
    mount(
      createElement(
        EnhancementFeatureCard,
        {
          title: '测试卡片',
          meta: { icon: '✨', status: '可用', tone: 'available', effect: '测试效果' },
        },
        createElement('button', { id: 'master-control', type: 'button' }, '开关'),
        createElement('div', { id: 'detail-control' }, '配置'),
      ),
    );
    const section = container.querySelector<HTMLElement>('section.enhancement-feature-card');
    if (!section) throw new Error('card section not rendered');
    return section;
  }

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.useRealTimers();
  });

  it('默认收拢（data-expanded=0）→ hover 展开 → 离开收拢', () => {
    vi.useFakeTimers();
    const section = renderCard();
    const details = section.querySelector<HTMLElement>('.enhancement-feature-card__details');
    expect(section.getAttribute('data-expanded')).toBe('0');
    expect(details.className).not.toContain('is-open');
    expect(details.getAttribute('aria-hidden')).toBe('true');
    // 首子节点（主开关）在卡头而非 details
    expect(section.querySelector('.enhancement-feature-card__master #master-control')).not.toBeNull();
    expect(details!.querySelector('#master-control')).toBeNull();
    act(() => {
      section.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
      vi.advanceTimersByTime(300);
    });
    expect(details.className).toContain('is-open');
    expect(section.getAttribute('data-expanded')).toBe('1');
    expect(details.getAttribute('aria-hidden')).toBe('false');
    act(() => {
      section.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }));
      vi.advanceTimersByTime(5000);
    });
    expect(details.className).not.toContain('is-open');
    expect(section.getAttribute('data-expanded')).toBe('0');
  });
});

describe('EnhancementFeatureCard 调度优先级徽章（10-25-enhancement-priority-badge）', () => {
  it('提供 priorityBadge 时卡头渲染 phase 徽章（与 status 徽章同排）', () => {
    const html = renderToStaticMarkup(
      createElement(
        EnhancementFeatureCard,
        {
          title: '快捷操作',
          meta: { icon: '⚡', status: '可用', tone: 'available' },
          priorityBadge: {
            phase: 'critical',
            labels: ['list:observe:init', 'listEnhancement:init'],
            tooltip: '调度中心优先级：critical。对应任务：列表页观察器初始化（list:observe:init）、列表增强初始化（listEnhancement:init）',
          },
        },
        createElement('button', { type: 'button' }, '开关'),
      ),
    );
    expect(html).toContain('enhancement-feature-priority is-critical');
    expect(html).toMatch(/>critical</);
    // 徽章位于标题容器内（与 status 徽章同排）
    const titleIdx = html.indexOf('enhancement-feature-title');
    const badgeIdx = html.indexOf('enhancement-feature-priority');
    const statusIdx = html.indexOf('enhancement-feature-status');
    expect(titleIdx).toBeGreaterThanOrEqual(0);
    expect(badgeIdx).toBeGreaterThan(titleIdx);
    expect(statusIdx).toBeGreaterThan(titleIdx);
  });

  it('默认不渲染优先级徽章（video/actor/other 子页零影响）', () => {
    const html = renderToStaticMarkup(
      createElement(
        EnhancementFeatureCard,
        {
          title: '磁力资源搜索',
          meta: { icon: '🧲', status: '可用', tone: 'available' },
        },
        createElement('button', { type: 'button' }, '开关'),
      ),
    );
    expect(html).not.toContain('enhancement-feature-priority');
  });
});

describe('EnhancementFeatureCard 适用站点行（11-15 sites 标注，11-20 胶囊化）', () => {
  it('meta.sites 存在：与效果同段渲染（同一 description 容器），位于使用行之后；站点名以胶囊呈现', () => {
    const html = renderToStaticMarkup(
      createElement(
        EnhancementFeatureCard,
        {
          title: '快捷操作',
          meta: { icon: '⚡', status: '可用', tone: 'available', effect: '测试效果', usage: '测试用法', sites: 'JavDB + JavBus + MissAV' },
        },
        createElement('button', { type: 'button' }, '开关'),
      ),
    );
    expect(html).toContain('适用站点：');
    // 三段合并在同一个 __description 段落内，不再有独立 sites 段落
    expect(html).not.toContain('enhancement-feature-card__sites');
    expect((html.match(/enhancement-feature-card__description/g) || [])).toHaveLength(1);
    const usageIdx = html.indexOf('<strong>使用：</strong>');
    const sitesIdx = html.indexOf('<strong>适用站点：</strong>');
    expect(usageIdx).toBeGreaterThanOrEqual(0);
    expect(sitesIdx).toBeGreaterThan(usageIdx);
    // 胶囊结构：三枚徽标、逐站点名各成一枚
    const capsules = html.match(/class="enhancement-sites-capsule"/g) || [];
    expect(capsules).toHaveLength(3);
    expect(html).toContain('<span class="enhancement-sites-capsule">JavDB</span>');
    expect(html).toContain('<span class="enhancement-sites-capsule">JavBus</span>');
    expect(html).toContain('<span class="enhancement-sites-capsule">MissAV</span>');
    // 旧纯文本形态负锁：`+` 连接串不再整串直出
    expect(html).not.toContain('JavDB + JavBus + MissAV');
  });

  it('括注说明保留为行内普通小字，逐字保真不吞字', () => {
    const html = renderToStaticMarkup(
      createElement(
        EnhancementFeatureCard,
        {
          title: '演员穿透',
          meta: { icon: '🎭', status: '可用', tone: 'available', effect: '测试效果', sites: 'JavDB + JavBus + MissAV（MissAV/JavBus 行位为推断形态，待真机转正）' },
        },
        createElement('button', { type: 'button' }, '开关'),
      ),
    );
    expect((html.match(/class="enhancement-sites-capsule"/g) || [])).toHaveLength(3);
    // 括注全文（含全角括号）原样保留，且不在胶囊内
    expect(html).toContain('<span class="enhancement-sites-note">（MissAV/JavBus 行位为推断形态，待真机转正）</span>');
    expect(html).not.toContain('<span class="enhancement-sites-capsule">（');
  });

  it('词表外站点名整体降级为纯文本（不吞字），无 effect 仅有 sites 也渲染；缺省不渲染该行', () => {
    const withSites = renderToStaticMarkup(
      createElement(
        EnhancementFeatureCard,
        {
          title: '去除原站广告',
          meta: { icon: '🚫', status: '可用', tone: 'available', sites: 'JavDB + JavBus' },
        },
        createElement('button', { type: 'button' }, '开关'),
      ),
    );
    expect(withSites).toContain('适用站点：');
    expect((withSites.match(/class="enhancement-sites-capsule"/g) || [])).toHaveLength(2);

    // 词表外口径（不适用/已弃用）：整体降级纯文本，信息逐字保留、无胶囊
    const fallback = renderToStaticMarkup(
      createElement(
        EnhancementFeatureCard,
        {
          title: '高清封面',
          meta: { icon: '🖼️', status: '已弃用', tone: 'neutral', effect: 'x', sites: '不适用（已弃用）' },
        },
        createElement('button', { type: 'button' }, '开关'),
      ),
    );
    expect(fallback).toContain('不适用（已弃用）');
    expect(fallback).not.toContain('enhancement-sites-capsule');

    // 混入词表外站点名（如新站 JavHome）：不猜测、整行降级
    const unknownSite = renderToStaticMarkup(
      createElement(
        EnhancementFeatureCard,
        {
          title: '未来卡',
          meta: { icon: '🔮', status: '可用', tone: 'available', sites: 'JavDB + JavHome' },
        },
        createElement('button', { type: 'button' }, '开关'),
      ),
    );
    expect(unknownSite).toContain('JavDB + JavHome');
    expect(unknownSite).not.toContain('enhancement-sites-capsule');

    const withoutSites = renderToStaticMarkup(
      createElement(
        EnhancementFeatureCard,
        {
          title: '测试卡片',
          meta: { icon: '✨', status: '可用', tone: 'available', effect: '测试效果' },
        },
        createElement('button', { type: 'button' }, '开关'),
      ),
    );
    expect(withoutSites).not.toContain('适用站点');
  });
});

describe('parseEnhancementSitesLine 站点串解析（11-20 胶囊）', () => {
  it('词表站点按 + 分隔拆胶囊，括注逐字保留', () => {
    expect(parseEnhancementSitesLine('JavDB')).toEqual({ capsules: ['JavDB'], note: '' });
    expect(parseEnhancementSitesLine('JavBus + MissAV')).toEqual({ capsules: ['JavBus', 'MissAV'], note: '' });
    expect(parseEnhancementSitesLine('JavDB + JavBus + MissAV')).toEqual({ capsules: ['JavDB', 'JavBus', 'MissAV'], note: '' });
    expect(parseEnhancementSitesLine('JavDB+JavBus')).toEqual({ capsules: ['JavDB', 'JavBus'], note: '' });
    expect(parseEnhancementSitesLine('JavDB（各镜像线路）')).toEqual({ capsules: ['JavDB'], note: '（各镜像线路）' });
    expect(parseEnhancementSitesLine('JavDB + JavBus（详情页原生磁链工具）')).toEqual({ capsules: ['JavDB', 'JavBus'], note: '（详情页原生磁链工具）' });
    expect(parseEnhancementSitesLine('JavDB + JavBus + MissAV（跨站身份键=站点前缀，归一口径待拍板）')).toEqual({
      capsules: ['JavDB', 'JavBus', 'MissAV'],
      note: '（跨站身份键=站点前缀，归一口径待拍板）',
    });
  });

  it('站点名大小写容错，胶囊按原文显示', () => {
    expect(parseEnhancementSitesLine('javdb + JAVBUS')).toEqual({ capsules: ['javdb', 'JAVBUS'], note: '' });
  });

  it('非词表形态整体降级返回 null（不吞字交回纯文本）', () => {
    expect(parseEnhancementSitesLine('不适用（已弃用）')).toBeNull();
    expect(parseEnhancementSitesLine('JavDB + JavHome')).toBeNull();
    expect(parseEnhancementSitesLine('JavDB 以及 JavBus')).toBeNull();
    expect(parseEnhancementSitesLine('JavDB +')).toBeNull();
    expect(parseEnhancementSitesLine('')).toBeNull();
  });
});
