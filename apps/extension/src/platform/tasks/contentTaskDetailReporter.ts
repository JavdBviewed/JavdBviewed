import { contentLog } from '../logging/verbosity';
import { getPageContext } from '../browser/pageContext';
import { resolveTaskBucket } from './taskPolicy';

export interface SubtaskDetailPayload {
  label: string;
  taskId?: string;
  parentTaskId?: string;
  rootTaskId?: string;
  correlationId?: string;
  phase: string;
  status: 'done' | 'error';
  durationMs: number;
  pageUrl?: string;
  timestamp?: number;
  error?: string;
  tabId?: number;
  mainId?: string;
  pageType?: string;
  pageInstanceId?: string;
  parentLabel?: string;
  subtaskLabel?: string;
  batchIndex?: number;
  itemCount?: number;
  detail?: string;
  registrationSource?: 'blueprint' | 'runtime';
  bucket?: string;
  registeredAt?: number;
  startedAt?: number;
  endedAt?: number;
  queueAgeMs?: number;
  waitReason?: string;
  visibilityPolicy?: string;
}

export interface ContentTaskDetailReporterOptions {
  log?: (...args: any[]) => void;
}

function defaultLog(...args: any[]): void {
  try {
    contentLog(...args);
  } catch {
    // 日志面不得影响业务
  }
}

export function saveSubtaskDetail(
  payload: SubtaskDetailPayload,
  options: ContentTaskDetailReporterOptions = {},
): Promise<boolean> {
  const log = options.log || defaultLog;

  return new Promise<boolean>((resolve) => {
    try {
      const pageContext = getPageContext(payload.pageUrl);
      const taskDetail = {
        ...payload,
        pageUrl: payload.pageUrl || pageContext.pageUrl,
        pageType: payload.pageType || pageContext.pageType,
        mainId: payload.mainId || pageContext.mainId,
        pageInstanceId: payload.pageInstanceId || pageContext.pageInstanceId,
        timestamp: payload.timestamp || Date.now(),
        bucket: payload.bucket || (payload.label ? resolveTaskBucket(payload.label) : undefined),
      };

      if (!(typeof chrome !== 'undefined' && chrome.runtime?.sendMessage)) {
        log('[TaskDetailReporter] runtime unavailable', {
          label: taskDetail.label,
          parentLabel: taskDetail.parentLabel,
          pageInstanceId: taskDetail.pageInstanceId,
        });
        resolve(false);
        return;
      }

      log('[TaskDetailReporter] sending', {
        label: taskDetail.label,
        parentLabel: taskDetail.parentLabel,
        pageInstanceId: taskDetail.pageInstanceId,
        mainId: taskDetail.mainId,
      });

      chrome.runtime.sendMessage({
        type: 'orchestrator:saveTaskDetail',
        taskDetail,
      });

      log('[TaskDetailReporter] send done', {
        label: taskDetail.label,
        parentLabel: taskDetail.parentLabel,
        pageInstanceId: taskDetail.pageInstanceId,
        success: true,
      });
      resolve(true);
    } catch (error: any) {
      log('[TaskDetailReporter] send exception', {
        label: payload?.label,
        parentLabel: payload?.parentLabel,
        error: error?.message || String(error),
      });
      resolve(false);
    }
  });
}
