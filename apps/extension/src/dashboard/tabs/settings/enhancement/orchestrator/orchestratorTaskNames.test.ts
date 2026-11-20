/**
 * @vitest-environment jsdom
 * @file orchestratorTaskNames.test.ts
 * @description 调度中心任务名中文显示回归（11-20-orch-task-names）：
 * ① 覆盖率机判——全部注册任务 ID 必须经 taskDisplayName 得到中文名（防新增任务未登记漂移，红线即红）；
 * ② 渲染断言——DAG 节点 / 时间线任务列 / 全局阶段卡以中文名为主，悬停 title 保留原始 ID（诊断口径）。
 * @module dashboard/tabs/settings/enhancement/orchestrator
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { taskDisplayName } from '../taskLabelCatalog';
import {
  renderOrchestratorPhases,
  renderOrchestratorTimeline,
  renderOrchestratorDag,
} from './orchestratorRender';
import { getStatusLabel } from './orchestratorData';

const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = join(here, '..', '..', '..', '..', '..');

// —— ① 覆盖率机判：静态扫描任务注册位点的 label 字面量 ——

/** 任务 ID 形态 label 的注册/声明文件（新增注册文件须同步登记到这里） */
const TASK_REGISTRATION_FILES = [
  'apps/content/javdbContent.ts',
  'features/videoDetail/pageHandler.ts',
  'features/videoDetail/enhancer.ts',
  'features/drive115/content/index.ts',
  'features/actorEnhancement/actorEnhancementManager.ts',
  'features/contentFilter/contentFilterManager.ts',
  'features/insights/contentCollector.ts',
  'features/privacy/content/index.ts',
  'dashboard/tabs/settings/enhancement/orchestrator/orchestratorDesign.ts',
];

/**
 * 显式回退白名单：允许保持原始 ID 显示的任务（语义不明确/纯调试任务）。
 * 当前应为空——所有真实任务都要求中文登记；确需豁免时在此注明理由。
 */
const FALLBACK_WHITELIST = new Set<string>([
  // 'example:task', // 理由：……
]);

