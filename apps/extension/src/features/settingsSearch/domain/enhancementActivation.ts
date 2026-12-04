/**
 * @file enhancementActivation.ts
 * @description 设置搜索命中「功能增强设置」里的某条设置时，通知该页切到目标位置的事件契约。
 *              事件名与载荷只在这里定义一次：搜索侧（派发）与增强设置页（监听）都从这里引，
 *              避免同一份字面量在两个消费点各抄一遍（改一处漏一处就静默失灵）。
 * @module features/settingsSearch/domain
 */

/** 事件名：设置搜索揭示命中控件后派发，增强设置页监听并据此切换位置。 */
export const ENHANCEMENT_ACTIVATE_SUBTAB_EVENT = 'jdb:enhancement:activate-subtab';

/**
 * 事件载荷：
 * - `subtab`：命中控件所在的分组（列表页/影片页/演员页/其他）。旧口径，页面落到该组第一卡；
 * - `enhancementFeature`：命中控件所在功能卡的卡名（取自卡片自带的 data-enhancement-feature）。
 *   新口径，页面按功能树换成那张卡直达；卡名不认识时退回旧口径，不误跳。
 */
export interface EnhancementSubtabActivationDetail {
  subtab?: string;
  enhancementFeature?: string;
}
