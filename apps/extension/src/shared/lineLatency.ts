/**
 * @file lineLatency.ts
 * @description 线路测速分级判定单一纯函数（全仓唯一口径，UI/toast/徽章/可用性消费侧都必须经由此处）
 *
 * 2026-11-16 拍板口径（替换旧「200/500/1000 展示档 + 探测未抛异常即可用」的双轨标准）：
 * - ≤450ms：可用（ok，绿色，体验良好）
 * - 450ms～1000ms：可用但延迟较高（slow，黄色，文案提示「体验可能不佳」；参与轮转/适配判定与 ok 同等）
 * - >1000ms 或 超时/请求失败（HEAD 探测抛错、405/403 拒探测等）：不可用（down，红色，沿用现文案）
 *
 * @module shared
 */

/** ok 档上界（含）：latency ≤ 450ms 判可用且体验良好 */
export const LINE_LATENCY_OK_MAX_MS = 450;

/** slow 档上界（含）：450 < latency ≤ 1000ms 判可用-延迟高；> 1000ms 判不可用 */
export const LINE_LATENCY_SLOW_MAX_MS = 1000;

/** 线路延迟分级档位 */
export type LineLatencyLevel = 'ok' | 'slow' | 'down';

export type LineLatencyInput = {
  /** 实测耗时（ms）；历史缓存失败哨兵传 -1（等价 failed） */
  latencyMs: number;
  /** 探测本身失败（网络错误 / 超时中止 / HEAD 被 405·403 拒绝等），为 true 时无论耗时判不可用 */
  failed?: boolean;
};

export type LineLatencyJudgement = {
  /** 分级档位 */
  level: LineLatencyLevel;
  /** toast 展示文案（含「线路」前缀，直接可播） */
  label: string;
  /** 是否按「可用」参与可用性判定（轮转/站点支持等消费侧使用；slow 恒为 true） */
  available: boolean;
};

/**
 * 线路测速判定唯一入口：输入耗时/错误 → 输出分级 + 文案 + 可用性布尔。
 *
 * 边界约定：450ms 归 ok，451ms 归 slow，1000ms 归 slow，1001ms 归 down；
 * 非有限数值（NaN/Infinity）与负值哨兵一律按 down 兜底。
 */
export function judgeLineLatency(input: LineLatencyInput): LineLatencyJudgement {
  const { failed = false } = input;
  const latencyMs = Number.isFinite(input.latencyMs) ? input.latencyMs : -1;

  if (failed || latencyMs < 0) {
    return {
      level: 'down',
      label: latencyMs >= 0 ? `线路不可用，耗时 ${latencyMs}ms` : '线路不可用，探测失败',
      available: false,
    };
  }

  if (latencyMs > LINE_LATENCY_SLOW_MAX_MS) {
    return {
      level: 'down',
      label: `线路不可用，耗时 ${latencyMs}ms`,
      available: false,
    };
  }

  if (latencyMs > LINE_LATENCY_OK_MAX_MS) {
    return {
      level: 'slow',
      label: `线路可用，延迟 ${latencyMs}ms，体验可能不佳`,
      available: true,
    };
  }

  return {
    level: 'ok',
    label: `线路可用，延迟 ${latencyMs}ms`,
    available: true,
  };
}

/**
 * 按档位返回 toast 语气（success/warning/error），两个仪表盘 UI 共用。
 */
export function lineLatencyToastTone(level: LineLatencyLevel): 'success' | 'warning' | 'error' {
  if (level === 'ok') return 'success';
  if (level === 'slow') return 'warning';
  return 'error';
}

/**
 * 按档位返回徽章既有 CSS 类名（绿=excellent / 黄=medium / 红=poor），
 * 避免新增 CSS 破坏 layout 锁计数。
 */
export function lineLatencyBadgeClass(level: LineLatencyLevel): 'latency-excellent' | 'latency-medium' | 'latency-poor' {
  if (level === 'ok') return 'latency-excellent';
  if (level === 'slow') return 'latency-medium';
  return 'latency-poor';
}

/**
 * 按档位返回徽章背景色（站点既有 token，禁止杜撰新色值）。
 *
 * token 双写说明：新 UI 栈 token（--color-success 等，globals chunk）与 legacy 栈
 * （--success 等，dashboard 常载 CSS）不保证同批加载，取 `var(--color-*, var(--legacy))`
 * 回退链，任一栈就位都能拿到主题正确色。
 *
 * 2026-11-17 现场反馈「颜色没生效」的兜底通道：React 页徽章渐变规则挂在懒加载 CSS chunk 的
 * 复合选择器下，chunk 未就位时徽章退化为无底色旧样式；此函数供 UI 直接写 inline style，
 * 与 lineLatencyBadgeClass 双通道保证 绿/黄/红 三档底色必现。
 */
export function lineLatencyBadgeBackground(level: LineLatencyLevel): string {
  if (level === 'ok') return 'var(--color-success, var(--success))';
  if (level === 'slow') return 'var(--color-warning, var(--warning))';
  return 'var(--color-danger, var(--danger, var(--error)))';
}
