import type { NewWorkRecord } from '../../types';
import type { StoredSiteLink } from '../../features/routeManagement/siteLink';
import type { NewWorksQueryFilters } from './newWorksFilterTypes';
import {
  NEW_WORKS_BATCH_OPEN_PERFORMANCE_NOTICE,
  UNREAD_BATCH_OPEN_INTERVAL_MS,
  UNREAD_BATCH_OPEN_INTERVAL_SECONDS,
  UNREAD_BATCH_OPEN_SIZE,
  pickUnreadBatchOpenTargets,
} from './newWorksBatchOpenPolicy';

type MessageType = 'success' | 'error' | 'info' | 'warn' | 'warning';
type ConfirmType = 'danger' | 'warning' | 'info';

export interface NewWorksConfirmOptions {
  title: string;
  message: string;
  confirmText: string;
  cancelText: string;
  type: ConfirmType;
  isHtml?: boolean;
}

export interface NewWorksBatchOpenResult {
  works: NewWorkRecord[];
  total: number;
  hasMore?: boolean;
}

export type NewWorksBatchOpenConfirmResult = boolean | { confirmed: boolean; continuous?: boolean };

export interface UnreadBatchOpenWorkflowDeps {
  getCooldownRemaining(): number;
  getCooldownSeconds(): number;
  updateButton(options?: { loading?: boolean }): void;
  getNewWorks(query: NewWorksQueryFilters): Promise<NewWorksBatchOpenResult>;
  confirm(options: NewWorksConfirmOptions): Promise<NewWorksBatchOpenConfirmResult>;
  openWorkUrl(link: StoredSiteLink): Promise<void>;
  /** 勾了「持续模式」且调用方接管（后台续批）时调用；不传则忽略勾选、照常分批发完 */
  startContinuous?(): Promise<void> | void;
  /** 批次之间的等待（默认由调用方注入 setTimeout 包装，测试可替换） */
  wait?(ms: number): Promise<void>;
  startCooldown(): void;
  render(): Promise<void>;
  showMessage(message: string, type: MessageType): void;
  logWarn(message: string, error: unknown): void;
  logError(message: string, error: unknown): void;
}

export interface RunUnreadBatchOpenWorkflowInput {
  filters: NewWorksQueryFilters;
  page: number;
  pageSize: number;
  deps: UnreadBatchOpenWorkflowDeps;
}

export async function runUnreadBatchOpenWorkflow(input: RunUnreadBatchOpenWorkflowInput): Promise<void> {
  const { deps } = input;

  if (deps.getCooldownRemaining() > 0) {
    deps.showMessage(`批量打开冷却中，请在 ${deps.getCooldownSeconds()} 秒后重试`, 'info');
    deps.updateButton();
    return;
  }

  try {
    deps.updateButton({ loading: true });
    const result = await deps.getNewWorks({
      ...input.filters,
      page: input.page,
      pageSize: input.pageSize,
    });

    const targets = pickUnreadBatchOpenTargets(result.works);
    if (targets.length === 0) {
      deps.showMessage('当前页没有未读作品', 'info');
      return;
    }

    const batchCount = Math.ceil(targets.length / UNREAD_BATCH_OPEN_SIZE);
    const confirmResult = await deps.confirm({
      title: '批量打开未读',
      message: targets.length > UNREAD_BATCH_OPEN_SIZE
        ? buildBatchOpenConfirmMessage(
            `当前页共有 ${targets.length} 个未读作品，将分 ${batchCount} 批在新标签页打开（每批 ${UNREAD_BATCH_OPEN_SIZE} 个，批次间隔 ${UNREAD_BATCH_OPEN_INTERVAL_SECONDS} 秒），继续吗？`,
          )
        : buildBatchOpenConfirmMessage(`将打开 ${targets.length} 个未读作品的新标签页，继续吗？`),
      confirmText: '继续',
      cancelText: '取消',
      type: 'warning',
      isHtml: true,
    });
    const confirmed = typeof confirmResult === 'boolean' ? confirmResult : confirmResult.confirmed;
    const continuous = typeof confirmResult === 'object' && confirmResult !== null && confirmResult.continuous === true;
    if (!confirmed) return;
    if (continuous && deps.startContinuous) {
      // 持续模式：按全部未读取队列、后台开标签、盯存活标签数续批，由调用方接管（弹窗保持打开）
      await deps.startContinuous();
      return;
    }

    const wait = deps.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    for (let start = 0; start < targets.length; start += UNREAD_BATCH_OPEN_SIZE) {
      const batch = targets.slice(start, start + UNREAD_BATCH_OPEN_SIZE);
      for (const work of batch) {
        try {
          await deps.openWorkUrl({ url: work.javdbUrl, siteId: work.siteId, sitePath: work.sitePath });
        } catch (error) {
          deps.logWarn('打开标签页失败:', error);
        }
      }

      if (start + UNREAD_BATCH_OPEN_SIZE < targets.length) {
        await wait(UNREAD_BATCH_OPEN_INTERVAL_MS);
      }
    }

    deps.startCooldown();
    await deps.render();
    // 打开不等于看过：作品页是否进入番号库由页面自己的「访问录入番号库」决定，
    // 已读状态由新作品列表和番号库对比后更新，这里不替用户标已读。
    deps.showMessage(`已打开 ${targets.length} 个未读作品`, 'success');
  } catch (error) {
    deps.logError('批量打开未读失败:', error);
    deps.showMessage('批量打开失败，请重试', 'error');
  } finally {
    deps.updateButton();
  }
}

function buildBatchOpenConfirmMessage(summary: string): string {
  return `<p>${summary}</p><p style="margin: 12px 0 0; padding: 10px 12px; border-left: 3px solid var(--warning, #d97706); background: color-mix(in srgb, var(--warning, #d97706) 12%, transparent); color: var(--warning, #d97706); line-height: 1.55;"><strong>性能提示：</strong>${NEW_WORKS_BATCH_OPEN_PERFORMANCE_NOTICE}</p>`;
}
