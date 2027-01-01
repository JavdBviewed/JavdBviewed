/**
 * @file listEnhancementManagerAppendWiring.test.ts
 * @description 源码锁：滚动翻页 onItemsAppended 必须对新卡补跑 enhanceItem（幂等）+ processListItems。
 * 超排页（.jdb-super-ranking-grid）无 MutationObserver 覆盖，该回调是新卡增强的唯一补齐入口；
 * fetched 分支 observer 亦覆盖，重复调用由 data-list-enhanced 守卫幂等。
 * manager 直接实例化依赖 chrome API（jsdom 不可用），按仓内 source-lock 先例锁接线存在性。
 * @module features/listEnhancement
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = readFileSync(fileURLToPath(new URL('./listEnhancementManager.ts', import.meta.url)), 'utf8');

describe('onItemsAppended 新卡补齐接线（source lock）', () => {
  it('事件 items 走 listSorting + enhanceItem + processListItems（extract 过滤）', () => {
    const idx = SRC.indexOf('onItemsAppended:');
    expect(idx, 'manager 未接线 onItemsAppended').toBeGreaterThan(-1);
    const seg = SRC.slice(idx, idx + 1200);
    expect(seg).toContain('listSortingController.handleItemsAppended(event)');
    expect(seg).toContain('this.enhanceItem(');
    expect(seg).toContain('processListItems(');
    expect(seg).toContain('extractListItemVideoInfo');
    // 追加卡片显式通知内容过滤引擎，不再只依赖 DOM 观察器根是否覆盖到追加容器
    expect(seg).toContain('contentFilterManager.notifyItemsAppended(event.items)');
  });

  it('onNewItems 观察器捕获的新卡同样显式送内容过滤引擎（与 onItemsAppended 同批口径）', () => {
    const idx = SRC.indexOf('onNewItems:');
    expect(idx, 'manager 未接线 onNewItems').toBeGreaterThan(-1);
    const seg = SRC.slice(idx, idx + 800);
    expect(seg).toContain('contentFilterManager.notifyItemsAppended(items)');
  });
});
