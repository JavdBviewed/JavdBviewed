/**
 * @vitest-environment jsdom
 * @file orchestratorI18n.test.ts
 * @description 调度中心页面化可见文案中英文统一回归（11-19-orch-polish ①）：
 * 用户可见位点必须以中文为主形态「中文（english）」，英文裸值仅允许出现在括注/title/数据回退。
 * @module dashboard/tabs/settings/enhancement/orchestrator
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  PHASE_TITLE,
  renderOrchestratorTimeline,
  renderOrchestratorPhases,
  renderOrchestratorDag,
  updateOrchestratorLegend,
} from './orchestratorRender';
import { buildGlobalTaskDetail, getStatusLabel, getWaitReasonLabel } from './orchestratorData';

const here = dirname(fileURLToPath(import.meta.url));
const modalsPartialSource = readFileSync(
  join(here, '..', '..', '..', '..', 'partials', 'modals', 'dashboard-modals.html'),
  'utf8',
);

function makeHost() {
  const sink = { innerHTML: '' };
  return {
    sink,
    orchViewModeSel: { value: 'global' },
    getTimelineFilters: () => ({ status: 'all', phase: 'all', keyword: '' }),
    getStatusLabel: (s: string) => getStatusLabel(s),
    getTaskDescription: () => '',
    ensureOrchestratorLocalStyles: () => {},
    orchestratorTimeline: {
      classList: { toggle: () => {} },
      scrollTop: 0,
      scrollHeight: 0,
      set innerHTML(v: string) { sink.innerHTML = v; },
      get innerHTML() { return sink.innerHTML; },
    },
    orchestratorPhases: {
      set innerHTML(v: string) { sink.innerHTML = v; },
      get innerHTML() { return sink.innerHTML; },
    },
    orchestratorDag: {
      set innerHTML(v: string) { sink.innerHTML = v; },
      get innerHTML() { return sink.innerHTML; },
    },
    orchestratorLegend: {
      set innerHTML(v: string) { sink.innerHTML = v; },
      get innerHTML() { return sink.innerHTML; },
    },
    getDesignTaskMeta: (label: string) => (label === 'listEnhancement:init' ? { priority: 7, source: 'list' } : null),
  } as any;
}

describe('调度中心 i18n：阶段筛选 option（骨架静态文案）', () => {
  it('orchFilterPhase 四个阶段 option 显示中文括注式，value 保持英文枚举', () => {
    for (const [value, title] of Object.entries(PHASE_TITLE)) {
      expect(
        modalsPartialSource,
        `阶段 option 未按中文括注式渲染: ${value}`,
      ).toContain(`<option value="${value}">${title}</option>`);
    }
    // 弹窗语境 value 不变（筛选逻辑零改动）
    expect(modalsPartialSource).toContain('<option value="all">全部</option>');
  });
});

describe('调度中心 i18n：时间线/图例/全局详情渲染', () => {
  it('时间线阶段列渲染中文括注式，不再出现裸英文枚举单元格', () => {
    const host = makeHost();
    renderOrchestratorTimeline(host, [
      { phase: 'critical', label: 'list:observe:init', status: 'running', ts: 12.3, durationMs: 5 },
    ]);
    const html = host.sink.innerHTML;
    expect(html).toContain('<div class="col phase">关键（critical）</div>');
    expect(html).not.toMatch(/<div class="col phase">critical<\/div>/);
    // 未知阶段值回退原样（数据回退，非文案英文）
    const host2 = makeHost();
    renderOrchestratorTimeline(host2, [
      { phase: 'mystery', label: 'x:y', status: 'running', ts: 1.0, durationMs: 1 },
    ]);
    expect(host2.sink.innerHTML).toContain('<div class="col phase">mystery</div>');
  });

  it('全局视图图例阶段行为中文括注式（英文仅括注）', () => {
    const host = makeHost();
    updateOrchestratorLegend(host, 'global');
    const html = host.sink.innerHTML;
    expect(html).toContain('关键（critical）');
    expect(html).toContain('优先（high）');
    expect(html).toContain('延迟（deferred）');
    expect(html).toContain('空闲（idle）');
    expect(html).not.toMatch(/<strong>critical<\/strong>/);
    expect(html).not.toMatch(/<strong>high<\/strong>/);
  });

  it('全局任务详情：阶段/策略中文括注式，未知值回退原样', () => {
    const now = Date.now();
    const html = buildGlobalTaskDetail({
      status: 'leased',
      waitReason: 'higher-priority-wait',
      priority: 6,
      phase: 'high',
      cost: 2,
      visibilityPolicy: 'background_allowed',
      retryCount: 0,
      retryLimit: 2,
      heartbeatTs: now - 5000,
      tabId: 7,
    });
    expect(html).toContain('阶段=优先（high）');
    expect(html).toContain('policy=允许后台（background_allowed）');
    expect(html).toContain('等待更高优先级任务');
    expect(html).toContain('状态: 已租约');
    const unknown = buildGlobalTaskDetail({
      status: 'queued',
      waitReason: 'none',
      phase: 'mystery',
      visibilityPolicy: 'weird_policy',
    });
    expect(unknown).toContain('阶段=mystery');
    expect(unknown).toContain('policy=weird_policy');
  });
});

describe('调度中心 i18n：来源标签（phases 卡与 DAG 列卡）', () => {
  it('已注册任务卡 task-meta 来源中文呈现', () => {
    const host = makeHost();
    renderOrchestratorPhases(host, { critical: [], high: ['listEnhancement:init'], deferred: [], idle: [] } as any);
    const html = host.sink.innerHTML;
    expect(html).toContain('P7 · 列表');
    expect(html).not.toMatch(/task-meta">P7 · list</);
  });

  it('DAG 节点 meta 来源中文呈现', () => {
    const host2 = makeHost();
    renderOrchestratorDag(host2, [
      { phase: 'critical', label: 'superRankingNav:init', priority: 9, source: 'global', enabled: true } as any,
    ]);
    const html = host2.sink.innerHTML;
    expect(html).toContain('P9 · 全局');
    expect(html).not.toMatch(/dnode-meta">P9 · global/);
  });
});

describe('调度中心 i18n：既有词表防回退锁', () => {
  it('10 状态中文与等待原因词表保持（演示基线）', () => {
    const pairs: Array<[string, string]> = [
      ['registered', '已注册'], ['queued', '排队中'], ['leased', '已租约'], ['running', '运行中'],
      ['paused', '已暂停'], ['canceled', '已取消'], ['done', '已完成'], ['error', '错误'],
      ['scheduled', '已排程'], ['stale', '失联'],
    ];
    for (const [en, zh] of pairs) expect(getStatusLabel(en)).toBe(zh);
    expect(getWaitReasonLabel('tab-hidden')).toBe('页面隐藏');
    expect(getWaitReasonLabel('bucket:fc1')).toBe('配额占满(fc1)');
    expect(getWaitReasonLabel('page-refresh-replaced')).toBe('页面刷新替换');
  });
});