/** 提取 `label: 'x'` / `label: "x"` / `label: \`x\``（模板段从 ${ 截断，去尾冒号） */
function extractTaskIds(source: string): string[] {
  const ids: string[] = [];
  const re = /(?:^|[^A-Za-z0-9_$.])label:\s*(['"`])([^'"`]*)\1/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) {
    const raw = m[2].split('${')[0].replace(/:+$/, '');
    // 仅任务 ID 形态（小写驼峰段:…），排除 UI 文案/动态残片
    if (/^[a-z][a-zA-Z0-9]*(:[a-zA-Z0-9_-]+)+$/.test(raw)) ids.push(raw);
  }
  return ids;
}

describe('调度中心任务名：注册 ID 全集必须有中文显示名（防漂移）', () => {
  const allIds = new Set<string>();
  for (const rel of TASK_REGISTRATION_FILES) {
    const source = readFileSync(join(srcRoot, rel), 'utf8');
    for (const id of extractTaskIds(source)) allIds.add(id);
  }

  it('扫描到足够量的任务 ID（防提取正则静默失效）', () => {
    expect(allIds.size).toBeGreaterThanOrEqual(40);
  });

  it('每个注册任务 ID 都能映射出中文名（否则须进显式回退白名单）', () => {
    const uncovered = [...allIds]
      .filter((id) => !FALLBACK_WHITELIST.has(id) && taskDisplayName(id) === id)
      .sort();
    expect(uncovered, `以下任务 ID 未在 taskLabelCatalog 登记中文显示名: ${uncovered.join(', ')}`).toHaveLength(0);
  });

  it('抽样验证已知任务确实在扫描集中（口径锚点）', () => {
    for (const probe of [
      'videoEnhancement:runCover',
      'enhancementUI:showLoadingIndicator',
      'actorRemarks:actorPage',
      'list:observe:init',
      'contentFilter:initialize',
      'drive115:push',
      'ui:site-ad-removal',
      'emby:badge',
    ]) {
      expect(allIds.has(probe), `扫描遗漏了已注册任务 ${probe}`).toBe(true);
    }
  });
});

// —— ② 渲染断言：三视图任务名中文 + 悬停原 ID ——

function makeHost(keyword = '') {
  const sink = { innerHTML: '' };
  return {
    sink,
    orchViewModeSel: { value: 'global' },
    getTimelineFilters: () => ({ status: 'all', phase: 'all', keyword }),
    getStatusLabel: (s: string) => getStatusLabel(s),
    getTaskDescription: (l: string) => taskDisplayName(l),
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
    getDesignTaskMeta: () => null,
  } as any;
}

describe('调度中心任务名：DAG 节点', () => {
  it('节点名显示中文，title 悬停保留原始 ID 与依赖', () => {
    const host = makeHost();
    renderOrchestratorDag(host, [
      {
        phase: 'critical', label: 'videoEnhancement:runCover', priority: 6,
        source: 'video', enabled: true, dependsOn: ['videoEnhancement:initCore'],
      },
    ] as any);
    const html = host.sink.innerHTML;
    expect(html).toContain('<span>影片页封面增强</span>');
    expect(html).toContain('videoEnhancement:runCover'); // title 保留原 ID
    expect(html).not.toMatch(/<span>videoEnhancement:runCover<\/span>/); // 主名不再是裸 ID
    // 子步骤节点走父级回退
    const host2 = makeHost();
    renderOrchestratorDag(host2, [
      {
        phase: 'idle', label: 'videoEnhancement:translateCurrentTitle:request', priority: 3,
        source: 'video', enabled: true,
      },
    ] as any);
    expect(host2.sink.innerHTML).toContain('视频增强-标题定点翻译 · request');
  });
});

describe('调度中心任务名：时间线任务列', () => {
  it('任务列中文主名 + 小字原始 ID，行 title 保留原始 ID', () => {
    const host = makeHost();
    renderOrchestratorTimeline(host, [
      { phase: 'critical', label: 'list:observe:init', status: 'running', ts: 12.3, durationMs: 5 },
    ]);
    const html = host.sink.innerHTML;
    expect(html).toContain('<div class="label-main">列表页观察器初始化</div>');
    expect(html).toContain('title="list:observe:init"');
    expect(html).toContain('<div class="label-desc">list:observe:init</div>');
  });

  it('关键词搜索可用中文任务名命中', () => {
    const host = makeHost('封面');
    renderOrchestratorTimeline(host, [
      { phase: 'high', label: 'videoEnhancement:runCover', status: 'done', ts: 1, durationMs: 2 },
      { phase: 'idle', label: 'passwordHelper:init', status: 'done', ts: 2, durationMs: 1 },
    ]);
    const html = host.sink.innerHTML;
    expect(html).toContain('影片页封面增强');
    expect(html).not.toContain('密码助手初始化');
  });
});

describe('调度中心任务名：全局阶段卡', () => {
  it('任务名显示中文，行 title 保留原始 ID', () => {
    const host = makeHost();
    renderOrchestratorPhases(host, {
      critical: [], high: ['emby:badge'], deferred: ['enhancementUI:showLoadingIndicator'], idle: [],
    } as any);
    const html = host.sink.innerHTML;
    expect(html).toContain('<span class="task-label">Emby/Jellyfin 徽标增强</span>');
    expect(html).toContain('title="emby:badge');
    expect(html).toContain('增强加载提示显示');
    expect(html).not.toMatch(/task-label">emby:badge</);
  });

  it('未登记 ID 回退原样显示（不造假名）', () => {
    const host = makeHost();
    renderOrchestratorPhases(host, { critical: ['brandNewTask:init'], high: [], deferred: [], idle: [] } as any);
    expect(host.sink.innerHTML).toContain('<span class="task-label">brandNewTask:init</span>');
  });
});
