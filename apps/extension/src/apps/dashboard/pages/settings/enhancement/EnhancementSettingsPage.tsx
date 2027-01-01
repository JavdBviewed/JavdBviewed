/**
 * @file EnhancementSettingsPage.tsx
 * @description 功能增强设置 React 全页（列表/影片/演员/其他）
 * @module apps/dashboard/pages/settings/enhancement
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../../../../../ui/primitives/Button/Button';
import { Input } from '../../../../../ui/primitives/Input/Input';
import { SettingField } from '../../../../../ui/patterns/SettingField/SettingField';
import { SettingSelect } from '../../../../../ui/patterns/SettingSelect/SettingSelect';
import { SettingToggleRow } from '../../../../../ui/patterns/SettingToggleRow/SettingToggleRow';
import type { KeywordFilterRule } from '../../../../../types';
import { SettingsPageFrame } from '../shared/settingsPageFrame';
import { SettingsHighlightNotice } from '../shared/SettingsHighlightNotice';
import { useDebouncedSettingsSave } from '../shared/settingsPersist';
import './enhancementSettingsPage.css';
import {
  loadEnhancementSettingsForm,
  loadLastAppliedActorTags,
  persistEnhancementForm,
  readAiSelectedModelLabel,
  clearLastAppliedActorTags,
  toast,
} from './enhancementSettingsActions';
import {
  DEFAULT_ENHANCEMENT_SETTINGS_FORM,
  removeFilterRuleAt,
  setFilterRuleEnabled,
  type EnhancementSettingsFormState,
  type EnhancementSubtab,
} from './enhancementSettingsModel';
import {
  ENHANCEMENT_FEATURE_TREE,
  ORCH_ANCHOR_HASH,
  encodeFeatureHash,
  findFeatureNodeBySlug,
  findFeatureNodeByTitle,
  getFeaturePriorityBadge,
  parseEnhancementHash,
  toDashboardHash,
} from './enhancementFeatureTree';
import {
  ENHANCEMENT_ACTIVATE_SUBTAB_EVENT,
  type EnhancementSubtabActivationDetail,
} from '../../../../../features/settingsSearch/domain/enhancementActivation';
import {
  appendSettingsChangeLog,
  clearSettingsChangeLog,
  readSettingsChangeLog,
  type SettingsChangeEntry,
} from './settingsChangeLog';
import { EnhancementFeatureTreePanel } from './EnhancementFeatureTreePanel';
import { ENHANCEMENT_STAGE_CARD_CONTEXT } from './EnhancementFeatureCard';
import { OrchestratorPageView } from './OrchestratorPageView';
import { SettingsChangeLogBar } from './SettingsChangeLogBar';

const AUTO_SAVE_MS = 1000;

import { ListTab } from './ListTab';
import { VideoTab } from './VideoTab';
import { ActorTab } from './ActorTab';
import { OtherTab } from './OtherTab';

const ENHANCEMENT_SUBTAB_IDS = ['list', 'video', 'actor', 'other'] as const;

/**
 * 从当前 hash 解析 enhancement 子页签（如 #tab-settings/enhancement-settings/list）。
 * 供跨页跳转精准定位子页签；无效或缺失时返回 null。
 */
