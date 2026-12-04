/**
 * @file listQuickActionMainGate.test.ts
 * @description 门禁级形状锁：列表卡的快捷按钮不许越过「列表增强」主开关
 * @module tests/dom
 *
 * 立约原因：关掉主开关后，JavDB 列表页仍长出状态快捷按钮——遗留管线只读子开关，
 * 而跨站卡片控制器读的是主开关，同一个开关在两条路径上含义不一致。
 * 口径指回 .trellis/tasks/10-24-site-multisite-design/research/2026-11-18-basic-enhance-parity.md:35-37
 * （子开关随主开关压制），门控单一入口为 shared/utils/listEnhancementGates.ts。
 *
 * 本文件三条互为对照，缺任何一条都可能把门写反而照样绿：
 * 主关+子开=不装（缺陷本体）、主开+子关=不装（没写反）、主开+子开=装（门没焊死）。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { STATE } from '../../apps/extension/src/features/contentState';
import { renderListStatusQuickActions } from '../../apps/extension/src/features/listEnhancement/content/statusQuickActions';
import { renderListFavoriteQuickAction } from '../../apps/extension/src/features/listEnhancement/content/favoriteQuickAction';

/** 一张带 /v/ 链接的 JavDB 列表卡（快捷按钮挂在 a.box 上）。 */
function createListItem(): HTMLElement {
  const item = document.createElement('div');
  item.className = 'item';
  item.innerHTML = '<a class="box" href="/v/abc123"><div class="cover"><img src="x.jpg"></div>'
    + '<div class="video-title"><strong>ABC-001</strong></div></a>';
  document.body.appendChild(item);
  return item;
}

/** 聚合设置形状：主开关在 userExperience，子开关在 listEnhancement。 */
function settingsOf(main: boolean | undefined, quick: boolean | undefined, favorite?: boolean) {
  return {
    userExperience: { enableListEnhancement: main },
    listEnhancement: { enableStatusQuickAction: quick, enableListFavoriteQuickAction: favorite },
  } as any;
}

describe('列表快捷按钮随主开关压制', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    STATE.records = {};
  });

  it('主开关关闭 + 子开关打开：遗留列表不装状态快捷按钮', () => {
    const item = createListItem();
    renderListStatusQuickActions(item, 'ABC-001', settingsOf(false, true));
    expect(item.querySelector('.jdb-list-status-actions')).toBeNull();
    expect(item.querySelectorAll('.jdb-list-status-action')).toHaveLength(0);
  });

  it('主开关关闭 + 子开关打开：遗留列表同样不装收藏快捷按钮', () => {
    const item = createListItem();
    renderListFavoriteQuickAction(item, 'ABC-001', settingsOf(false, undefined, true));
    expect(item.querySelector('.jdb-list-favorite-actions')).toBeNull();
  });

  it('主开关打开 + 子开关关闭：不装（确认门没写反）', () => {
    const item = createListItem();
    renderListStatusQuickActions(item, 'ABC-001', settingsOf(true, false));
    expect(item.querySelector('.jdb-list-status-actions')).toBeNull();
  });

  it('主开关打开 + 子开关打开：三档状态按钮照常出现', () => {
    const item = createListItem();
    renderListStatusQuickActions(item, 'ABC-001', settingsOf(true, true));
    const labels = Array.from(item.querySelectorAll('.jdb-list-status-action')).map((b) => b.textContent);
    expect(labels).toEqual(['已阅', '想看', '已看']);
  });

  it('主开关中途关掉：已渲染的快捷按钮被清掉，不留残留', () => {
    const item = createListItem();
    renderListStatusQuickActions(item, 'ABC-001', settingsOf(true, true));
    expect(item.querySelector('.jdb-list-status-actions')).not.toBeNull();
    renderListStatusQuickActions(item, 'ABC-001', settingsOf(false, true));
    expect(item.querySelector('.jdb-list-status-actions')).toBeNull();
  });
});
