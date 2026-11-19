/**
 * @file OrchestratorPageView.tsx
 * @description 调度中心页面化视图：React 调度工具栏（视图分段/刷新/导出诊断/危险两步确认）+
 * 遗留 modal 骨架内嵌宿主（挂载时整体搬入、卸载时搬回，逻辑层按 ID 的渲染与控制器零改动）。
 * @module apps/dashboard/pages/settings/enhancement
 */
import { createElement, useEffect, useRef, useState } from 'react';
import {
  applyOrchestratorSegMode,
  enterOrchestratorInlineView,
  exitOrchestratorInlineView,
  isOrchestratorInline,
  ORCHESTRATOR_MODAL_ID,
  type OrchestratorSegMode,
} from './orchestratorViewBridge';
import {
  closeEnhancementOrchestratorView,
  copyOrchestratorPhasesText,
  copyOrchestratorTimelineText,
  exportOrchestrationDiagnostics,
  openEnhancementOrchestrator,
  refreshEnhancementOrchestratorNow,
  stopAllOrchestratorTasks,
  clearOrchestratorGlobalState,
} from './enhancementSettingsActions';

const SEG_OPTIONS: Array<{ mode: OrchestratorSegMode; text: string }> = [
  { mode: 'dag', text: 'DAG 拓扑' },
  { mode: 'global', text: '全局' },
  { mode: 'timeline', text: '时间线' },
];

const DANGER_RESET_MS = 4000;

