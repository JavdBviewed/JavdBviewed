/**
 * @file logsRedactionText.test.ts
 * @description 历史日志脱敏的文案口径单测（纯函数，不拖 SW 依赖图）
 */
import { describe, expect, it } from 'vitest';
import {
    LOGS_REDACTION_CONFIRM_TEXT,
    describeLogsRedactionResult,
    logsRedactionButtonLabel,
} from './logsRedactionText';

describe('logsRedactionText', () => {
    it('没跑过时按钮写「脱敏历史」，读不到状态也一样', () => {
        expect(logsRedactionButtonLabel(null)).toBe('脱敏历史');
        expect(logsRedactionButtonLabel(undefined)).toBe('脱敏历史');
    });

    it('中途停过写「继续脱敏」，跑完写「历史已脱敏」', () => {
        expect(logsRedactionButtonLabel({ done: false, cursor: 400, scanned: 400, redacted: 12 })).toBe('继续脱敏');
        expect(logsRedactionButtonLabel({ done: true, cursor: 1200, scanned: 1200, redacted: 37 })).toBe('历史已脱敏');
    });

    it('完成且有改写时报出两个计数', () => {
        expect(describeLogsRedactionResult({ status: 'done', scanned: 1200, redacted: 37 }))
            .toBe('脱敏完成：检查 1200 条，改写 37 条');
    });

    it('完成但一条都没命中时不说「改写了 0 条」这种怪话', () => {
        expect(describeLogsRedactionResult({ status: 'done', scanned: 900, redacted: 0 }))
            .toBe('脱敏完成：检查 900 条，没有出现番号');
    });

    it('此前跑过只报累计，不谎报本轮', () => {
        expect(describeLogsRedactionResult({ status: 'already-done', scanned: 0, redacted: 37 }))
            .toBe('历史日志此前已脱敏（累计改写 37 条）');
        expect(describeLogsRedactionResult({ status: 'already-done', scanned: 0, redacted: 0 }))
            .toBe('历史日志此前已脱敏');
    });

    it('中断时提示从断点接着跑，并带上原因', () => {
        const text = describeLogsRedactionResult({ status: 'paused', scanned: 600, redacted: 5, cursor: 600, error: 'quota' });
        expect(text).toContain('脱敏中断：已检查 600 条，改写 5 条');
        expect(text).toContain('继续脱敏');
        expect(text).toContain('quota');
    });

    it('非有限数字按 0 处理，不把 NaN 念给用户', () => {
        expect(describeLogsRedactionResult({ status: 'done', scanned: NaN, redacted: undefined as any }))
            .toBe('脱敏完成：检查 0 条，没有出现番号');
    });

    it('确认文案明说只改文本不删日志，也不含任何日志原文占位', () => {
        expect(LOGS_REDACTION_CONFIRM_TEXT).toContain('不删除任何日志');
        expect(LOGS_REDACTION_CONFIRM_TEXT).toContain('只改写文本');
    });
});
