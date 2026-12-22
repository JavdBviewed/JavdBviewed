/**
 * @vitest-environment jsdom
 * @file orchestratorViewBridge.test.ts
 * @description 调度中心页面化桥接层：容器 ID 完整性回归、modal 子树搬迁/搬回、视图分段映射
 * @module apps/dashboard/pages/settings/enhancement
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  INLINE_HIDDEN_IDS,
  ORCHESTRATOR_HOME_ID,
  ORCHESTRATOR_INLINE_CLASS,
  ORCHESTRATOR_TIMELINE_CLASS,
  REQUIRED_ORCHESTRATOR_DOM_IDS,
  applyOrchestratorSegMode,
  enterOrchestratorInlineView,
  ensureOrchestratorSkeleton,
  exitOrchestratorInlineView,
  isOrchestratorInline,
} from './orchestratorViewBridge';
import { MODAL_INLINE_EMBED_ATTR } from '../../../../../dashboard/ui/modalScrollGuard';

// partial 源注入可控：自愈用例把真实骨架文本喂给 loadPartial，其余用例默认空串
const { loaderState } = vi.hoisted(() => ({ loaderState: { html: '' } }));
vi.mock('../../../../../dashboard/loaders/partialsLoader', () => ({
  loadPartial: async () => loaderState.html,
}));

const repoRoot = resolve(__dirname, '../../../../../../../..');
const modalHtml = readFileSync(
  resolve(repoRoot, 'apps/extension/src/dashboard/partials/modals/dashboard-modals.html'),
  'utf8',
);
const actionsSource = readFileSync(
  resolve(repoRoot, 'apps/extension/src/apps/dashboard/pages/settings/enhancement/enhancementSettingsActions.ts'),
  'utf8',
);

function seedDom() {
  document.body.innerHTML = `<div id="${ORCHESTRATOR_HOME_ID}">${modalHtml}</div><div id="orchestratorViewHost"></div>`;
  return document.getElementById('orchestratorViewHost') as HTMLElement;
}

describe('调度中心桥接层：容器 ID 完整性回归', () => {
  it('REQUIRED_ORCHESTRATOR_DOM_IDS 在真实 modal 骨架中全部存在且全局唯一', () => {
    seedDom();
    const missing: string[] = [];
    const duplicated: string[] = [];
    for (const id of REQUIRED_ORCHESTRATOR_DOM_IDS) {
      if (!document.getElementById(id)) missing.push(id);
      const count = document.querySelectorAll(`[id="${id}"]`).length;
      if (count !== 1) duplicated.push(`${id}=${count}`);
    }
    expect(missing, `缺失 ID: ${missing.join(', ')}`).toEqual([]);
    expect(duplicated, `重复 ID: ${duplicated.join(', ')}`).toEqual([]);
  });

  it('actions 桥接引用的每个 orchestratorElement(id) 都在清单内（防清单漏项）', () => {
    const refs = new Set<string>();
    const re = /orchestratorElement(?:<[^>]+>)?\(\s*'([^']+)'\s*\)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(actionsSource))) refs.add(m[1]);
    expect(refs.size).toBeGreaterThanOrEqual(22);
    const uncovered = [...refs].filter((id) => !REQUIRED_ORCHESTRATOR_DOM_IDS.includes(id));
    expect(uncovered, `actions 引用但未入清单: ${uncovered.join(', ')}`).toEqual([]);
  });

  it('React 视图源码不得重复渲染 modal 专属 ID（防 ID 冲突）', () => {
    const pageSource = readFileSync(
      resolve(__dirname, 'EnhancementSettingsPage.tsx'),
      'utf8',
    );
    const viewSource = readFileSync(
      resolve(__dirname, 'OrchestratorPageView.tsx'),
      'utf8',
    );
    const combined = pageSource + viewSource;
    const clashes = REQUIRED_ORCHESTRATOR_DOM_IDS.filter((id) =>
      new RegExp(`id\\s*=\\s*"${id}"`).test(combined),
    );
    expect(clashes, `React 侧重复渲染 ID: ${clashes.join(', ')}`).toEqual([]);
  });
});

describe('enterOrchestratorInlineView / exitOrchestratorInlineView', () => {
  it('搬迁：modal 子树移入宿主、加内嵌类、去 hidden；内嵌态隐藏遗留操作钮', async () => {
    const host = seedDom();
    const result = await enterOrchestratorInlineView(host);
    expect(result).toEqual({ ok: true });
    const modal = document.getElementById('orchestratorModal') as HTMLElement;
    expect(modal.parentElement).toBe(host);
    expect(modal.classList.contains(ORCHESTRATOR_INLINE_CLASS)).toBe(true);
    expect(modal.classList.contains('hidden')).toBe(false);
    expect(modal.getAttribute(MODAL_INLINE_EMBED_ATTR)).toBe('1');
    expect(isOrchestratorInline()).toBe(true);
    for (const id of INLINE_HIDDEN_IDS) {
      const el = document.getElementById(id) as HTMLElement | null;
      if (el) expect(el.style.display, `${id} 应内嵌隐藏`).toBe('none');
    }
  });

  it('重复 mount（StrictMode 式）幂等，不报错', async () => {
    const host = seedDom();
    expect((await enterOrchestratorInlineView(host)).ok).toBe(true);
    expect((await enterOrchestratorInlineView(host)).ok).toBe(true);
    expect(document.getElementById('orchestratorModal')?.parentElement).toBe(host);
  });

  it('骨架缺失且 partial 源不可用时返回失败原因，不抛异常', async () => {
    loaderState.html = '';
    document.body.innerHTML = '<div id="orchestratorViewHost"></div>';
    const host = document.getElementById('orchestratorViewHost') as HTMLElement;
    expect(await enterOrchestratorInlineView(host)).toEqual({ ok: false, reason: 'modal-missing' });
  });

  it('宿主先于 cleanup 被删除时，exit 凭活引用救回 detached 骨架并恢复内联隐藏控件', async () => {
    // React 18 删除时序防护（真链路集成测证实现场）：host 子树先出 document，
    // exit 的 document.getElementById 已查不到 → 骨架被吞。exit 必须兜底救回。
    loaderState.html = modalHtml;
    const host = seedDom();
    await enterOrchestratorInlineView(host);
    const modal = document.getElementById('orchestratorModal') as HTMLElement;
    const refreshBtn = document.getElementById('orchestratorRefreshBtn') as HTMLElement;
    expect(refreshBtn.style.display).toBe('none');
    // 模拟 React 删除：宿主整体移出 document（cleanup 尚未跑）
    const detached = document.createElement('div');
    detached.appendChild(host);
    expect(document.getElementById('orchestratorModal')).toBeNull();
    exitOrchestratorInlineView();
    const rescued = document.getElementById('orchestratorModal');
    expect(rescued, 'exit 须凭活引用找回 detached 骨架').not.toBeNull();
    expect(rescued!.parentElement?.id).toBe(ORCHESTRATOR_HOME_ID);
    expect(rescued!.classList.contains(ORCHESTRATOR_INLINE_CLASS)).toBe(false);
    expect(rescued!.classList.contains('hidden')).toBe(true);
    // detached 语境下内联隐藏控件仍被恢复（document 查不到 → 骨架子树内找回）
    expect(refreshBtn.style.display).not.toBe('none');
    expect(refreshBtn.hasAttribute('data-enh-orch-prev-display')).toBe(false);
  });

  it('第二次进入自愈：骨架随 React 宿主销毁后重进，从 partial 重注入并搬迁成功（进→出→进）', async () => {
    loaderState.html = modalHtml;
    const hostA = seedDom();
    expect((await enterOrchestratorInlineView(hostA)).ok).toBe(true);
    exitOrchestratorInlineView();
    // 模拟离开页面时宿主子树被整体销毁（home 回填标记在但 modal 丢失）
    document.getElementById('orchestratorModal')?.remove();
    expect(document.getElementById('orchestratorModal')).toBeNull();
    const hostB = document.createElement('div');
    hostB.id = 'orchestratorViewHost2';
    document.body.appendChild(hostB);
    expect((await enterOrchestratorInlineView(hostB)).ok).toBe(true);
    const modal = document.getElementById('orchestratorModal') as HTMLElement;
    expect(modal.parentElement).toBe(hostB);
    expect(modal.classList.contains(ORCHESTRATOR_INLINE_CLASS)).toBe(true);
    // 重注入只搬 orchestratorModal 单节点：47 项 ID 仍全部存在且全局唯一
    for (const id of REQUIRED_ORCHESTRATOR_DOM_IDS) {
      expect(document.querySelectorAll(`[id="${id}"]`).length, `${id} 应唯一`).toBe(1);
    }
    loaderState.html = '';
  });

  it('ensureOrchestratorSkeleton：骨架在位时幂等，不重复注入', async () => {
    loaderState.html = modalHtml;
    seedDom();
    expect(await ensureOrchestratorSkeleton()).toBe(true);
    expect(document.querySelectorAll('[id="orchestratorModal"]').length).toBe(1);
    loaderState.html = '';
  });

  it('home 容器也缺失时自愈补建 root 并挂载骨架', async () => {
    loaderState.html = modalHtml;
    document.body.innerHTML = '<div id="orchestratorViewHost"></div>';
    const host = document.getElementById('orchestratorViewHost') as HTMLElement;
    expect((await enterOrchestratorInlineView(host)).ok).toBe(true);
    expect(document.getElementById(ORCHESTRATOR_HOME_ID)).not.toBeNull();
    expect(document.getElementById('orchestratorModal')?.parentElement).toBe(host);
    loaderState.html = '';
  });

  it('搬回：恢复 home 容器、hidden 语义与遗留钮可见性', async () => {
    const host = seedDom();
    await enterOrchestratorInlineView(host);
    const firstHiddenBtn = document.getElementById('orchestratorStopAllBtn') as HTMLElement;
    firstHiddenBtn.setAttribute('data-marker', '1');
    exitOrchestratorInlineView();
    const modal = document.getElementById('orchestratorModal') as HTMLElement;
    expect(modal.parentElement?.id).toBe(ORCHESTRATOR_HOME_ID);
    expect(modal.classList.contains('hidden')).toBe(true);
    expect(modal.classList.contains(ORCHESTRATOR_INLINE_CLASS)).toBe(false);
    expect(modal.hasAttribute(MODAL_INLINE_EMBED_ATTR)).toBe(false);
    expect(isOrchestratorInline()).toBe(false);
    for (const id of INLINE_HIDDEN_IDS) {
      const el = document.getElementById(id) as HTMLElement | null;
      if (el) expect(el.style.display, `${id} 应恢复`).toBe('');
    }
    expect(document.getElementById('orchestratorStopAllBtn')?.getAttribute('data-marker')).toBe('1');
  });

  it('home 容器缺失时搬回不抛异常（modal 留原位加 hidden）', async () => {
    const host = seedDom();
    await enterOrchestratorInlineView(host);
    document.getElementById(ORCHESTRATOR_HOME_ID)?.remove();
    expect(() => exitOrchestratorInlineView()).not.toThrow();
    const modal = document.getElementById('orchestratorModal') as HTMLElement;
    expect(modal.classList.contains('hidden')).toBe(true);
  });
});

describe('applyOrchestratorSegMode（三档视图 → 真 orchViewMode 映射）', () => {
  it('dag/global 直接写 select；timeline 映射为 global 并加时间线聚焦类', async () => {
    const host = seedDom();
    await enterOrchestratorInlineView(host);
    const sel = document.getElementById('orchViewMode') as HTMLSelectElement;
    const modal = document.getElementById('orchestratorModal') as HTMLElement;

    let changeFired = 0;
    sel.addEventListener('change', () => {
      changeFired += 1;
    });

    applyOrchestratorSegMode('dag');
    expect(sel.value).toBe('dag');
    expect(changeFired).toBe(1);
    expect(modal.classList.contains(ORCHESTRATOR_TIMELINE_CLASS)).toBe(false);

    applyOrchestratorSegMode('timeline');
    expect(sel.value).toBe('global');
    expect(changeFired).toBe(2);
    expect(modal.classList.contains(ORCHESTRATOR_TIMELINE_CLASS)).toBe(true);

    applyOrchestratorSegMode('global');
    expect(sel.value).toBe('global');
    expect(modal.classList.contains(ORCHESTRATOR_TIMELINE_CLASS)).toBe(false);
    expect(changeFired).toBe(3);
  });

  it('非内嵌态调用安全静默（无 modal 不抛）', () => {
    document.body.innerHTML = '';
    expect(() => applyOrchestratorSegMode('dag')).not.toThrow();
  });
});
