// 详情区注入面板 id 全页唯一性（dupmodal 真机缺陷回归，2026-11-19 移交项）
// 背景：SPA 重挂载竞态下「先 getElementById 检查、await 后注入」的窗口可让同 id 面板成双，
// 页面出现重复弹窗/面板。修复口径（lead 裁决）：注入点加 dataset 幂等标记 + 注入前移除同 id 旧节点（自愈式）。
// 用例 1-4 在 HEAD（af10ee83a 系）应红：现状只认 getElementById 首中节点，从不查重也不打标记。
// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { ensureDetailEnhancementPanel } from '../../apps/extension/src/features/detailEnhancementPanel';
import { renderDetailSearchLinks } from '../../apps/extension/src/features/externalSearch/ui/detailSearchPanel';

const PANEL_ID = 'jdb-detail-enhancement-panel';
const INNER_CLASS = 'jdb-detail-enhancement-panel-inner';
const EXTERNAL_ID = 'jdb-external-search-panel';

function polluteDuplicatePanel(withInner: boolean): HTMLElement {
  const dup = document.createElement('div');
  dup.id = PANEL_ID;
  dup.className = 'jdb-detail-enhancement-panel';
  if (withInner) {
    const inner = document.createElement('nav');
    inner.className = `panel ${INNER_CLASS}`;
    dup.appendChild(inner);
  }
  document.body.appendChild(dup);
  return dup;
}

function detailAnchorDom(): void {
  const columns = document.createElement('div');
  columns.className = 'columns is-desktop';
  const coverCol = document.createElement('div');
  coverCol.className = 'column';
  const cover = document.createElement('figure');
  cover.className = 'column-video-cover';
  coverCol.appendChild(cover);
  const infoCol = document.createElement('div');
  infoCol.className = 'column';
  const info = document.createElement('div');
  info.className = 'movie-panel-info';
  infoCol.appendChild(info);
  columns.appendChild(coverCol);
  columns.appendChild(infoCol);
  document.body.appendChild(columns);
}

describe('详情区注入面板的同 id 自愈唯一性', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('用例1：容器成双污染时 ensure 必须收敛为全页唯一容器与唯一 inner', () => {
    polluteDuplicatePanel(true);
    polluteDuplicatePanel(true);
    ensureDetailEnhancementPanel();
    expect(document.querySelectorAll(`#${PANEL_ID}`).length).toBe(1);
    expect(document.querySelectorAll(`.${INNER_CLASS}`).length).toBe(1);
  });

  it('用例2：单容器内 inner 成双时 ensure 必须收敛为唯一 inner', () => {
    const container = polluteDuplicatePanel(false);
    for (let i = 0; i < 2; i++) {
      const inner = document.createElement('nav');
      inner.className = `panel ${INNER_CLASS}`;
      container.appendChild(inner);
    }
    ensureDetailEnhancementPanel();
    expect(document.querySelectorAll(`.${INNER_CLASS}`).length).toBe(1);
  });

  it('用例3：外部搜索面板污染残留时 render 前必须移除全部同 id 旧节点', () => {
    for (let i = 0; i < 2; i++) {
      const dup = document.createElement('div');
      dup.id = EXTERNAL_ID;
      document.body.appendChild(dup);
    }
    renderDetailSearchLinks('ABC-123', [{ name: '测试搜索', urlTemplate: 'https://e.test/?q={{ID}}' }], {
      enabled: true,
      insertionTarget: () => ({ parent: document.body, before: null }),
    });
    expect(document.querySelectorAll(`#${EXTERNAL_ID}`).length).toBe(1);
  });

  it('用例4：新建容器必须携带 dataset 幂等注入标记', () => {
    detailAnchorDom();
    ensureDetailEnhancementPanel();
    const container = document.getElementById(PANEL_ID);
    expect(container?.dataset.jdbInjectedPanel).toBe('detail-enhancement');
  });

  it('用例5（守护）：干净页面重复 ensure/render 幂等，不产生任何重复', () => {
    detailAnchorDom();
    const first = ensureDetailEnhancementPanel();
    const second = ensureDetailEnhancementPanel();
    expect(first).toBe(second);
    expect(document.querySelectorAll(`#${PANEL_ID}`).length).toBe(1);
    const options = { enabled: true as const, insertionTarget: () => ({ parent: document.body, before: null }) };
    renderDetailSearchLinks('ABC-123', [{ name: '测试搜索', urlTemplate: 'https://e.test/?q={{ID}}' }], options);
    renderDetailSearchLinks('ABC-123', [{ name: '测试搜索', urlTemplate: 'https://e.test/?q={{ID}}' }], options);
    expect(document.querySelectorAll(`#${EXTERNAL_ID}`).length).toBe(1);
  });
});