export function OrchestratorPageView() {
  const hostRef = useRef<HTMLDivElement>(null);
  const [seg, setSeg] = useState<OrchestratorSegMode>('dag');
  const segRef = useRef(seg);
  segRef.current = seg;
  const [mountError, setMountError] = useState<string | null>(null);
  const [armed, setArmed] = useState<null | 'stop-all' | 'clear-global'>(null);
  const armedTimerRef = useRef<number | undefined>(undefined);
  const [exportOpen, setExportOpen] = useState(false);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let cancelled = false;
    // enter 内部含骨架自愈（可能异步重注入），期间若被卸载则就地搬回，不留挂
    void (async () => {
      const result = await enterOrchestratorInlineView(host);
      if (cancelled) {
        if (result.ok) exitOrchestratorInlineView();
        return;
      }
      if (!result.ok) {
        setMountError('未找到编排骨架容器（dashboard modals 未完成注入），请刷新页面重试。');
        return;
      }
      setMountError(null);
      try {
        await openEnhancementOrchestrator();
        if (!cancelled) applyOrchestratorSegMode(segRef.current);
      } catch {
        // 桥接初始化失败：吞 rejection（防 unhandled rejection 崩运行时），
        // 展示错误条并回退骨架，不留下半初始化状态。
        if (!cancelled) {
          setMountError('调度中心初始化失败，请刷新页面重试。');
          exitOrchestratorInlineView();
        }
      }
    })();
    return () => {
      cancelled = true;
      void closeEnhancementOrchestratorView();
      exitOrchestratorInlineView();
    };
  }, []);

  // 删除救援（11-19 返回按钮真链路测实证）：React 18 删除子树时宿主可能先于 effect
  // cleanup 出 document，骨架会随子树悬空被吞。挂载期内监听 document 删除事件，
  // 凡被摘出节点含 #orchestratorModal 即刻 exit 救回；cleanup 里先 takeRecords
  // 同步消费未派发记录（React 删除与 cleanup 同帧），再兜底 exit 一次。
  useEffect(() => {
    const rescueRemoved = (node: Node) => {
      // 判据精确到「宿主被摘出 document」：enter 期 home→host 合法移动移除的是 modal 本身
      // （非 host 子树），不触发救援；React 删除子树时 removed 根必含 host（modal 是其子节点）。
      if (!(node instanceof HTMLElement)) return;
      const hostSwept = node.matches?.('[data-enh-orch-host]') === true || node.querySelector('[data-enh-orch-host]') !== null;
      if (!hostSwept) return;
      if (!isOrchestratorInline()) return; // 仅内嵌语境救援，遗留弹窗语境行为不动
      const modal = document.getElementById(ORCHESTRATOR_MODAL_ID);
      if (modal?.isConnected) return; // 已重挂回 document 则无需救援
      exitOrchestratorInlineView();
    };
    const consume = (records: MutationRecord[]) => {
      for (const record of records) record.removedNodes.forEach(rescueRemoved);
    };
    const observer = new MutationObserver(consume);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      consume(observer.takeRecords());
      observer.disconnect();
      exitOrchestratorInlineView();
    };
  }, []);

  useEffect(() => () => window.clearTimeout(armedTimerRef.current), []);

  const chooseSeg = (mode: OrchestratorSegMode) => {
    setSeg(mode);
    applyOrchestratorSegMode(mode);
  };

  const disarm = () => {
    window.clearTimeout(armedTimerRef.current);
    armedTimerRef.current = undefined;
    setArmed(null);
  };

  const clickDanger = (target: 'stop-all' | 'clear-global') => {
    if (armed === target) {
      disarm();
      void (target === 'stop-all' ? stopAllOrchestratorTasks() : clearOrchestratorGlobalState());
      return;
    }
    setArmed(target);
    window.clearTimeout(armedTimerRef.current);
    armedTimerRef.current = window.setTimeout(disarm, DANGER_RESET_MS);
  };

  const exportItems = [
    { text: '复制任务清单（按阶段）', run: copyOrchestratorPhasesText },
    { text: '复制事件时间线', run: copyOrchestratorTimelineText },
    { text: '导出诊断包 JSON', run: () => exportOrchestrationDiagnostics() },
  ];

  return (
    <div id="enhancementOrchestratorView" className="enh-v4-orch enh-v4-orch-view" data-enh-v4="orch-view">
      <div className="enh-v4-orchbar" data-enh-v4="orch-bar">
        <div
          className="enh-v4-orch-seg"
          role="radiogroup"
          aria-label="调度视图模式"
          data-enh-orch-seg-group=""
        >
          {SEG_OPTIONS.map((opt) => (
            <button
              key={opt.mode}
              type="button"
              role="radio"
              aria-checked={seg === opt.mode}
              className={seg === opt.mode ? 'is-active' : ''}
              data-enh-orch-seg={opt.mode}
              onClick={() => chooseSeg(opt.mode)}
            >
              {opt.text}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="enh-v4-orch-iconbtn"
          data-enh-orch-refresh=""
          title="刷新（数据每 5 秒自动更新，此为手动即时刷新）"
          aria-label="立即刷新"
          onClick={() => void refreshEnhancementOrchestratorNow()}
        >
          ↻
        </button>
        <div className="enh-v4-orch-export">
          <button
            type="button"
            className="enh-v4-orch-ghostbtn"
            data-enh-orch-export-toggle=""
            aria-expanded={exportOpen}
            onClick={() => setExportOpen((v) => !v)}
          >
            导出诊断 ⌄
          </button>
          {exportOpen ? (
            <div className="enh-v4-orch-export-menu" data-enh-orch-export-menu="">
              {exportItems.map((item) => (
                <button
                  key={item.text}
                  type="button"
                  data-enh-orch-export-item=""
                  onClick={() => {
                    setExportOpen(false);
                    void item.run();
                  }}
                >
                  {item.text}
                </button>
              ))}
            </div>
          ) : null}
        </div>
        <span className="enh-v4-orch-spacer" />
        <span className="enh-v4-orch-vdiv" aria-hidden="true" />
        <div className="enh-v4-orch-danger" data-enh-orch-danger-group="">
          <button
            type="button"
            className="enh-v4-orch-dangerbtn"
            data-enh-orch-danger="stop-all"
            data-enh-orch-armed={armed === 'stop-all' ? '1' : undefined}
            title="停止当前所有活动任务（需二次确认）"
            onClick={() => clickDanger('stop-all')}
          >
            {armed === 'stop-all' ? '确认停止？' : '停止全部'}
          </button>
          <button
            type="button"
            className="enh-v4-orch-dangerbtn"
            data-enh-orch-danger="clear-global"
            data-enh-orch-armed={armed === 'clear-global' ? '1' : undefined}
            title="清空全局任务快照与持久化状态（需二次确认）"
            onClick={() => clickDanger('clear-global')}
          >
            {armed === 'clear-global' ? '确认清空？' : '清空全局'}
          </button>
        </div>
      </div>
      {mountError ? (
        <p className="enh-v4-orch-error" data-enh-orch-error="">
          {mountError}
        </p>
      ) : null}
      <div ref={hostRef} id="orchestratorViewHost" className="enh-v4-orch-host" data-enh-v4="orch-host" />
    </div>
  );
}
