import type { StoredSiteLink } from '../../features/routeManagement/siteLink';

export interface MarkWorksAsReadWorkflowDeps {
  markAsRead(workIds: string[]): Promise<void>;
  render(): Promise<void>;
  logError(message: string, error: unknown): void;
}

export interface RunMarkWorksAsReadWorkflowInput {
  workIds: string[];
  deps: MarkWorksAsReadWorkflowDeps;
}

export async function runMarkWorksAsReadWorkflow(input: RunMarkWorksAsReadWorkflowInput): Promise<void> {
  const { workIds, deps } = input;

  try {
    await deps.markAsRead(workIds);
    await deps.render();
  } catch (error) {
    deps.logError('标记已读失败:', error);
  }
}

export interface VisitWorkQueryResult {
  works: Array<{
    id: string;
    javdbUrl: string;
    siteId?: string;
    sitePath?: string;
  }>;
}

export interface VisitWorkWorkflowDeps {
  getNewWorks(query: { search: string }): Promise<VisitWorkQueryResult>;
  /** 打开作品页（传记录的原始链接字段，由打开出口决定最终地址）；返回 Promise 时等它走完再收尾 */
  openUrl(link: StoredSiteLink): Promise<void> | void;
  logError(message: string, error: unknown): void;
}

export interface RunVisitWorkWorkflowInput {
  workId: string;
  deps: VisitWorkWorkflowDeps;
}

export async function runVisitWorkWorkflow(input: RunVisitWorkWorkflowInput): Promise<void> {
  const { workId, deps } = input;

  try {
    const result = await deps.getNewWorks({ search: workId });
    const work = result.works.find(candidate => candidate.id === workId);
    if (!work) return;

    // 只负责打开，不在这里标已读：作品页打开后是否进番号库、是什么状态，
    // 由页面自己的「访问录入番号库」决定，新作品列表再和番号库对比后更新已读。
    await deps.openUrl({ url: work.javdbUrl, siteId: work.siteId, sitePath: work.sitePath });
  } catch (error) {
    deps.logError('访问作品失败:', error);
  }
}

export interface DeleteWorksWorkflowDeps {
  confirm(message: string): boolean;
  deleteWorks(workIds: string[]): Promise<void>;
  clearSelection(): void;
  render(): Promise<void>;
  logError(message: string, error: unknown): void;
}

export interface RunDeleteWorksWorkflowInput {
  workIds: string[];
  deps: DeleteWorksWorkflowDeps;
}

export async function runDeleteWorksWorkflow(input: RunDeleteWorksWorkflowInput): Promise<void> {
  const { workIds, deps } = input;

  if (!deps.confirm(`确定要删除 ${workIds.length} 个作品吗？`)) {
    return;
  }

  try {
    await deps.deleteWorks(workIds);
    deps.clearSelection();
    await deps.render();
  } catch (error) {
    deps.logError('删除作品失败:', error);
  }
}
