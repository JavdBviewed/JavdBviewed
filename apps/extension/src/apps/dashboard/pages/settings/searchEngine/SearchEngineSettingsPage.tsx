/**
 * @file SearchEngineSettingsPage.tsx
 * @description 搜索引擎设置 React 全页（列表 CRUD）
 * @module apps/dashboard/pages/settings/searchEngine
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../../../../../ui/primitives/Button/Button';
import { Input } from '../../../../../ui/primitives/Input/Input';
import { Modal } from '../../../../../ui/primitives/Modal/Modal';
import { Toggle } from '../../../../../ui/primitives/Toggle/Toggle';
import { SettingSection } from '../../../../../ui/patterns/SettingSection/SettingSection';
import { SettingField } from '../../../../../ui/patterns/SettingField/SettingField';
import { SettingSelect } from '../../../../../ui/patterns/SettingSelect/SettingSelect';
import { SettingsPageFrame } from '../shared/settingsPageFrame';
import {
  getSettings,
  saveSettings,
  syncDashboardState,
  useDebouncedSettingsSave,
} from '../shared/settingsPersist';
import {
  addSearchEngine,
  applySearchEngineFormToSettings,
  alignSearchHit,
  buildSearchEngineCategoryBuckets,
  buildDefaultSearchEngineForm,
  DEFAULT_SEARCH_ENGINE_FORM,
  dedupeEngineList,
  getVisibleEngines,
  isEngineCustomized,
  isBundledSearchEngine,
  mapSettingsToSearchEngineForm,
  removeEngineFromForm,
  restoreEngineInForm,
  resolveSearchEngineIcon,
  SEARCH_ENGINE_CATEGORY_OPTIONS,
  SEARCH_ENGINE_FILTER_OPTIONS,
  updateEngineAt,
  validateNewSearchEngine,
  validateSearchEngines,
  type SearchEngineFormState,
  type SearchEngineRow,
} from './searchEngineSettingsModel';

const AUTO_SAVE_MS = 1000;

async function toast(
  message: string,
  type: 'success' | 'info' | 'error' | 'warning' = 'info',
): Promise<void> {
  try {
    const { showMessage } = await import('../../../../../dashboard/ui/toast');
    showMessage(message, type as any);
  } catch {
    /* ignore */
  }
}

type AddForm = {
  name: string;
  urlTemplate: string;
  icon: string;
  category: string;
};

const EMPTY_ADD: AddForm = {
  name: '',
  urlTemplate: '',
  icon: 'assets/alternate-search.png',
  category: 'search',
};

/** 分组折叠态：分类 → 是否折叠。页内内存态（不写 storage），跨重渲染与页内 hash 导航保持，与 legacy 面板同源。 */
export const searchEngineCollapsedGroups: Map<string, boolean> = new Map();

/**
 * 搜索引擎完整页面
 */
