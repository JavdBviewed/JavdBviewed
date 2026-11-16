/**
 * @file lineLatency.test.ts
 * @description 线路测速分级判定纯函数测试（2026-11-16 拍板口径：≤450 可用；450~1000 可用-延迟高；>1000/超时/失败 不可用）
 * @module shared
 */
import { describe, expect, it } from 'vitest';
import {
  judgeLineLatency,
  LINE_LATENCY_OK_MAX_MS,
  LINE_LATENCY_SLOW_MAX_MS,
} from './lineLatency';

describe('judgeLineLatency 分级阈值', () => {
  it('阈值常量为 450 / 1000', () => {
    expect(LINE_LATENCY_OK_MAX_MS).toBe(450);
    expect(LINE_LATENCY_SLOW_MAX_MS).toBe(1000);
  });

  it('≤450ms 判 ok（可用，绿色口径）', () => {
    for (const ms of [0, 100, 449, 450]) {
      const j = judgeLineLatency({ latencyMs: ms });
      expect(j.level, `latency=${ms}`).toBe('ok');
      expect(j.available).toBe(true);
      expect(j.label).toBe(`线路可用，延迟 ${ms}ms`);
    }
  });

  it('450~1000ms 判 slow（可用但提示延迟较高）', () => {
    for (const ms of [451, 472, 800, 999, 1000]) {
      const j = judgeLineLatency({ latencyMs: ms });
      expect(j.level, `latency=${ms}`).toBe('slow');
      expect(j.available, `slow 必须参与可用性判定（与 ok 同等）`).toBe(true);
      expect(j.label).toBe(`线路可用，延迟 ${ms}ms，体验可能不佳`);
    }
  });

  it('>1000ms 判 down（不可用，沿用现文案）', () => {
    for (const ms of [1001, 1500, 30000]) {
      const j = judgeLineLatency({ latencyMs: ms });
      expect(j.level, `latency=${ms}`).toBe('down');
      expect(j.available).toBe(false);
      expect(j.label).toBe(`线路不可用，耗时 ${ms}ms`);
    }
  });

  it('探测失败（failed=true）无论耗时判 down，含 472ms 快速失败场景', () => {
    for (const ms of [12, 472, 900]) {
      const j = judgeLineLatency({ latencyMs: ms, failed: true });
      expect(j.level, `latency=${ms}`).toBe('down');
      expect(j.available).toBe(false);
      expect(j.label).toBe(`线路不可用，耗时 ${ms}ms`);
    }
  });

  it('超时（耗时达到超时上限后失败）判 down', () => {
    // 5s 探测超时：AbortError 抛出，latency≈5000
    const j = judgeLineLatency({ latencyMs: 5000, failed: true });
    expect(j.level).toBe('down');
    expect(j.available).toBe(false);
  });

  it('负值哨兵（-1，历史缓存失败标记）判 down 且文案不带负数耗时', () => {
    const j = judgeLineLatency({ latencyMs: -1 });
    expect(j.level).toBe('down');
    expect(j.available).toBe(false);
    expect(j.label).toBe('线路不可用，探测失败');

    const jFailed = judgeLineLatency({ latencyMs: -1, failed: true });
    expect(jFailed.level).toBe('down');
    expect(jFailed.label).toBe('线路不可用，探测失败');
  });

  it('非有限数值（NaN/Infinity）按不可用兜底，不抛异常', () => {
    expect(judgeLineLatency({ latencyMs: NaN }).level).toBe('down');
    expect(judgeLineLatency({ latencyMs: Infinity }).level).toBe('down');
    expect(judgeLineLatency({ latencyMs: -Infinity }).level).toBe('down');
  });

  it('available 恒等于 level !== "down"', () => {
    for (const ms of [449, 450, 451, 1000, 1001, -1]) {
      for (const failed of [false, true]) {
        const j = judgeLineLatency({ latencyMs: ms, failed });
        expect(j.available).toBe(j.level !== 'down');
      }
    }
  });
});
