/**
 * @file selection.ts
 * @description 选源策略，移植自 javbuddy `jbPickByPriority`：
 *              固定优先级（数组序）+ 整体预算截断 + 中字优先 4s 窗（窗过即用最快成功者，不回头）
 * @module features/inlinePlayer
 */

export interface SelectableResult {
  ok: boolean;
  hasSub?: boolean;
}

export interface BudgetExtension {
  /** 触发延长的信号（如某源进入 Cloudflare 真实标签回退） */
  signal: Promise<unknown>;
  /** 延长后的总预算（从选源开始计时） */
  budgetMs: number;
}

export interface PickOptions {
  /** 中字优先：中字成功者立即终选；无中字领先者等中字窗关闭或全落定 */
  subPrefer?: boolean;
  /** 中字等待窗口（毫秒）；窗过立即用最快的已成功源 */
  subWaitMs?: number;
  /** 预算延时：Cloudflare 回退触发后把整体预算从 budgetMs 放宽到 budgetMs 字段 */
  extendBudget?: BudgetExtension;
}

/**
 * 在若干源任务里按策略选出胜者；无任何成功者返回 null。
 * 预算到点时不取消底层请求，只停止等待。
 */
export function pickByPriority<T extends SelectableResult>(
  tasks: ReadonlyArray<Promise<T | null>>,
  budgetMs: number,
  opts: PickOptions = {},
): Promise<T | null> {
  return new Promise((resolve) => {
    const n = tasks.length;
    if (n === 0) {
      resolve(null);
      return;
    }
    const subPrefer = opts.subPrefer === true;
    const subWaitMs = Number(opts.subWaitMs) || 0;
    const results: Array<T | null | undefined> = new Array(n).fill(undefined);
    let settled = false;
    let subWindowOver = false;
    const timers: Array<ReturnType<typeof setTimeout>> = [];
    let budgetTimer: ReturnType<typeof setTimeout> | null = null;
    const startedAt = Date.now();

    const finish = (val: T | null) => {
      if (settled) return;
      settled = true;
      timers.forEach((t) => clearTimeout(t));
      if (budgetTimer) clearTimeout(budgetTimer);
      resolve(val);
    };
    const firstOk = (): T | null => {
      for (let k = 0; k < n; k++) {
        const r = results[k];
        if (r && r.ok) return r;
      }
      return null;
    };
    const pickWinner = (): T | null => {
      for (let k = 0; k < n; k++) {
        const r = results[k];
        if (r && r.ok && r.hasSub) return r;
      }
      return firstOk();
    };
    const allSettled = (): boolean => {
      for (let k = 0; k < n; k++) {
        if (results[k] === undefined) return false;
      }
      return true;
    };

    if (subPrefer && subWaitMs > 0) {
      timers.push(setTimeout(() => {
        if (settled) return;
        subWindowOver = true;
        finish(firstOk());
      }, subWaitMs));
    }

    const settle = (i: number, res: T | null | undefined) => {
      if (results[i] !== undefined) return;
      results[i] = res && res.ok ? res : null;
      if (settled) return;
      if (!subPrefer) {
        for (let k = 0; k < n; k++) {
          const r = results[k];
          if (r === undefined) return;
          if (r && r.ok) {
            finish(r);
            return;
          }
        }
        finish(null);
        return;
      }
      const w = pickWinner();
      if (!w) {
        if (allSettled()) finish(null);
        return;
      }
      if (w.hasSub || allSettled() || subWindowOver) finish(w);
    };

    tasks.forEach((task, i) => {
      Promise.resolve(task).then(
        (res) => settle(i, res),
        () => settle(i, null),
      );
    });

    const armBudget = (ms: number) => {
      if (budgetTimer) clearTimeout(budgetTimer);
      budgetTimer = setTimeout(() => {
        if (settled) return;
        finish(pickWinner());
      }, Math.max(0, ms));
    };
    if (budgetMs > 0) {
      armBudget(budgetMs);
      const extension = opts.extendBudget;
      if (extension) {
        Promise.resolve(extension.signal).then(
          () => {
            if (settled) return;
            const remaining = extension.budgetMs - (Date.now() - startedAt);
            armBudget(remaining > 0 ? remaining : 0);
          },
          () => undefined,
        );
      }
    }
  });
}
