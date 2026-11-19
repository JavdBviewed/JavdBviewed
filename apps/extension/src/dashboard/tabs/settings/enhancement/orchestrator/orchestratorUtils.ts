import { PHASE_TITLE } from './orchestratorDesign';
import type { OrchestratorDesignTask } from './orchestratorDesign';

export type OrchestratorTimelineFilter = {
  status: 'all' | 'running' | 'done' | 'error' | 'scheduled' | 'registered' | 'queued' | 'leased' | 'paused' | 'canceled';
  phase: 'all' | 'critical' | 'high' | 'deferred' | 'idle';
  keyword: string;
};

export function getDesignTaskMeta(tasks: OrchestratorDesignTask[], label: string): OrchestratorDesignTask | null {
  return tasks.find(task => task.label === label) || null;
}

export function getTimelineFilters(statusValue?: string, phaseValue?: string, keywordValue?: string): OrchestratorTimelineFilter {
  const status = (statusValue || 'all') as OrchestratorTimelineFilter['status'];
  const phase = (phaseValue || 'all') as OrchestratorTimelineFilter['phase'];
  const keyword = (keywordValue || '').trim().toLowerCase();
  return { status, phase, keyword };
}

/** 阶段枚举 → 「中文（english）」括注式显示文案；未知值回退原值（数据回退，非文案英文） */
export function getPhaseDisplayLabel(phase: string | undefined | null): string {
  if (!phase) return '-';
  return (PHASE_TITLE as Record<string, string>)[phase] || phase;
}

/** 任务来源枚举 → 中文；未知值回退原值 */
export function getSourceLabel(source: string | undefined | null): string {
  if (!source) return '-';
  const map: Record<string, string> = {
    video: '影片',
    actor: '演员',
    list: '列表',
    global: '全局',
  };
  return map[source] || source;
}

/** 可见性策略枚举 → 「中文（english）」括注式；未知值回退原值 */
export function getVisibilityPolicyLabel(policy: string | undefined | null): string {
  if (!policy || policy === 'unknown') return '未知';
  const map: Record<string, string> = {
    foreground_first: '前台优先（foreground_first）',
    background_allowed: '允许后台（background_allowed）',
    background_throttled: '后台降频（background_throttled）',
    foreground_only: '仅前台（foreground_only）',
  };
  return map[policy] || policy;
}
