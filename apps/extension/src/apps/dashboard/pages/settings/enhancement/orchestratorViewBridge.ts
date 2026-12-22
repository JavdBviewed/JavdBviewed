/**
 * @file orchestratorViewBridge.ts
 * @description 调度中心页面化桥接层：把遗留 modal 骨架整体搬入 React 内嵌视图（元素对象同一，
 * 按 ID 取元素的 TaskDetailsController/orchestrator 渲染逻辑零改动），并提供三档视图分段映射。
 * @module apps/dashboard/pages/settings/enhancement
 */

import { loadPartial } from '../../../../../dashboard/loaders/partialsLoader';
import { MODAL_INLINE_EMBED_ATTR } from '../../../../../dashboard/ui/modalScrollGuard';

export const ORCHESTRATOR_MODAL_ID = 'orchestratorModal';
export const ORCHESTRATOR_HOST_ID = 'orchestratorViewHost';
export const ORCHESTRATOR_HOME_ID = 'dashboard-modals-root';
export const ORCHESTRATOR_INLINE_CLASS = 'enh-orch-inline';
export const ORCHESTRATOR_TIMELINE_CLASS = 'enh-orch-timeline';
/** 骨架来源 partial（与 dashboard/modals/init.ts 的 ensureMounted 同源） */
export const ORCHESTRATOR_PARTIAL_NAME = 'modals/dashboard-modals.html';

export type OrchestratorSegMode = 'dag' | 'global' | 'timeline';

/**
 * 桥接层运行所需的容器 ID 全集（回归测试逐项断言存在且全局唯一，防搬漏白屏）：
 * enhancementSettingsActions 的 orchestratorElement 清单 + 指标表 15 列 + 任务明细弹窗核心 + 入口钮。
 */
export const REQUIRED_ORCHESTRATOR_DOM_IDS: readonly string[] = [
  // actions Object.assign 桥接面
  'orchestratorModal',
  'orchestratorModalContent',
  'orchestratorModalClose',
  'orchestratorCloseBtn',
  'orchestratorRefreshBtn',
  'orchestratorStopAllBtn',
  'orchestratorClearGlobalBtn',
  'orchestratorFullscreenBtn',
  'orchestratorCopyPhasesBtn',
  'orchestratorCopyTimelineBtn',
  'orchViewMode',
  'orchFilterStatus',
  'orchFilterPhase',
  'orchGlobalScope',
  'orchGlobalGrouping',
  'orchFilterSearch',
  'orchestratorPhases',
  'orchestratorTimeline',
  'orchestratorSummary',
  'orchestratorDag',
  'orchestratorGrid',
  'orchestratorLegend',
  'orchestratorConnectionStatus',
  // 指标表（fetchAndUpdateMetrics 按 ID 写入）
  'orchestratorMetricsTable',
  'metricTotalTasks',
  'metricCompletedTasks',
  'metricRunningTasks',
  'metricPendingTasks',
  'metricFailedTasks',
  'metricTimeoutTasks',
  'metricAvgDuration',
  'metricMaxDuration',
  'metricMinDuration',
  'metricTotalDuration',
  'metricBatchTotal',
  'metricBatchCompleted',
  'metricSubtaskTotal',
  'metricSubtaskCompleted',
  'metricSubtaskFailed',
  // 任务明细弹窗（任务详情入口，弹窗形态保留）
  'showTaskDetailsBtn',
  'taskDetailsModal',
  'taskDetailsModalClose',
  'taskDetailsSearch',
  'taskDetailsRefreshBtn',
  'taskDetailsTable',
  'taskDetailsTableBody',
  'taskDetailsCount',
];

/**
 * 内嵌模式下隐藏的遗留专属控件（关闭/全屏/底栏重复操作钮），
 * 由 React 调度工具栏与「← 返回增强设置」接管；ID 仍留在 DOM，控制器绑定不受影响。
 */
export const INLINE_HIDDEN_IDS: readonly string[] = [
  'orchestratorFullscreenBtn',
  'orchestratorModalClose',
  'orchestratorCloseBtn',
  'orchestratorRefreshBtn',
  'orchestratorStopAllBtn',
  'orchestratorClearGlobalBtn',
];

export interface OrchestratorMountResult {
  ok: boolean;
  reason?: 'modal-missing';
}

const DISPLAY_BACKUP_ATTR = 'data-enh-orch-prev-display';

/**
 * 最近一次进入的骨架活引用：React 18 删除子树时宿主节点先于 effect cleanup 出 document，
 * 单靠 getElementById 会查不到正在 detached 子树里的骨架（真链路集成测证实现场=骨架被吞）。
 * exit 凭此引用兜底救回；下次 enter 覆盖，不跨页面泄漏（仅持有一个元素引用）。
 */
let lastLiveModal: HTMLElement | null = null;

/** 优先取 document 内节点；不存在时回退活引用（可能处于 detached 子树，救回场景用）。 */
export function findLiveOrchestratorModal(): HTMLElement | null {
  return document.getElementById(ORCHESTRATOR_MODAL_ID) ?? lastLiveModal;
}

/** 控件可能随骨架处于 detached 子树：document 查不到时在骨架子树内找回。 */
function findInlineControl(modal: HTMLElement, id: string): HTMLElement | null {
  return document.getElementById(id) ?? modal.querySelector<HTMLElement>(`#${id}`);
}