function readSubtabFromHash(): EnhancementSubtab | null {
  try {
    const parts = window.location.hash.replace(/^#\/?tab-settings\//, '').split('/');
    if (parts[0] !== 'enhancement-settings') return null;
    const candidate = parts[1];
    if (candidate && (ENHANCEMENT_SUBTAB_IDS as readonly string[]).includes(candidate)) {
      return candidate as EnhancementSubtab;
    }
  } catch {
    /* ignore */
  }
  return null;
}

/** 旧子页签深链/localStorage 记忆 → 该组第一卡（V4 无页签，落到组内首卡）。 */
function legacySubtabToSlug(subtab: EnhancementSubtab): string {
  return ENHANCEMENT_FEATURE_TREE.find((node) => node.tabId === subtab)?.slug ?? ENHANCEMENT_FEATURE_TREE[0].slug;
}

function readInitialSlug(): string {
  const fromHash = readSubtabFromHash();
  if (fromHash) return legacySubtabToSlug(fromHash);
  try {
    const last = localStorage.getItem('enhancementSubtab') as EnhancementSubtab | null;
    if (last === 'list' || last === 'video' || last === 'actor' || last === 'other') {
      return legacySubtabToSlug(last);
    }
  } catch {
    /* ignore */
  }
  return ENHANCEMENT_FEATURE_TREE[0].slug;
}

function stageMasterState(form: EnhancementSettingsFormState, node: (typeof ENHANCEMENT_FEATURE_TREE)[number]): string {
  // disabled：功能整体停用（如站点外观包），状态位不得再显示「已开启/恒开」
  if (node.switchMode === 'disabled') return '已停用';
  if (node.switchMode === 'alwaysOn') return '恒开';
  if (node.switchMode === 'external') return '后端控制';
  if (!node.masterKey) return '无主开关';
  const value = form[node.masterKey as keyof EnhancementSettingsFormState];
  if (typeof value === 'boolean') return value ? '已开启' : '已关闭';
  return '子开关控制';
}

function countEnabledFeatures(form: EnhancementSettingsFormState): number {
  return ENHANCEMENT_FEATURE_TREE.filter((node) => {
    if (node.switchMode === 'disabled') return false;
    if (node.switchMode === 'alwaysOn' || node.switchMode === 'external') return true;
    if (!node.masterKey) return false;
    return !!form[node.masterKey as keyof EnhancementSettingsFormState];
  }).length;
}

function formatLastChangeForCard(entries: SettingsChangeEntry[], title: string): string {
  const hit = entries.find((entry) => entry.cardId === title);
  if (!hit) return '—';
  const d = new Date(hit.ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function EnhancementSettingsPage() {
  const [form, setForm] = useState<EnhancementSettingsFormState>(DEFAULT_ENHANCEMENT_SETTINGS_FORM);
  // V4 视图路由：cards=左树+右舞台，orchestrator=调度中心页面化（P4 桥接挂这里）
  const [view, setView] = useState<'cards' | 'orchestrator'>(
    () => parseEnhancementHash(window.location.hash)?.view === 'orchestrator' ? 'orchestrator' : 'cards',
  );
  const [selectedSlug, setSelectedSlug] = useState<string | null>(() => {
    const parsed = parseEnhancementHash(window.location.hash);
    if (parsed?.view === 'cards' && parsed.slug) return parsed.slug;
    return readInitialSlug();
  });
  const [loading, setLoading] = useState(true);
  const [saveError, setSaveError] = useState<string | null>(null);
  const formRef = useRef(form);
  formRef.current = form;
  // 上次成功落盘值：变更日志 diff 基准
  const savedFormRef = useRef<EnhancementSettingsFormState>(DEFAULT_ENHANCEMENT_SETTINGS_FORM);
  const [changeLog, setChangeLog] = useState<SettingsChangeEntry[]>([]);
  const [aiModel, setAiModel] = useState('');
  const [lastAppliedActorTags, setLastAppliedActorTags] = useState<string[]>([]);
  const [filterRuleEditor, setFilterRuleEditor] = useState<FilterRuleEditorState | null>(null);

  const selectedNode = useMemo(
    () => findFeatureNodeBySlug(selectedSlug ?? '') ?? ENHANCEMENT_FEATURE_TREE[0],
    [selectedSlug],
  );
  const activeTabId = selectedNode.tabId;

  const persist = useCallback(async (nextForm: EnhancementSettingsFormState) => {
    const result = await persistEnhancementForm(nextForm);
    if (!result.ok) {
      setSaveError(result.error || '保存失败');
      void toast(result.error || '保存失败', 'error');
      return;
    }
    setSaveError(null);
    const prevForm = savedFormRef.current;
    savedFormRef.current = nextForm;
    // 环形变更日志：同值不记，写失败不影响保存主链路
    try {
      const fresh = await appendSettingsChangeLog(
        prevForm as unknown as Record<string, unknown>,
        nextForm as unknown as Record<string, unknown>,
      );
      if (fresh.length > 0) {
        setChangeLog(await readSettingsChangeLog());
      }
    } catch (logError) {
      console.warn('[EnhancementSettingsPage] change log append failed', logError);
    }
    void toast('已保存', 'success');
  }, []);

  const { scheduleSave } = useDebouncedSettingsSave({
    delayMs: AUTO_SAVE_MS,
    persist,
  });

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const next = await loadEnhancementSettingsForm();
        if (cancelled) return;
        formRef.current = next;
        savedFormRef.current = next;
        setForm(next);
        const [model, lastTags, logEntries] = await Promise.all([
          readAiSelectedModelLabel(),
          loadLastAppliedActorTags(),
          readSettingsChangeLog().catch(() => [] as SettingsChangeEntry[]),
        ]);
        if (!cancelled) setAiModel(model);
        if (!cancelled) setLastAppliedActorTags(lastTags);
        if (!cancelled) setChangeLog(logEntries);
      } catch (err) {
        console.error('[EnhancementSettingsPage] load failed', err);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    // 设置搜索命中某条设置后的切位事件。一页只显一张卡：只报分组会把命中的那条设置留在
    // 没上屏的卡里（搜到了却看不见），所以带上卡名时直达那张卡；卡名由功能树换成节点，
    // 这里不再另存一份映射。只报分组（旧深链/遗留面板）时口径不变：落到该组第一卡。
    const activateSubtab = (event: Event) => {
      const detail = (event as CustomEvent<EnhancementSubtabActivationDetail>).detail;
      const hitNode = detail?.enhancementFeature
        ? findFeatureNodeByTitle(detail.enhancementFeature)
        : undefined;
      const next = detail?.subtab;
      const legacyGroup: EnhancementSubtab | null =
        next === 'list' || next === 'video' || next === 'actor' || next === 'other' ? next : null;
      const groupNode = legacyGroup ? findFeatureNodeBySlug(legacySubtabToSlug(legacyGroup)) : undefined;
      const targetNode = hitNode ?? groupNode;
      if (!targetNode) return;
      setView('cards');
      setSelectedSlug(targetNode.slug);
      try {
        localStorage.setItem('enhancementSubtab', targetNode.tabId);
      } catch {
        /* ignore */
      }
    };
    window.addEventListener(ENHANCEMENT_ACTIVATE_SUBTAB_EVENT, activateSubtab);
    return () => window.removeEventListener(ENHANCEMENT_ACTIVATE_SUBTAB_EVENT, activateSubtab);
  }, []);

  // —— V4 URL 锚点：#tab-settings/enhancement-settings/enh-<slug> / .../orchestrator ——
  useEffect(() => {
    const onHashChange = () => {
      const parsed = parseEnhancementHash(window.location.hash);
      if (!parsed) return;
      if (parsed.view === 'orchestrator') {
        setView('orchestrator');
        return;
      }
      setView('cards');
      if (parsed.slug) setSelectedSlug(parsed.slug);
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    const anchor = view === 'orchestrator' ? ORCH_ANCHOR_HASH : (selectedSlug ? encodeFeatureHash(selectedSlug) : null);
    if (!anchor) return;
    const target = toDashboardHash(anchor);
    try {
      if (window.location.hash !== target) {
        window.history.replaceState(null, '', target);
      }
    } catch {
      /* ignore */
    }
  }, [view, selectedSlug]);

  // 舞台选中：DOM 类同步（CSS 只显选中 tabpanel 的选中卡，见 enhancementSettingsPage.css V4 段）
  useEffect(() => {
    if (loading || view !== 'cards') return;
    const root = document.getElementById('enhancement-settings');
    if (!root) return;
    root.querySelectorAll('section[data-enhancement-feature]').forEach((el) => {
      el.classList.toggle('enh-v4-stage-active', el.getAttribute('data-enhancement-feature') === selectedNode.title);
    });
    root.querySelectorAll('[data-enhancement-subtab]').forEach((el) => {
      el.classList.toggle('enh-v4-tabpanel-active', el.getAttribute('data-enhancement-subtab') === activeTabId);
    });
  }, [loading, view, selectedNode, activeTabId]);

  const patchForm = useCallback(
    (patch: Partial<EnhancementSettingsFormState>) => {
      const next = { ...formRef.current, ...patch };
      formRef.current = next;
      setForm(next);
      scheduleSave(next);
    },
    [scheduleSave],
  );

  const setToggle = useCallback(
    <K extends keyof EnhancementSettingsFormState>(key: K, value: EnhancementSettingsFormState[K]) => {
      patchForm({ [key]: value } as Partial<EnhancementSettingsFormState>);
    },
    [patchForm],
  );

  const onSelectSlug = useCallback((slug: string) => {
    const node = findFeatureNodeBySlug(slug);
    if (!node) return;
    setView('cards');
    setSelectedSlug(slug);
    try {
      localStorage.setItem('enhancementSubtab', node.tabId);
    } catch {
      /* ignore */
    }
  }, []);

  const onTreeToggle = useCallback(
    (masterKey: string, value: boolean) => {
      setToggle(masterKey as keyof EnhancementSettingsFormState, value as never);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [setToggle],
  );

  const onClearChangeLog = useCallback(() => {
    void clearSettingsChangeLog().then(() => setChangeLog([])).catch(() => undefined);
  }, []);

  const onClearLastAppliedActorTags = useCallback(async () => {
    try {
      await clearLastAppliedActorTags();
      setLastAppliedActorTags([]);
      await toast('已清除上次应用的过滤条件', 'success');
    } catch (error) {
      await toast(error instanceof Error ? error.message : '清除记录失败', 'error');
    }
  }, []);

  const onOpenFilterRuleEditor = (index?: number) => {
    const source = typeof index === 'number' ? form.filterRules[index] : undefined;
    setFilterRuleEditor({
      index,
      draft: source
        ? { ...source, fields: [...source.fields], releaseDateRange: source.releaseDateRange ? { ...source.releaseDateRange } : undefined }
        : createFilterRuleDraft(),
    });
  };

  const onSaveFilterRule = (rule: KeywordFilterRule, index?: number) => {
    const nextRules = typeof index === 'number'
      ? form.filterRules.map((current, currentIndex) => currentIndex === index ? rule : current)
      : [...form.filterRules, rule];
    patchForm({ filterRules: nextRules, enableContentFilter: true });
    setFilterRuleEditor(null);
  };

  const onToggleRule = (index: number, enabled: boolean) => {
    patchForm({ filterRules: setFilterRuleEnabled(form.filterRules, index, enabled) });
  };

  const onDeleteRule = (index: number) => {
    patchForm({ filterRules: removeFilterRuleAt(form.filterRules, index) });
  };

  if (loading) {
    return (
      <SettingsPageFrame
        title="功能增强设置"
        description="加载中…"
        rootDataAttrs={{ 'data-enhancement-settings-react': '1' }}
        pageId="enhancement-settings"
      >
        <p className="text-sm text-[var(--color-fg-muted)]">正在加载增强设置…</p>
      </SettingsPageFrame>
    );
  }

  return (
    <SettingsPageFrame
      title="功能增强设置"
      description="解锁列表/影片/演员页增强与其它体验优化；变更自动保存。"
      rootDataAttrs={{ 'data-enhancement-settings-react': '1' }}
      pageId="enhancement-settings"
      className="enhancement-settings-react"
      contentClassName="enh-v4-content-wide"
    >
      <div id="enhancement-settings" className="flex flex-col gap-4" data-settings-page="enhancement">
        <SettingsHighlightNotice title="功能增强仍在测试中" badge="Beta" tone="warning">
          个别能力会随源站页面结构调整；开启前请阅读卡片内的效果说明和调用限制提示。遇到异常欢迎到{' '}
          <a
            href="https://github.com/JavdBviewed/JavdBviewed/issues"
            target="_blank"
            rel="noopener noreferrer"
          >
            GitHub Issues
          </a>{' '}
          反馈现象、截图和日志。
        </SettingsHighlightNotice>

        <div id="enhancementSchedulingBar" className="enh-v4-tabsrow" data-enh-v4="toolbar">
          <span className="enh-v4-sched-label" data-enh-sched-label="1">调度模式</span>
          <div
            className="relative inline-grid h-8 grid-cols-2 overflow-hidden rounded-[var(--radius-2)] border border-[var(--color-border)] bg-[var(--color-surface-2)] p-0.5 text-xs font-medium"
            data-scheduling-mode-control
            role="radiogroup"
            aria-label="影片页增强调度方式"
          >
            <span
              aria-hidden="true"
              className={`pointer-events-none absolute inset-y-0.5 left-0.5 w-[calc(50%-2px)] rounded-[calc(var(--radius-2)-2px)] bg-[var(--color-primary)] shadow-[var(--shadow-1)] transition-transform duration-200 ${form.videoEnhancementSchedulingMode === 'immediate' ? 'translate-x-full' : 'translate-x-0'}`}
            />
            <button
              id="videoEnhancementSchedulingModeSmart"
              type="button"
              role="radio"
              aria-checked={form.videoEnhancementSchedulingMode === 'smart'}
              className={`relative z-10 flex min-w-24 items-center justify-center px-2.5 transition-colors ${form.videoEnhancementSchedulingMode === 'smart' ? 'text-[var(--color-primary-fg,#fff)]' : 'text-[var(--color-fg-muted)]'}`}
              onClick={() => patchForm({ videoEnhancementSchedulingMode: 'smart' })}
            >
              智能调度
            </button>
            <button
              id="videoEnhancementSchedulingModeImmediate"
              type="button"
              role="radio"
              aria-checked={form.videoEnhancementSchedulingMode === 'immediate'}
              className={`relative z-10 flex min-w-24 items-center justify-center px-2.5 transition-colors ${form.videoEnhancementSchedulingMode === 'immediate' ? 'text-[var(--color-primary-fg,#fff)]' : 'text-[var(--color-fg-muted)]'}`}
              onClick={() => patchForm({ videoEnhancementSchedulingMode: 'immediate' })}
            >
              立即增强
            </button>
          </div>
          <span className="enh-v4-sched-stat" data-enh-sched-stat="1">
            {form.videoEnhancementSchedulingMode === 'immediate'
              ? '立即增强 · 页面加载时不节流，不等待错峰调度'
              : '智能调度 · 后台让路节流，按优先级错峰执行'}
          </span>
          <span className="enh-v4-spacer" aria-hidden="true" />
          {view === 'cards' ? (
            <Button
              id="showOrchestratorBtn"
              type="button"
              variant="secondary"
              size="sm"
              className="enh-v4-linkbtn"
              title="查看当前页面功能编排"
              onClick={() => setView('orchestrator')}
            >
              <i className="fas fa-project-diagram" aria-hidden="true" />{' '}
              调度中心 →
            </Button>
          ) : (
            <Button
              id="backFromOrchestratorBtn"
              type="button"
              variant="secondary"
              size="sm"
              className="enh-v4-linkbtn"
              title="返回功能增强设置"
              onClick={() => setView('cards')}
            >
              ← 返回增强设置
            </Button>
          )}
        </div>

        {saveError ? (
          <p className="m-0 rounded-[var(--radius-2)] border border-[var(--color-danger)]/40 bg-[var(--color-danger)]/10 px-3 py-2 text-sm text-[var(--color-danger)]">
            {saveError}
          </p>
        ) : null}
        {view === 'orchestrator' ? (
          <OrchestratorPageView />
        ) : (
          <ENHANCEMENT_STAGE_CARD_CONTEXT.Provider value={selectedNode.title}>
            <div className="enh-v4-layout" data-enh-v4="layout">
              <EnhancementFeatureTreePanel
                form={form}
                selectedSlug={selectedSlug}
                onSelect={onSelectSlug}
                onToggle={onTreeToggle}
              />
              <main className="enh-v4-stage" data-enh-v4="stage" aria-label="功能设置">
                <div className="enh-v4-stage-meta" data-enh-v4="stage-meta">
                  <span data-enh-stage-status="1">状态：{stageMasterState(form, selectedNode)}</span>
                  <span
                    data-enh-stage-priority="1"
                    title={getFeaturePriorityBadge(selectedNode.title)?.tooltip ?? '该功能调度阶段随任务定义，无独立优先级映射'}
                  >
                    调度优先级：{getFeaturePriorityBadge(selectedNode.title)?.text ?? '随功能定义'}
                  </span>
                  <span data-enh-stage-lastchange="1">上次变更：{formatLastChangeForCard(changeLog, selectedNode.title)}</span>
                  <span className="enh-v4-spacer" aria-hidden="true" />
                  <span data-enh-stage-count="1">共 {ENHANCEMENT_FEATURE_TREE.length} 项 · 开启 {countEnabledFeatures(form)} 项</span>
                </div>
                <div id="tabpanel-list" data-enhancement-subtab="list" className="enh-v4-tabpanel">
                  <ListTab form={form} setToggle={setToggle} patchForm={patchForm} onOpenFilterRuleEditor={onOpenFilterRuleEditor} onToggleRule={onToggleRule} onDeleteRule={onDeleteRule} />
                </div>
                <div id="tabpanel-video" data-enhancement-subtab="video" className="enh-v4-tabpanel">
                  <VideoTab form={form} setToggle={setToggle} patchForm={patchForm} aiModel={aiModel} />
                </div>
                <div id="tabpanel-actor" data-enhancement-subtab="actor" className="enh-v4-tabpanel">
                  <ActorTab
                    form={form}
                    setToggle={setToggle}
                    patchForm={patchForm}
                    lastAppliedActorTags={lastAppliedActorTags}
                    onClearLastAppliedActorTags={onClearLastAppliedActorTags}
                  />
                </div>
                <div id="tabpanel-other" data-enhancement-subtab="other" className="enh-v4-tabpanel">
                  <OtherTab form={form} setToggle={setToggle} patchForm={patchForm} />
                </div>
              </main>
            </div>
          </ENHANCEMENT_STAGE_CARD_CONTEXT.Provider>
        )}
        {view === 'cards' ? <SettingsChangeLogBar entries={changeLog} onClear={onClearChangeLog} /> : null}
      </div>
      {filterRuleEditor ? (
        <FilterRuleEditor
          editor={filterRuleEditor}
          onCancel={() => setFilterRuleEditor(null)}
          onSave={onSaveFilterRule}
        />
      ) : null}
    </SettingsPageFrame>
  );
}

type FilterRuleEditorState = {
  index?: number;
  draft: KeywordFilterRule;
};

const FILTER_RULE_FIELDS: { value: KeywordFilterRule['fields'][number]; label: string }[] = [
  { value: 'title', label: '标题' },
  { value: 'actor', label: '演员' },
  { value: 'studio', label: '厂牌/片商' },
  { value: 'genre', label: '类型' },
  { value: 'tag', label: '标签' },
  { value: 'video-code', label: '番号' },
  { value: 'video-id', label: '视频ID（/v/ 链接标识）' },
  { value: 'release-date', label: '发行日期' },
];

function createFilterRuleDraft(): KeywordFilterRule {
  return {
    id: String(Date.now()),
    name: '',
    keyword: '',
    isRegex: false,
    caseSensitive: false,
    action: 'hide',
    enabled: true,
    fields: ['title'],
  };
}

function FilterRuleEditor({
  editor,
  onCancel,
  onSave,
}: {
  editor: FilterRuleEditorState;
  onCancel: () => void;
  onSave: (rule: KeywordFilterRule, index?: number) => void;
}) {
  const [draft, setDraft] = useState(editor.draft);
  const hasReleaseDate = draft.fields.includes('release-date');
  const hasKeywordField = draft.fields.some((field) => field !== 'release-date');
  const comparison = draft.releaseDateRange?.comparison ?? 'between';
  const relative = draft.releaseDateRange?.relative;
  const usesRelative = Boolean(relative) && (comparison === 'before' || comparison === 'after');
  const relativeAmount = relative?.amount ?? 1;
  const relativeUnitLabel = relative?.unit === 'day' ? '天' : relative?.unit === 'month' ? '个月' : '年';

  const update = (patch: Partial<KeywordFilterRule>) => {
    setDraft((current) => ({ ...current, ...patch }));
  };

  const updateReleaseDate = (patch: NonNullable<KeywordFilterRule['releaseDateRange']>) => {
    update({ releaseDateRange: patch });
  };

  const updateDateComparison = (nextComparison: NonNullable<KeywordFilterRule['releaseDateRange']>['comparison']) => {
    const base = draft.releaseDateRange ?? { enabled: true };
    const next: NonNullable<KeywordFilterRule['releaseDateRange']> = {
      ...base,
      enabled: true,
      comparison: nextComparison,
    };
    if (nextComparison !== 'before' && nextComparison !== 'after') {
      next.relative = undefined;
    }
    updateReleaseDate(next);
  };

  const updateRelative = (patch: Partial<NonNullable<NonNullable<KeywordFilterRule['releaseDateRange']>['relative']>>) => {
    const base = draft.releaseDateRange ?? { enabled: true, comparison };
    const current = base.relative ?? { amount: 1, unit: 'year' as const };
    updateReleaseDate({
      ...base,
      enabled: true,
      comparison,
      relative: { ...current, ...patch },
    });
  };

  const save = () => {
    if (!draft.name.trim()) {
      void toast('请输入规则名称', 'warning');
      return;
    }
    if (draft.fields.length === 0) {
      void toast('请至少选择一个过滤字段', 'warning');
      return;
    }
    if (hasKeywordField && !draft.keyword.trim()) {
      void toast('请输入关键词', 'warning');
      return;
    }
    // 10-05 根因 A：对比方式为 早于/晚于/精确匹配 且指定日期为空时，checkDateRange 恒不命中，
    // 规则静默失效（0 命中零提示）——阻止保存并要求补日期；between 双端均空=无日期约束，允许。
    // 相对今天：早于/晚于改用「今天往前推 N 天/月/年」，不再要求指定日期，但要求正整数与合法单位。
    const range = draft.releaseDateRange;
    const relativeRange = range && (range.comparison === 'before' || range.comparison === 'after') ? range.relative : undefined;
    if (relativeRange) {
      const amount = Number(relativeRange.amount);
      const unit = relativeRange.unit;
      if (!Number.isFinite(amount) || amount < 1 || Math.floor(amount) !== amount
        || (unit !== 'day' && unit !== 'month' && unit !== 'year')) {
        void toast('请输入大于 0 的整数相对时间', 'warning');
        return;
      }
    } else {
      const needsExactDate = range && (range.comparison ?? 'between') !== 'between' && !range.exactDate;
      if (needsExactDate) {
        void toast('请输入指定日期', 'warning');
        return;
      }
    }
    onSave({ ...draft, name: draft.name.trim(), keyword: draft.keyword.trim() }, editor.index);
  };

  return (
    <div className="enhancement-filter-rule-modal" data-enhancement-filter-rule-modal="1" role="dialog" aria-modal="true" aria-labelledby="filterRuleModalTitle">
      <div className="enhancement-filter-rule-modal__dialog">
        <div className="enhancement-filter-rule-modal__header">
          <h3 id="filterRuleModalTitle">{typeof editor.index === 'number' ? '编辑过滤规则' : '添加过滤规则'}</h3>
          <div className="enhancement-filter-rule-modal__header-actions">
            <SettingToggleRow
              id="modalInlineRuleEnabled"
              label="启用"
              checked={draft.enabled}
              onChange={(enabled) => update({ enabled })}
              className="!p-0"
            />
            <button id="filterRuleModalClose" type="button" className="enhancement-filter-rule-modal__close" aria-label="关闭" onClick={onCancel}><i className="fas fa-times" aria-hidden="true" /></button>
          </div>
        </div>
        <div className="enhancement-filter-rule-modal__body">
          <section className="enhancement-filter-rule-modal__section">
            <label htmlFor="modalInlineRuleName">规则名称</label>
            <input id="modalInlineRuleName" value={draft.name} onChange={(event) => update({ name: event.target.value })} placeholder="给规则起个名字，便于识别" autoFocus />
            <p>例如：隐藏含广告词条</p>
          </section>

          <section className={`enhancement-filter-rule-modal__section enhancement-filter-rule-modal__grid${hasReleaseDate ? ' enhancement-filter-rule-modal__grid--date' : ''}`}>
            <div>
              <label htmlFor="modalInlineRuleAction">动作</label>
              <select id="modalInlineRuleAction" value={draft.action} onChange={(event) => update({ action: event.target.value as KeywordFilterRule['action'] })}>
                <option value="hide">隐藏</option>
                <option value="highlight">高亮</option>
                <option value="blur">模糊</option>
                <option value="mark">标记</option>
              </select>
            </div>
            <div>
              <label htmlFor="modalInlineRuleFields">作用字段</label>
              <select
                id="modalInlineRuleFields"
                multiple
                value={draft.fields}
                onChange={(event) => update({ fields: Array.from(event.currentTarget.selectedOptions, (option) => option.value as KeywordFilterRule['fields'][number]) })}
              >
                {FILTER_RULE_FIELDS.map((field) => <option key={field.value} value={field.value}>{field.label}</option>)}
              </select>
              <p>按住 Ctrl/Shift 可多选。「番号」匹配卡片上的番号文本；「视频ID」匹配 /v/ 链接中的标识（非番号）</p>
              <p className="enhancement-filter-rule-modal__field-note">注：列表卡片无演员/厂牌节点，「标签」无提取源——使用这些字段的规则在列表页永不命中；内容过滤仅作用于列表页。</p>
            </div>
            <div className={`enhancement-filter-rule-modal__field-box${hasReleaseDate ? ' enhancement-filter-rule-modal__field-box--date' : ''}`}>
              {hasKeywordField ? (
                <>
                  <label htmlFor="modalInlineRuleKeyword">关键词 / 正则</label>
                  <input id="modalInlineRuleKeyword" value={draft.keyword} onChange={(event) => update({ keyword: event.target.value })} placeholder="支持普通文本或正则表达式" />
                  <div className="enhancement-filter-rule-modal__checks">
                    <label><input id="modalInlineRuleIsRegex" type="checkbox" checked={draft.isRegex} onChange={(event) => update({ isRegex: event.target.checked })} />正则表达式</label>
                    <label><input id="modalInlineRuleCaseSensitive" type="checkbox" checked={draft.caseSensitive} onChange={(event) => update({ caseSensitive: event.target.checked })} />区分大小写</label>
                  </div>
                </>
              ) : null}
              {hasReleaseDate ? (
                <div className={hasKeywordField ? 'enhancement-filter-rule-modal__date-settings' : undefined}>
                  <label htmlFor="modalInlineRuleDateComparison">发行日期对比方式</label>
                  <select
                    id="modalInlineRuleDateComparison"
                    value={comparison}
                    onChange={(event) => updateDateComparison(event.target.value as NonNullable<KeywordFilterRule['releaseDateRange']>['comparison'])}
                  >
                    <option value="between">在范围内</option><option value="before">早于</option><option value="after">晚于</option><option value="exact">精确匹配</option>
                  </select>
                  {comparison === 'before' || comparison === 'after' ? (
                    <label className="enhancement-filter-rule-modal__relative-toggle" htmlFor="modalInlineRuleRelativeDate">
                      <input
                        id="modalInlineRuleRelativeDate"
                        type="checkbox"
                        checked={usesRelative}
                        onChange={(event) => {
                          const base = draft.releaseDateRange ?? { enabled: true, comparison };
                          updateReleaseDate({
                            ...base,
                            enabled: true,
                            comparison,
                            relative: event.target.checked ? (base.relative ?? { amount: 1, unit: 'year' }) : undefined,
                          });
                        }}
                      />
                      <span className="enhancement-filter-rule-modal__relative-toggle-text">
                        <span className="enhancement-filter-rule-modal__relative-toggle-title">相对今天</span>
                        <span className="enhancement-filter-rule-modal__relative-toggle-hint">按当天日期动态计算，每天自动重算目标日期</span>
                      </span>
                    </label>
                  ) : null}
                  {comparison === 'between' ? (
                    <div className="enhancement-filter-rule-modal__date-inputs">
                      <label>开始日期<input id="modalInlineRuleStartDate" type="date" value={draft.releaseDateRange?.startDate ?? ''} onChange={(event) => updateReleaseDate({ ...(draft.releaseDateRange ?? { enabled: true }), enabled: true, comparison, startDate: event.target.value })} /></label>
                      <label>结束日期<input id="modalInlineRuleEndDate" type="date" value={draft.releaseDateRange?.endDate ?? ''} onChange={(event) => updateReleaseDate({ ...(draft.releaseDateRange ?? { enabled: true }), enabled: true, comparison, endDate: event.target.value })} /></label>
                    </div>
                  ) : usesRelative ? (
                    <>
                      <div className="enhancement-filter-rule-modal__relative-inputs">
                        <label className="enhancement-filter-rule-modal__relative-field">
                          <span>距今</span>
                          <input id="modalInlineRuleRelativeAmount" type="number" min={1} step={1} value={relativeAmount} onChange={(event) => {
                            const raw = parseInt(event.target.value, 10);
                            updateRelative({ amount: Number.isFinite(raw) && raw > 0 ? raw : 1 });
                          }} />
                        </label>
                        <label className="enhancement-filter-rule-modal__relative-field">
                          <span>单位</span>
                          <select
                            id="modalInlineRuleRelativeUnit"
                            value={relative?.unit ?? 'year'}
                            onChange={(event) => updateRelative({ unit: event.target.value as 'day' | 'month' | 'year' })}
                          >
                            <option value="day">天</option>
                            <option value="month">个月</option>
                            <option value="year">年</option>
                          </select>
                        </label>
                      </div>
                      <p className="enhancement-filter-rule-modal__relative-note">
                        <i className="fas fa-circle-info" aria-hidden="true" />
                        <span>目标日期 = 今天往前推 {relativeAmount} {relativeUnitLabel}；选「早于」= 发布于该日期之前，选「晚于」= 发布于该日期之后，每天自动按当天日期计算。</span>
                      </p>
                    </>
                  ) : (
                    <label>指定日期<input id="modalInlineRuleSingleDate" type="date" value={draft.releaseDateRange?.exactDate ?? ''} onChange={(event) => updateReleaseDate({ ...(draft.releaseDateRange ?? { enabled: true }), enabled: true, comparison, exactDate: event.target.value })} /></label>
                  )}
                </div>
              ) : null}
            </div>
          </section>

          <section className="enhancement-filter-rule-modal__section">
            <label htmlFor="modalInlineRuleMessage">提示信息（可选）</label>
            <textarea id="modalInlineRuleMessage" rows={3} value={draft.message ?? ''} onChange={(event) => update({ message: event.target.value })} placeholder="为匹配项添加备注或提示文本" />
          </section>
        </div>
        <div className="enhancement-filter-rule-modal__footer">
          <Button id="cancelFilterRuleBtn" type="button" variant="secondary" onClick={onCancel}><i className="fas fa-times" aria-hidden="true" /> 取消</Button>
          <Button id="saveFilterRuleBtn" type="button" onClick={save}><i className="fas fa-save" aria-hidden="true" /> 保存</Button>
        </div>
      </div>
    </div>
  );
}
