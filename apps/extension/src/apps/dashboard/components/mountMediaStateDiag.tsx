/**
 * @file mountMediaStateDiag.tsx
 * @description 番号库页底部那块「这条为什么没算已看」的挂载：把媒体库页已有的取证入口，用同一块面板接到番号库页
 * @module apps/dashboard/components
 *
 * 为什么这一处也要有（12-08 用户实测）：用户发现"这条没算成已看"的时刻，是在**番号库**看到那枚牌子的那一刻，
 * 不是回到媒体库页之后。12-08 只把入口落在媒体库页（提交 11e819e4d），于是用户在起疑的那一页问不出来，
 * 得先换一页再填一遍番号。这块补的就是"在哪儿看见牌子，就在哪儿问"。
 *
 * 与 `mountSiteFieldComparison.tsx` 同一家族手法：模板给节点、按导出的标识找节点、
 * 缺节点在控制台留一条指回模板的告警、切走收起、释放拆掉。
 * 样式沿用 `mediaPage.css` 的 `ml-state-diag*` 那套：媒体库 tab 静态 import 了
 * `MediaLibraryPage`，这份 CSS 本来就在 dashboard 产物里，番号库页因此不需要再造一套样式，
 * 也不往这一页注入 preflight（与 `mountSiteFieldComparison` 同一个考虑）。
 *
 * 两处同源是这个入口的前提，所以这里**只挂现成组件**：
 *  - 判定只来自 `dashboard/mediaStateDiagEntry.ts` 的 `runMediaStateDiag`（面板内部调用）；
 *  - 文案只来自 `mediaStateDiagWords.ts`（九环人话表在那里）；
 *  - 拼装只来自 `mediaStateDiagReadout.ts`（界面上那几行与「复制这段」的文本同源）；
 *  - 节点标识只来自 `mediaStateDiagReadout.ts` 的 `MEDIA_STATE_DIAG_PANEL_ID`。
 * 本文件一个字都不抄判定、不抄文案表、不抄环号。抄了就出现两套说法，
 * 而这两页给用户的解释会各自漂移——那正是这次要消灭的东西。
 * 同源关系与挂载落点由 `tests/regression/mediaStateDiagRecordsMount.test.ts` 钉住
 * （判例：12-01 改版删掉宿主节点，「媒体影片资料同步」面板整块静默消失）。
 *
 * 节点 id 会不会和媒体库页那一份撞：不会。两处各自受"在不在用户眼前"控制——
 * 媒体库页把 isActive 传给面板（不在眼前就 return null），这一页不在眼前时 root.render(null)，
 * 同一时刻最多只有一块面板在 DOM 里，所以 `getElementById` 不会读到两份。
 */
import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MediaStateDiagPanel } from '../pages/media/MediaStateDiagPanel';

/**
 * 番号库页上这块的节点标识。
 * 唯一出处在本文件，模板 `apps/extension/src/dashboard/partials/tabs/records.html` 照着写这一个 id；
 * 两边不一致就让 `tests/regression/mediaStateDiagRecordsMount.test.ts` 变红。
 */
export const MEDIA_STATE_DIAG_RECORDS_MOUNT_ID = 'media-state-diag-records';

/** 缺节点时的告警要指回模板，改版的人一眼知道该补哪儿。 */
const RECORDS_TEMPLATE_PATH = 'apps/extension/src/dashboard/partials/tabs/records.html';

let root: Root | undefined;
/** 番号库这一页当前是不是摆在用户眼前：不在眼前就收起，别在后台留一条随时可点的取证入口。 */
let visible = false;

function paint(): void {
  if (!root) return;
  // 不在眼前就清空这块：取证是点一次问一次，收起不需要停任何轮询。
  root.render(visible ? createElement(MediaStateDiagPanel) : null);
}

/** 进番号库时挂上这块；节点不在就在控制台留一条指回模板的告警，界面上不向用户报错。 */
export function mountMediaStateDiag(): void {
  visible = true;
  if (root) {
    paint();
    return;
  }
  const container: HTMLElement | null = document.getElementById(MEDIA_STATE_DIAG_RECORDS_MOUNT_ID);
  if (!container) {
    console.warn(`[records] 番号库页没有 id 为 "${MEDIA_STATE_DIAG_RECORDS_MOUNT_ID}" 的节点，「这条为什么没算已看」不会出现；请检查 ${RECORDS_TEMPLATE_PATH}`);
    return;
  }
  root = createRoot(container);
  paint();
}

/** 切走番号库时收起这块；换回媒体库页时也不会留两份。 */
export function hideMediaStateDiag(): void {
  visible = false;
  paint();
}

/** 页面释放时彻底拆掉，回到未挂载状态。上一次查到的结果不留——这块每次都要重新问一遍才作数。 */
export function unmountMediaStateDiag(): void {
  visible = false;
  const current = root;
  root = undefined;
  try {
    current?.unmount();
  } catch {
    // 与其余 tab 释放一致：卸载失败不阻断后续清理。
  }
}