/**
 * 每次进入自愈：确保 #orchestratorModal 骨架在 DOM。
 * 背景：partialsLoader.ensureMounted 以 dataset.partialLoaded/childElementCount 做一次性标记，
 * modals/init.ts 的幂等校验清单也不含 orchestratorModal —— 骨架一旦随 React 宿主销毁
 * （离开页面时宿主子树被卸载/innerHTML 清空），全局没有任何路径会重新注入它。
 * 这里不依赖任何"只注入一次"标记：缺失即从 partial 源重新解析，且只搬 #orchestratorModal
 * 单节点进 home（幂等，不重复其余模态），home 也缺失时补建容器。
 */
export async function ensureOrchestratorSkeleton(): Promise<boolean> {
  if (document.getElementById(ORCHESTRATOR_MODAL_ID)) return true;
  const html = await loadPartial(ORCHESTRATOR_PARTIAL_NAME);
  if (!html) return false;
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const fresh = tpl.content.getElementById(ORCHESTRATOR_MODAL_ID);
  if (!fresh) return false;
  let home = document.getElementById(ORCHESTRATOR_HOME_ID);
  if (!home) {
    home = document.createElement('div');
    home.id = ORCHESTRATOR_HOME_ID;
    document.body.appendChild(home);
  }
  home.appendChild(fresh);
  return !!document.getElementById(ORCHESTRATOR_MODAL_ID);
}

/** 把 #orchestratorModal 子树搬进 React 宿主容器并切换为内嵌形态（幂等；骨架缺失先自愈）。 */
export async function enterOrchestratorInlineView(host: HTMLElement): Promise<OrchestratorMountResult> {
  let modal = document.getElementById(ORCHESTRATOR_MODAL_ID);
  if (!modal) {
    const healed = await ensureOrchestratorSkeleton();
    modal = document.getElementById(ORCHESTRATOR_MODAL_ID);
    if (!healed || !modal) return { ok: false, reason: 'modal-missing' };
  }
  if (modal.parentElement === host && modal.classList.contains(ORCHESTRATOR_INLINE_CLASS)) {
    lastLiveModal = modal;
    return { ok: true };
  }
  host.appendChild(modal);
  lastLiveModal = modal;
  host.setAttribute('data-enh-orch-host', '1'); // 救援判据锚点：模块级 id 常量，测试替身语境同样可用
  modal.classList.remove('hidden');
  modal.classList.add(ORCHESTRATOR_INLINE_CLASS);
  // 搬进正文后不再遮挡视口；标记给全局滚动守卫，避免页面被 background 滚动锁钉死。
  modal.setAttribute(MODAL_INLINE_EMBED_ATTR, '1');
  for (const id of INLINE_HIDDEN_IDS) {
    const el = document.getElementById(id) as HTMLElement | null;
    if (!el || el.hasAttribute(DISPLAY_BACKUP_ATTR)) continue;
    el.setAttribute(DISPLAY_BACKUP_ATTR, el.style.display);
    el.style.display = 'none';
  }
  return { ok: true };
}

/** 是否处于内嵌（调度中心页面化）形态。 */
export function isOrchestratorInline(): boolean {
  const modal = document.getElementById(ORCHESTRATOR_MODAL_ID);
  return !!modal && modal.classList.contains(ORCHESTRATOR_INLINE_CLASS);
}

/** 搬回 #dashboard-modals-root 并恢复弹窗隐藏语义（home 缺失时留在原位仅加 hidden）。 */
export function exitOrchestratorInlineView(): void {
  // document 查空但活引用处于 detached 子树（React 删除先于 cleanup 的时序现场）→ 救回再搬
  const modal = document.getElementById(ORCHESTRATOR_MODAL_ID)
    ?? (lastLiveModal && lastLiveModal.isConnected === false ? lastLiveModal : null);
  if (!modal) return;
  modal.classList.remove(ORCHESTRATOR_INLINE_CLASS);
  modal.classList.remove(ORCHESTRATOR_TIMELINE_CLASS);
  modal.removeAttribute(MODAL_INLINE_EMBED_ATTR);
  modal.classList.remove('visible');
  modal.classList.add('hidden');
  for (const id of INLINE_HIDDEN_IDS) {
    const el = findInlineControl(modal, id);
    if (!el || !el.hasAttribute(DISPLAY_BACKUP_ATTR)) continue;
    el.style.display = el.getAttribute(DISPLAY_BACKUP_ATTR) || '';
    el.removeAttribute(DISPLAY_BACKUP_ATTR);
  }
  const home = document.getElementById(ORCHESTRATOR_HOME_ID);
  if (home && modal.parentElement !== home) {
    home.appendChild(modal);
  }
}

/**
 * 三档视图分段 → 真 orchViewMode select（时间线并入第三档：select 落 global，
 * 由内嵌 CSS 单列聚焦 #orchestratorTimeline）。切换后派发 change 走遗留 mode 监听链。
 */
export function applyOrchestratorSegMode(mode: OrchestratorSegMode): void {
  const modal = document.getElementById(ORCHESTRATOR_MODAL_ID);
  if (!modal || !modal.classList.contains(ORCHESTRATOR_INLINE_CLASS)) return;
  const select = document.getElementById('orchViewMode') as HTMLSelectElement | null;
  if (select) {
    select.value = mode === 'timeline' ? 'global' : mode;
    select.dispatchEvent(new Event('change'));
  }
  modal.classList.toggle(ORCHESTRATOR_TIMELINE_CLASS, mode === 'timeline');
}
