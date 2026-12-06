/**
 * @file mountSiteFieldComparison.tsx
 * @description 番号库页底部那块「查一个番号，看各站分别记成什么」的挂载：
 *              把跨站取值对照搬到扩展自己的页面里，让这条链的发送方天然合规
 * @module apps/dashboard/components
 *
 * 为什么要换宿主（12-07）：上一版把这块接在原站详情页的「已有记录资料」折叠区上，实测读不出东西——
 * `SOURCE_MOVIE:QUERY` / `SOURCE_MOVIE:PROJECT` 这一族消息的发送方校验只认同扩展自己的 Dashboard
 * 顶层页面（`platform/browser/dashboardSender.ts`，契约 `.trellis/spec/frontend/site-source-projection.md`
 * §3 第 8 条，既有锁 `tests/extension/sourceProjectionSender.test.ts` 不许放宽）。内容页第一条消息就被
 * 挡回「来源资料只能在扩展自己的界面里查看」，一次库读都不发生，跟站点无关。搬到番号库页之后同一条链读得出来，
 * 界面也不必再解释「为什么这里看不到东西」。
 *
 * 与同一家族的另两处（`mountSourceDiscoveryBoard.tsx` 新站发现、`mountSiteListBrowser.tsx` 收藏中心按站点）
 * 用的是同一套手法：模板给节点、按导出的标识找节点、缺节点在控制台留一条指回模板的告警、
 * 切走收起、释放拆掉。区别只在样式来源：那块两块复用 Tailwind 组件所以带 `ui/styles/globals.css`，
 * 这块用番号库页自己的 class（见 `SiteFieldComparisonBoard.tsx` 头部说明），不往这一页注入 preflight。
 *
 * 挂载点 id 的对应关系由 tests/regression/siteFieldComparisonMount.test.ts 钉住：
 * 12-01 那次「媒体影片资料同步」面板因模板删了节点而整块静默消失，就是缺这种锁。
 */
import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { resetSiteFieldComparisonView, SiteFieldComparisonBoard } from './SiteFieldComparisonBoard';
import { clearSiteFieldComparison } from './siteFieldComparison';

/**
 * 番号库页上这块的节点标识。
 * 唯一出处是 apps/extension/src/dashboard/partials/tabs/records.html，改名要两处一起改。
 */
export const SITE_FIELD_COMPARISON_MOUNT_ID = 'site-field-comparison';

let root: Root | undefined;
/** 番号库页当前是不是摆在用户面前：不在眼前就收起这块，别在后台留着一片没人看的对照。 */
let visible = false;

function paint(): void {
  if (!root) return;
  // 页面不在眼前就清空这块。这块本来也只在点查询时读，收起不需要停任何轮询。
  root.render(visible ? createElement(SiteFieldComparisonBoard) : null);
}

/** 进番号库时挂上这块；节点不在就在控制台留一条指回模板的告警，界面上不向用户报错。 */
export function mountSiteFieldComparison(): void {
  visible = true;
  if (root) {
    paint();
    return;
  }
  const container: HTMLElement | null = document.getElementById(SITE_FIELD_COMPARISON_MOUNT_ID);
  if (!container) {
    console.warn(`[records] 番号库页没有 id 为 "${SITE_FIELD_COMPARISON_MOUNT_ID}" 的节点，各站对照不会出现；请检查 apps/extension/src/dashboard/partials/tabs/records.html`);
    return;
  }
  root = createRoot(container);
  paint();
}

/** 离开番号库（切走标签页）时收起这块；上一次查到的对照留着，回来直接回显，不再发一遍消息。 */
export function hideSiteFieldComparison(): void {
  visible = false;
  paint();
}

/** 页面释放时彻底拆掉，回到未挂载状态，并把这块的会话读数一起丢掉。 */
export function unmountSiteFieldComparison(): void {
  visible = false;
  resetSiteFieldComparisonView();
  clearSiteFieldComparison();
  const current = root;
  root = undefined;
  try {
    current?.unmount();
  } catch {
    // 与其余 tab 释放一致：卸载失败不阻断后续清理。
  }
}
