/**
 * @file codeRedaction.ts
 * @description 日志中心落库前的番号脱敏：日志会长期留在本地库并可一键导出，
 *              不该变成「用户看过哪些作品」的浏览记录。
 * @module platform/logging
 *
 * 只在存储边界（DB:LOGS_ADD / DB:LOGS_BULK）生效，因此控制台输出、界面提示都不受影响，
 * 而任何上下文（后台 / 内容脚本 / dashboard）写进来的消息都会被覆盖到。
 *
 * 规则刻意保守，并且只替换番号本体、保留前面的指称词，脱敏后仍可读出「这是哪条日志」：
 * - `ABC-123` / `abcd1234` / `fc2-ppv-1234567`：字母（可带连字符）+ 2~7 位数字；
 * - `123456_001` / `123456-01`：数字加分段尾号（无码形态）；
 * - 裸 5~7 位数字只在紧跟「番号/code/id」这类指称词时才算番号（JavDB 的数字型作品号就是这一形）；
 *   其它裸数字一律放过——日志里的裸数字几乎全是耗时、计数、任务 id，遮掉只会让日志没法看
 *   （实测：历史命中里裸数字那一档基本来自编排器的 phase/metrics JSON）。
 *
 * 已知取舍：字符集/标准名之类「字母-数字」写法（如 ISO-8601）会被误当番号，
 * 这类消息在日志里极少出现，误伤比漏伤便宜，测试里把这条行为写死。
 */

// 分支一：番号形；分支二：指称词 + 裸数字（label 捕获组留着不复用）。
const CODE_TOKEN_SOURCE = '\\b[A-Za-z]{2,7}-?\\d{2,7}\\b|\\b\\d{5,7}[_-]\\d{1,4}\\b|(?:番号|番號|code|id)\\W{0,3}(\\d{5,7}(?:[_-]\\d{1,4})?)';

/** 带全局与忽略大小写标志，供逐条替换使用；每次替换前会重置 lastIndex。 */
export const CODE_TOKEN_RE = new RegExp(CODE_TOKEN_SOURCE, 'gi');

/** 单条判定用（不带 g，避免 lastIndex 复用踩坑）。 */
const CODE_TOKEN_TEST = new RegExp(CODE_TOKEN_SOURCE, 'i');

const REPLACEMENT = '番号';

export function containsCodeToken(text: string): boolean {
  return CODE_TOKEN_TEST.test(text);
}

/**
 * 把消息里的番号换成「番号」，指称词保留（`已复制番号: 774412` → `已复制番号: 番号`）。
 * 幂等：脱敏过的文本再跑一遍不再变化（「番号」本身不含番号形，且 `\d{5,7}` 分支要求前面是指称词 + 非数字间隔）。
 */
export function redactCodeTokens(text: string): string {
  if (!text || !CODE_TOKEN_TEST.test(text)) return text;
  CODE_TOKEN_RE.lastIndex = 0;
  return text.replace(CODE_TOKEN_RE, (match, label?: string) => (label ? match.slice(0, match.length - label.length) + REPLACEMENT : REPLACEMENT));
}
