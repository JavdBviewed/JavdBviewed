/**
 * @file enhancementCallout.test.ts
 * @description 增强设置页高亮框防漂移机判（11-20-generic-callout）：
 *   1) 增强页域内禁止再现「带 ✓/⚠️ 前缀的裸 input-description p」——状态/警示高亮必须走 AlertBox 共享原语；
 *   2) AlertBox 必须消费 dashboard 共享 .c-alert 体系且不得自带 css 文件（禁另起炉灶新框样式）；
 *   3) 演员穿透卡两条迁移行的文案逐字锁（copy lock）；
 *   4) alert.css 不得再引用全仓未定义的 space、font-size 等尺度类死 token。
 * @module apps/dashboard/pages/settings/enhancement
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));

const tabSources = [
  'ListTab.tsx',
  'VideoTab.tsx',
  'ActorTab.tsx',
  'OtherTab.tsx',
  'EnhancementFeatureTreePanel.tsx',
  'OrchestratorPageView.tsx',
].map((name) => [name, readFileSync(join(here, name), 'utf8')] as const);

const listTabSource = tabSources.find(([name]) => name === 'ListTab.tsx')![1];
const otherTabSource = readFileSync(join(here, 'OtherTab.tsx'), 'utf8');
const featureCardSource = readFileSync(join(here, 'EnhancementFeatureCard.tsx'), 'utf8');
const alertBoxSource = readFileSync(join(here, '..', 'shared', 'AlertBox.tsx'), 'utf8');
const alertCssSource = readFileSync(
  join(here, '..', '..', '..', '..', '..', 'dashboard', 'styles', '04-components', 'alert.css'),
  'utf8',
);

describe('增强页高亮框防漂移（11-20-generic-callout）', () => {
  it('增强页域内不存在带 ✓/⚠️ 前缀的裸 input-description p（必须走 AlertBox）', () => {
    for (const [name, src] of tabSources) {
      const bare = /<p className="input-description" role="note">\s*[✓⚠]/.test(src);
      expect(bare, `${name} 出现裸 ✓/⚠️ 高亮行，应改用共享 AlertBox`).toBe(false);
    }
  });

  it('演员穿透卡两行高亮经 AlertBox 渲染且文案逐字不变', () => {
    // 迁移形态锁：success 框承载 ✓ 行、warn 框承载 ⚠️ 行（icon=null：文本自带符号，不双图标）
    expect(listTabSource).toMatch(
      /<AlertBox\s+type="success"\s+icon=\{null\}>\s*✓ 开启后列表卡片将展示详情页解析出的真实演员/,
    );
    expect(listTabSource).toMatch(
      /<AlertBox\s+type="warn"\s+icon=\{null\}>\s*⚠️ 该功能会为可见卡片发起详情页网络请求/,
    );
    // 逐字 copy lock（✓ 行）
    expect(listTabSource).toContain('✓ 开启后列表卡片将展示详情页解析出的真实演员，「内容过滤」卡的「演员（列表）」行');
    expect(listTabSource).toContain('（隐藏未收藏 / 黑名单 / 未识别演员）与「影片类别过滤」据此判断，过滤准确性显著提升。');
    // 逐字 copy lock（⚠️ 行）
    expect(listTabSource).toContain('⚠️ 该功能会为可见卡片发起详情页网络请求，并解析 HTML、读写本地缓存，');
    expect(listTabSource).toContain('会增加列表处理的网络与 CPU 开销。结果缓存 7 天，失败 10 分钟后重试；');
    expect(listTabSource).toContain('解析失败时卡片保持原状。');
    // 类别过滤警示行同批迁移（同语义裸文本）
    expect(listTabSource).toMatch(
      /<AlertBox\s+type="warn"\s+icon=\{null\}>\s*⚠️ 演员穿透未启用/,
    );
    expect(listTabSource).toMatch(
      /<AlertBox\s+type="warn"\s+icon=\{null\}>\s*⚠️ 类别随「演员穿透」/,
    );
    expect(listTabSource).toContain('⚠️ 演员穿透未启用，当前影片类别过滤（已选');
    expect(listTabSource).toContain('开启「演员穿透」后自动生效（已选类别保留）。');
    expect(listTabSource).toContain('⚠️ 类别随「演员穿透」的详情页请求解析（同一请求，不另起），此功能会增加性能开销与源站的请求量。');
  });

  it('卡片风险提示与排序范围提示也走 AlertBox，旧类名不得回潮', () => {
    expect(featureCardSource).not.toContain('enhancement-risk-notice');
    expect(featureCardSource).toContain('title="调用限制提示"');
    expect(featureCardSource).toContain('{meta.riskNotice}');
    expect(otherTabSource).not.toContain('list-sorting-warning');
    expect(otherTabSource).toContain('<AlertBox type="warn">');
    expect(otherTabSource).toContain('这项能力只包含当前页面已显示的影片，不会抓取全部分页。');
  });

  it('AlertBox 必须消费共享 .c-alert 体系且不自带样式文件', () => {
    expect(alertBoxSource).toContain("'c-alert'");
    expect(alertBoxSource).toContain('c-alert--warning');
    expect(alertBoxSource).toContain('c-alert--error');
    expect(alertBoxSource).not.toMatch(/import\s+['"][^'"]*\.css['"]/);
  });

  it('alert.css 不得引用全仓未定义的尺度类死 token（色板/圆角/过渡 token 保持 var()）', () => {
    expect(alertCssSource).not.toMatch(/var\(--(space|font-size|font-weight|line-height)-/);
    // 共享色板 token 仍是唯一颜色来源
    expect(alertCssSource).toContain('var(--success-light)');
    expect(alertCssSource).toContain('var(--warning-light)');
  });
});