export function SearchEngineSettingsPage() {
  const [form, setForm] = useState<SearchEngineFormState>(DEFAULT_SEARCH_ENGINE_FORM);
  const [loading, setLoading] = useState(true);
  const [saveError, setSaveError] = useState<string | null>(null);
  const formRef = useRef(form);
  formRef.current = form;
  const [modalOpen, setModalOpen] = useState(false);
  const [addForm, setAddForm] = useState<AddForm>(EMPTY_ADD);
  const [restoreOpen, setRestoreOpen] = useState(false);
  /** 分组折叠态变化时触发重渲染（折叠态存在模块级 Map，组件重挂载也不丢） */
  const [, setGroupsVersion] = useState(0);
  const listRef = useRef<HTMLDivElement | null>(null);

  const persist = useCallback(async (nextForm: SearchEngineFormState) => {
    const validation = validateSearchEngines(nextForm.engines);
    if (!validation.isValid) {
      setSaveError(validation.errors[0] || '校验失败');
      return;
    }
    try {
      const deduped = dedupeEngineList(nextForm.engines);
      const toSave: SearchEngineFormState = {
        ...nextForm,
        engines: deduped.engines,
      };
      if (deduped.duplicates.length > 0) {
        const names = deduped.duplicates
          .map((item) => `${item.duplicateName} → ${item.keptName}`)
          .join('，');
        await toast(`已移除重复搜索引擎：${names}`, 'warning');
        formRef.current = toSave;
        setForm(toSave);
      }
      const current = await getSettings();
      const next = applySearchEngineFormToSettings(current, toSave);
      await saveSettings(next);
      await syncDashboardState(next);
      setSaveError(null);
    } catch (err) {
      console.error('[SearchEngineSettingsPage] save failed', err);
      setSaveError(err instanceof Error ? err.message : '保存失败');
    }
  }, []);

  const { scheduleSave, flush } = useDebouncedSettingsSave({
    delayMs: AUTO_SAVE_MS,
    persist,
  });

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const settings = await getSettings();
        if (cancelled) return;
        const next = mapSettingsToSearchEngineForm(settings);
        const aligned = applySearchHitAlignment(next);
        formRef.current = aligned;
        setForm(aligned);
      } catch (err) {
        console.error('[SearchEngineSettingsPage] load failed', err);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const visible = useMemo(() => getVisibleEngines(form), [form]);
  const groups = useMemo(
    () => buildSearchEngineCategoryBuckets(visible, form.engines),
    [visible, form.engines],
  );

  const patchEngines = useCallback(
    (engines: SearchEngineRow[], immediate = false) => {
      const next = { ...formRef.current, engines };
      formRef.current = next;
      setForm(next);
      if (immediate) void flush(next);
      else scheduleSave(next);
    },
    [flush, scheduleSave],
  );

  /** 表单级变更（列表 + 删除记录一起换），用于删除内置项 / 单条还原 / 恢复默认 */
  const patchForm = useCallback(
    (next: SearchEngineFormState, immediate = false) => {
      formRef.current = next;
      setForm(next);
      if (immediate) void flush(next);
      else scheduleSave(next);
    },
    [flush, scheduleSave],
  );

  const onCategoryFilter = (value: string) => {
    const next = applySearchHitAlignment({ ...formRef.current, categoryFilter: value });
    formRef.current = next;
    setForm(next);
  };

  /**
   * 搜索命中落位（与 legacy 面板 alignSearchHitGroup 同源）：
   * 命中分类被分类筛选隐藏时恢复「全部」，并解除其折叠态，保证命中行可见、可高亮。
   */
  const applySearchHitAlignment = (next: SearchEngineFormState): SearchEngineFormState => {
    const aligned = alignSearchHit(next);
    if (aligned.hitCategory !== undefined) {
      searchEngineCollapsedGroups.delete(aligned.hitCategory);
    }
    return aligned.form;
  };

  /** 切换分组折叠态：行是受控组件，编辑值已在表单状态里，切换后直接重渲染。 */
  const toggleGroup = (category: string) => {
    searchEngineCollapsedGroups.set(category, searchEngineCollapsedGroups.get(category) !== true);
    setGroupsVersion((version) => version + 1);
  };

  // 设置搜索命中：reveal 给命中行加高亮类前会派发 jdb:enhancement:reveal-card，
  // 命中分组若处于折叠态就地解除；行节点由 React 复用，高亮类与滚动位置不丢。
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const onRevealCard = (event: Event): void => {
      const detail = (event as CustomEvent<{ target?: Element }>).detail;
      const row = detail?.target ?? event.target;
      if (!(row instanceof Element)) return;
      const group = row.closest<HTMLElement>('[data-search-engine-group]');
      const category = group?.dataset.searchEngineGroup;
      if (!group || category === undefined) return;
      if (searchEngineCollapsedGroups.get(category) !== true) return;
      searchEngineCollapsedGroups.set(category, false);
      setGroupsVersion((version) => version + 1);
    };
    list.addEventListener('jdb:enhancement:reveal-card', onRevealCard);
    return () => {
      list.removeEventListener('jdb:enhancement:reveal-card', onRevealCard);
    };
  }, [loading]);

  const onFieldChange = (
    index: number,
    patch: Partial<SearchEngineRow>,
  ) => {
    patchEngines(updateEngineAt(form.engines, index, patch));
  };

  const onDelete = (index: number) => {
    patchForm(removeEngineFromForm(formRef.current, index), true);
  };

  /** 单条还原：只把这条恢复成出厂定义，其余条目与顺序不动 */
  const onRestoreEngine = (index: number) => {
    patchForm(restoreEngineInForm(formRef.current, index), true);
  };

  /** 恢复系统默认：整页引擎配置回到代码里的出厂表，删除记录一并清空 */
  const onConfirmRestoreDefaults = () => {
    setRestoreOpen(false);
    patchForm(buildDefaultSearchEngineForm(formRef.current.categoryFilter), true);
    void toast('搜索引擎已恢复为系统默认', 'success');
  };

  const openAddModal = () => {
    const defaultCategory =
      form.categoryFilter && form.categoryFilter !== 'all' ? form.categoryFilter : 'search';
    setAddForm({ ...EMPTY_ADD, category: defaultCategory });
    setModalOpen(true);
  };

  const confirmAdd = async () => {
    const v = validateNewSearchEngine(addForm);
    if (!v.ok) {
      await toast(v.message || '输入无效', 'warning');
      return;
    }
    const result = addSearchEngine(form.engines, addForm);
    if (result.duplicate) {
      await toast(`已存在相同搜索引擎：${result.duplicate.keptName}`, 'warning');
      return;
    }
    setModalOpen(false);
    patchEngines(result.engines, true);
  };

  return (
    <SettingsPageFrame
      title="搜索引擎设置"
      description="自定义点击番号后跳转的搜索网站。使用 {{ID}} 作为番号占位符。"
      rootDataAttrs={{ 'data-search-engine-settings-react': '1' }}
      pageId="search-engine-settings"
    >
      {loading ? (
        <p className="m-0 text-[13px] text-[var(--color-fg-muted)]">加载中…</p>
      ) : (
        <div className="flex flex-col gap-4" id="search-engine-settings">
          <SettingSection
            title="搜索引擎列表"
            description="启用开关控制详情页/番号库显示；内置引擎也能改名、改 URL、改分类、换图标或删除，改过的会标出「已改」，可单条还原或整体恢复系统默认。"
          >
            <div className="flex flex-wrap items-end justify-between gap-3 px-2 py-2">
              <SettingField id="search-engine-category-filter" label="分类">
                <SettingSelect
                  id="search-engine-category-filter"
                  value={form.categoryFilter}
                  options={[...SEARCH_ENGINE_FILTER_OPTIONS]}
                  onChange={onCategoryFilter}
                />
              </SettingField>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  id="restore-search-engine-defaults"
                  variant="secondary"
                  onClick={() => setRestoreOpen(true)}
                >
                  <i className="fas fa-rotate-left" aria-hidden="true" /> 恢复系统默认
                </Button>
                <Button id="add-search-engine" variant="primary" onClick={openAddModal}>
                  <i className="fas fa-plus" aria-hidden="true" /> 添加新的搜索引擎
                </Button>
              </div>
            </div>

            <div
              className="grid grid-cols-[40px_56px_minmax(0,1fr)] items-center gap-2 rounded-[var(--radius-2)] bg-[var(--color-surface-2)] px-3 py-2 text-[12px] font-semibold text-[var(--color-fg-muted)] md:grid-cols-[40px_56px_minmax(150px,1fr)_120px_minmax(220px,1.4fr)_minmax(160px,1fr)_auto]"
              role="row"
              aria-label="搜索引擎列表列标题"
            >
              <div role="columnheader">图标</div>
              <div
                id="search-engine-enabled-column"
                data-settings-search-target
                data-settings-search-keywords="搜索引擎是否启用 是否启用 启用开关 显示开关"
                role="columnheader"
              >
                是否启用
              </div>
              <div role="columnheader">搜索引擎名称</div>
              <div className="hidden md:block" role="columnheader">分类</div>
              <div className="hidden md:block" role="columnheader">URL 模板</div>
              <div className="hidden md:block" role="columnheader">图标地址</div>
              <div className="hidden md:block" role="columnheader">操作</div>
            </div>

            <div
              id="search-engine-list"
              ref={listRef}
              className="flex flex-col gap-2 px-2 py-2"
              data-settings-search-keywords="搜索引擎列表"
            >
              {groups.length === 0 ? (
                <p className="m-0 text-[13px] text-[var(--color-fg-muted)]">当前分类下没有搜索引擎</p>
              ) : (
                groups.map((bucket) => {
                  const collapsed = searchEngineCollapsedGroups.get(bucket.category) === true;
                  return (
                    <div
                      key={bucket.category}
                      data-search-engine-group={bucket.category}
                      className="overflow-hidden rounded-[var(--radius-2)] border border-[var(--color-border)] bg-[var(--color-surface)]"
                    >
                      <button
                        type="button"
                        aria-expanded={!collapsed}
                        onClick={() => toggleGroup(bucket.category)}
                        className={`flex w-full cursor-pointer items-center gap-2 px-3 py-2.5 text-left text-[var(--color-fg)] hover:bg-[var(--color-surface-2)] focus-visible:outline-none focus-visible:shadow-[var(--ring-focus)]${collapsed ? '' : ' border-b border-[var(--color-border)]'}`}
                      >
                        <span
                          data-search-engine-group-caret
                          aria-hidden="true"
                          className="w-3.5 flex-none text-[12px] text-[var(--color-fg-muted)]"
                        >
                          {collapsed ? '▸' : '▾'}
                        </span>
                        <span className="text-[14px] font-semibold">{bucket.label}</span>
                        <span
                          data-search-engine-group-count
                          className="ml-auto text-[12px] text-[var(--color-fg-muted)]"
                        >
                          {collapsed ? `${bucket.entries.length} 项 · 已折叠` : `${bucket.entries.length} 项`}
                        </span>
                      </button>
                      <div
                        data-search-engine-group-body
                        className={collapsed ? 'hidden' : 'flex flex-col gap-2 p-2.5'}
                      >
                        {bucket.entries.map(({ engine, index }) => {
                          const bundled = isBundledSearchEngine(engine);
                          const customized = bundled && isEngineCustomized(engine);
                          const iconSrc = resolveSearchEngineIcon(engine);
                          const searchTarget = String(engine.id || '').trim().toLowerCase();
                          return (
                            <div
                              key={`${engine.id}-${index}`}
                              className="grid gap-2 rounded-[var(--radius-2)] border border-[var(--color-border)] bg-[var(--color-surface-2)] p-3 transition-[background-color,border-color,box-shadow,transform] duration-200 hover:-translate-y-0.5 hover:border-[var(--color-primary)] hover:bg-[var(--color-surface)] hover:shadow-[var(--shadow-1)] md:grid-cols-[40px_auto_1fr_120px_1.4fr_1fr_auto] md:items-center"
                              data-engine-id={engine.id}
                              data-index={String(index)}
                              data-engine-bundled={bundled ? '1' : '0'}
                              data-engine-customized={customized ? '1' : '0'}
                              data-settings-search-target={
                                searchTarget ? `search-engine:${searchTarget}` : undefined
                              }
                            >
                              <div className="flex h-9 w-9 items-center justify-center overflow-hidden rounded-[var(--radius-2)] bg-[var(--color-surface)]">
                                <img
                                  src={iconSrc}
                                  alt=""
                                  className="h-5 w-5 object-contain"
                                  onError={(e) => {
                                    try {
                                      e.currentTarget.src = chrome.runtime.getURL('assets/alternate-search.png');
                                    } catch {
                                      /* ignore */
                                    }
                                  }}
                                />
                              </div>
        
                              <Toggle
                                checked={engine.enabled !== false}
                                onChange={(e) =>
                                  onFieldChange(index, { enabled: e.currentTarget.checked })
                                }
                                aria-label={`${engine.name || '搜索引擎'} 启用`}
                              />
        
                              <div className="min-w-0">
                                <Input
                                  className="name-input"
                                  value={engine.name}
                                  placeholder="名称"
                                  onChange={(e) => onFieldChange(index, { name: e.currentTarget.value })}
                                />
                                <span className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--color-fg-muted)]">
                                  {bundled ? <span className="engine-bundled-badge">内置</span> : null}
                                  {customized ? (
                                    <span
                                      className="engine-customized-badge inline-flex items-center gap-1 rounded-[var(--radius-pill)] bg-[var(--color-warning,#d68910)]/12 px-1.5 py-0.5 font-semibold text-[var(--color-warning,#b9770e)]"
                                      title="这条内置项的名称/URL/分类/图标和系统默认不一样"
                                    >
                                      <i className="fas fa-circle-exclamation" aria-hidden="true" /> 已改
                                    </span>
                                  ) : null}
                                </span>
                              </div>
        
                              <SettingSelect
                                className="category-select"
                                value={String(engine.category || 'search')}
                                options={[...SEARCH_ENGINE_CATEGORY_OPTIONS]}
                                onChange={(v) => onFieldChange(index, { category: v })}
                              />
        
                              <Input
                                className="url-template-input"
                                value={engine.urlTemplate}
                                placeholder="URL 模板"
                                onChange={(e) =>
                                  onFieldChange(index, { urlTemplate: e.currentTarget.value })
                                }
                              />
        
                              <Input
                                className="icon-url-input"
                                value={engine.icon}
                                placeholder="Icon URL"
                                onChange={(e) => onFieldChange(index, { icon: e.currentTarget.value })}
                              />
        
                              <div className="flex flex-wrap items-center justify-end gap-1">
                                {customized ? (
                                  <Button
                                    className="restore-engine-default"
                                    variant="ghost"
                                    size="sm"
                                    title="把这一条恢复成系统默认"
                                    onClick={() => onRestoreEngine(index)}
                                  >
                                    <i className="fas fa-rotate-left" aria-hidden="true" /> 还原此项
                                  </Button>
                                ) : null}
                                <Button
                                  className="delete-engine"
                                  variant="danger"
                                  size="sm"
                                  title="删除"
                                  onClick={() => onDelete(index)}
                                >
                                  <i className="fas fa-trash" aria-hidden="true" /> 删除
                                </Button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </SettingSection>

          {saveError ? (
            <p className="m-0 text-[12.5px] text-[var(--color-danger,#c0392b)]" role="alert">
              保存失败：{saveError}
            </p>
          ) : null}
        </div>
      )}

      <Modal
        open={modalOpen}
        title="新增搜索引擎"
        onClose={() => setModalOpen(false)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setModalOpen(false)}>
              <i className="fas fa-times" aria-hidden="true" /> 取消
            </Button>
            <Button variant="primary" onClick={() => void confirmAdd()}>
              <i className="fas fa-plus" aria-hidden="true" /> 确认新增
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3 text-[var(--color-fg)]">
          <p className="m-0 text-[12.5px] text-[var(--color-fg-muted)]">
            填写后点击确认写入设置列表
          </p>
          <SettingField id="search-engine-modal-name" label="名称">
            <Input
              id="search-engine-modal-name"
              value={addForm.name}
              placeholder="例如：字幕站"
              onChange={(e) => {
                const value = e.currentTarget.value;
                setAddForm((f) => ({ ...f, name: value }));
              }}
            />
          </SettingField>
          <SettingField id="search-engine-modal-category" label="分类">
            <SettingSelect
              id="search-engine-modal-category"
              value={addForm.category}
              options={[...SEARCH_ENGINE_CATEGORY_OPTIONS]}
              onChange={(v) => setAddForm((f) => ({ ...f, category: v }))}
            />
          </SettingField>
          <SettingField id="search-engine-modal-url" label="URL 模板">
            <Input
              id="search-engine-modal-url"
              value={addForm.urlTemplate}
              placeholder="https://example.com/search?q={{ID}}"
              onChange={(e) => {
                const value = e.currentTarget.value;
                setAddForm((f) => ({ ...f, urlTemplate: value }));
              }}
            />
          </SettingField>
          <SettingField id="search-engine-modal-icon" label="图标地址">
            <Input
              id="search-engine-modal-icon"
              value={addForm.icon}
              placeholder="assets/alternate-search.png"
              onChange={(e) => {
                const value = e.currentTarget.value;
                setAddForm((f) => ({ ...f, icon: value }));
              }}
            />
          </SettingField>
        </div>
      </Modal>

      <Modal
        open={restoreOpen}
        dialogId="restore-search-engine-defaults-modal"
        title="恢复系统默认"
        onClose={() => setRestoreOpen(false)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setRestoreOpen(false)}>
              <i className="fas fa-times" aria-hidden="true" /> 取消
            </Button>
            <Button
              id="confirm-restore-search-engine-defaults"
              variant="danger"
              onClick={onConfirmRestoreDefaults}
            >
              <i className="fas fa-rotate-left" aria-hidden="true" /> 确认恢复
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-2 text-[var(--color-fg)]">
          <p className="m-0 text-[12.5px] leading-relaxed">
            会把本页所有搜索引擎配置恢复为系统内置默认，此操作不可撤销。
          </p>
          <ul className="m-0 list-disc pl-5 text-[12.5px] leading-relaxed text-[var(--color-fg-muted)]">
            <li>被删掉的内置引擎会重新出现，被改过的会回到默认名称、URL、分类与图标。</li>
            <li>你自己添加的搜索引擎会一并移除，启用状态与排序也回到默认。</li>
          </ul>
        </div>
      </Modal>
    </SettingsPageFrame>
  );
}
