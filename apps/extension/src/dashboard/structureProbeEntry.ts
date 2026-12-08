/**
 * @file structureProbeEntry.ts
 * @description 结构探针的调用入口：在扩展自己的页面控制台里敲一行，拿当前标签页的结构
 * @module dashboard
 *
 * **这是只读入口，可以直接用**：读的是标签页已经加载好的结构属性，不写存储、不发请求、
 * 不改任何数据，敲错了最多是多跑一遍读数。同批里只有 stripchatFollowsEntry 会改数据（要显式传参）、
 * profileDiagEntry 会发请求并写账号信息（也要显式传参）。
 *
 * 用法（任一扩展页面，例如控制面板 dashboard）：
 *   1. 先把要看的那个站点页面开着并切到前台（探针跑在当前活动标签页上）
 *   2. 在 dashboard 的开发者控制台里执行：`await window.__JAVDB_STRUCTURE_PROBE__()`
 *   3. 要复制给他人：`copy(JSON.stringify(await window.__JAVDB_STRUCTURE_PROBE__(), null, 2))`
 *
 * 输出只有标签名、类名、属性名、数量与层级形态：文本内容、用户名、标题、图片地址、链接
 * 都不在里面——这是探针实现决定的（只读结构属性），不是事后过滤。
 *
 * 这个入口只在扩展页面暴露，网页里拿不到；不写日志、不落存储。
 */
import { STRUCTURE_PROBE_MESSAGE_TYPE, type StructureProbeResponse } from '../shared/protocols/structureProbeMessage';
import { sendRuntimeMessage } from '../platform/browser/runtimeMessages';

declare global {
  interface Window {
    __JAVDB_STRUCTURE_PROBE__?: (options?: { minItems?: number; maxCandidates?: number; maxDepth?: number }) => Promise<StructureProbeResponse>;
  }
}

/** 发起一次结构探针；返回后台的结果或拒绝原因。 */
export async function requestStructureProbe(options: { minItems?: number; maxCandidates?: number; maxDepth?: number } = {}): Promise<StructureProbeResponse> {
  try {
    const response = await sendRuntimeMessage<StructureProbeResponse>({ type: STRUCTURE_PROBE_MESSAGE_TYPE, ...options });
    if (response && typeof response === 'object' && 'ok' in response) return response;
    return { ok: false, reason: 'probe-failed' };
  } catch {
    // 不把异常文本回显出去：里面可能带页面地址之外的信息
    return { ok: false, reason: 'probe-failed' };
  }
}

/** 挂到 window 上供控制台调用（幂等：重复调用不覆盖成多个包装）。 */
export function installStructureProbeConsoleEntry(host: Window = window): void {
  if (host.__JAVDB_STRUCTURE_PROBE__) return;
  host.__JAVDB_STRUCTURE_PROBE__ = (options = {}) => requestStructureProbe(options);
}
