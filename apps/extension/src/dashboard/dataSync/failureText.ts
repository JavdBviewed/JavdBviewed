/**
 * @file failureText.ts
 * @description 把"哪一步失败 + 为什么失败"说成一句话，且不叠前缀
 * @module dashboard/dataSync
 *
 * 同步链路上每一层都想给自己的失败加个名头，结果同一句话被套了三层：
 * 「已观看同步失败：已观看同步失败: 已观看同步失败：取不到账号信息」。
 * 规矩定成一条：谁第一个说话谁加名头，后面各层原样往外传。
 * 靠"这句话里是不是已经有『失败』"来判断，不靠调用顺序，因此任一层单独被调也不会叠。
 */

const FAILURE_LABEL = /失败\s*[:：]/;

/**
 * 取出一段能给人看的原因文本。
 */
export function syncFailureReason(error: unknown): string {
  if (error instanceof Error && error.message.trim() !== '') return error.message.trim();
  if (typeof error === 'string' && error.trim() !== '') return error.trim();
  return '原因未知';
}

/**
 * 组装失败说明：默认加上「<环节>失败：」的名头；已经带过名头的原样返回。
 */
export function syncFailureText(label: string, error: unknown): string {
  const reason = syncFailureReason(error);
  if (FAILURE_LABEL.test(reason)) return reason;
  const prefix = label.endsWith('失败') ? label : `${label}失败`;
  return `${prefix}：${reason}`;
}
