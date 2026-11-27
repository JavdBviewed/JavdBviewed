/**
 * @file logsRedactionText.ts
 * @description 历史日志番号脱敏的文案口径 —— 纯函数，日志页与单测共用同一套说法
 * @module dashboard/tabs
 *
 * 为什么单拆一个文件：回填本体在 `platform/logging/logsHistoryRedaction.ts`（SW 侧），
 * 而这里只管「怎么把结果说给用户」。文案要能单测，又不该把 SW 的整张依赖图拖进测试里
 * （判例见 `spec/frontend/quality.md`「定时器与模块加载」），所以做成零依赖纯函数。
 *
 * 隐私口径：这里的所有函数**只吃计数**，任何日志原文都不该传进来——消息正文里可能带番号。
 */

/** 一次回填的返回值（与 `LogsHistoryRedactionResult` 同形，这里不引类型以免跨层依赖）。 */
export interface LogsRedactionResultLike {
    status: 'already-done' | 'done' | 'paused';
    scanned: number;
    redacted: number;
    cursor?: number;
    error?: string;
}

/** 断点状态（只读进度）。 */
export interface LogsRedactionStateLike {
    done: boolean;
    cursor: number;
    scanned: number;
    redacted: number;
}

const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

/**
 * 按钮文案：没跑过给「脱敏历史」，中途停过给「继续脱敏」，跑完给「历史已脱敏」。
 * 状态读不到（旧后台无该消息）也回落到「脱敏历史」，不显示成禁用态——用户仍可以试。
 */
export function logsRedactionButtonLabel(state: LogsRedactionStateLike | null | undefined): string {
    if (!state) return '脱敏历史';
    if (state.done) return '历史已脱敏';
    if (count(state.cursor) > 0) return '继续脱敏';
    return '脱敏历史';
}

/** 结果播报（点完按钮之后）。 */
export function describeLogsRedactionResult(result: LogsRedactionResultLike): string {
    const scanned = count(result.scanned);
    const redacted = count(result.redacted);
    if (result.status === 'already-done') {
        return redacted > 0 ? `历史日志此前已脱敏（累计改写 ${redacted} 条）` : '历史日志此前已脱敏';
    }
    if (result.status === 'paused') {
        const reason = result.error ? `（${result.error}）` : '';
        return `脱敏中断：已检查 ${scanned} 条，改写 ${redacted} 条，下次点「继续脱敏」从断点接着跑${reason}`;
    }
    return redacted > 0
        ? `脱敏完成：检查 ${scanned} 条，改写 ${redacted} 条`
        : `脱敏完成：检查 ${scanned} 条，没有出现番号`;
}

/** 二次确认文案：说清「只改文本、不删日志、可续跑」，别让用户以为是清理。 */
export const LOGS_REDACTION_CONFIRM_TEXT =
    '将逐批检查本机历史日志，把其中出现的番号替换成「番号」二字。'
    + '只改写文本，不删除任何日志，也不上传；中途关掉页面下次可接着跑。确定开始吗？';
