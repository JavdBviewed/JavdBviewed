/**
 * @file dbLogMessageHandlers.ts
 * @description 日志数据的消息处理器 —— 响应 DB:LOGS_* 系列消息
 * @module apps/background
 */
import { redactCodeTokens } from '../../platform/logging/codeRedaction';
import { runLogsHistoryRedaction, summarizeLogsHistoryRedaction } from '../../platform/logging/logsHistoryRedaction';
import { setLogSink, type LogSink } from '../../platform/logging/persistentLogQueue';
import {
  logsAdd as defaultLogsAdd,
  logsBulkAdd as defaultLogsBulkAdd,
  logsClear as defaultLogsClear,
  logsExportJSON as defaultLogsExportJSON,
  logsQuery as defaultLogsQuery,
} from '../../platform/storage/indexedDb';

type SendResponse = (response: any) => void;  // chrome.runtime 消息回调类型

export interface LogMessageDependencies {
  add?: typeof defaultLogsAdd;           // 添加日志
  bulkAdd?: typeof defaultLogsBulkAdd;   // 批量添加日志
  query?: typeof defaultLogsQuery;       // 查询日志
  clear?: typeof defaultLogsClear;       // 清理日志
  exportJSON?: typeof defaultLogsExportJSON;  // 导出日志JSON
  redactHistory?: typeof runLogsHistoryRedaction;  // 历史行番号脱敏回填（只改不删）
  redactStatus?: typeof summarizeLogsHistoryRedaction;  // 回填进度（只读，不改库）
}

/**
 * 处理 DB:LOGS_* 消息 —— 日志的增/查/清/导出操作
 * @returns 返回 true 表示保持异步响应通道
 */

/**
 * 落库前把番号形片段换成「番号」。日志中心长期保留且可一键导出（用户会把它贴给别人排障），
 * 不该退化成浏览记录。守在所有写入口的公共边界，因此任何上下文写进来都覆盖到；
 * 只改 message 不动 data（实测历史 data 里没有番号形），也不影响控制台原文。
 */
function redactLogEntry<T>(entry: T): T {
  if (!entry || typeof entry !== 'object') return entry;
  const record = entry as { message?: unknown };
  if (typeof record.message !== 'string' || !record.message) return entry;
  const masked = redactCodeTokens(record.message);
  if (masked === record.message) return entry;
  return { ...(entry as object), message: masked } as T;
}

/**
 * 落库前转换的单一口径：raw（消息 payload.entries 或 SW sink 的 PersistentLogEntry[]）
 * → redactLogEntry 掩码数组。原 DB:LOGS_BULK 分支的内联转换提取于此，语义逐字不变：
 * `|| []` 兜底 + 逐条掩码；timestamp ISO→数值与 level/source/category 缺省仍由
 * logsBulkAdd 内部 normalizeLog 处理，这里不重复造尺子。
 */
export function toLogEntries(raw: unknown): any[] {
  const entries: any = raw || [];
  return entries.map(redactLogEntry);
}

export function handleLogMessage(
  message: any,
  sendResponse: SendResponse,
  deps: LogMessageDependencies = {},
): boolean {
  const add = deps.add ?? defaultLogsAdd;
  const bulkAdd = deps.bulkAdd ?? defaultLogsBulkAdd;
  const query = deps.query ?? defaultLogsQuery;
  const clear = deps.clear ?? defaultLogsClear;
  const exportJSON = deps.exportJSON ?? defaultLogsExportJSON;
  const redactHistory = deps.redactHistory ?? runLogsHistoryRedaction;
  const redactStatus = deps.redactStatus ?? summarizeLogsHistoryRedaction;

  if (message.type === 'DB:LOGS_ADD') {
    const entry = redactLogEntry(message?.payload?.entry);
    add(entry).then((id) => sendResponse({ success: true, id }))
      .catch((e) => sendResponse({ success: false, error: e?.message || 'logs add failed' }));
    return true;
  }

  if (message.type === 'DB:LOGS_BULK') {
    const entries = toLogEntries(message?.payload?.entries);
    bulkAdd(entries).then(() => sendResponse({ success: true }))
      .catch((e) => sendResponse({ success: false, error: e?.message || 'logs bulk failed' }));
    return true;
  }

  if (message.type === 'DB:LOGS_QUERY') {
    const payload = message?.payload || {};
    try { console.info('[Background] logs QUERY', { offset: payload?.offset, limit: payload?.limit, level: payload?.level, minLevel: payload?.minLevel, hasDataOnly: payload?.hasDataOnly, source: payload?.source, hasQuery: !!payload?.query }); } catch {}
    query(payload).then((data) => {
      try { console.info('[Background] logs QUERY:RESULT', { items: Array.isArray(data?.items) ? data.items.length : -1, total: (data as any)?.total }); } catch {}
      sendResponse({ success: true, ...data });
    })
      .catch((e) => sendResponse({ success: false, error: e?.message || 'logs query failed' }));
    return true;
  }

  if (message.type === 'DB:LOGS_CLEAR') {
    const beforeMs = message?.payload?.beforeMs;
    clear(beforeMs).then(() => sendResponse({ success: true }))
      .catch((e) => sendResponse({ success: false, error: e?.message || 'logs clear failed' }));
    return true;
  }

  // 历史行番号脱敏回填：只改不删、幂等、可续跑。**不挂任何闹钟**——清理历史日志是隐私决策，
  // 只有调用方显式发这条消息才动库（见 platform/logging/logsHistoryRedaction.ts 头注释）。
  if (message.type === 'DB:LOGS_REDACT_HISTORY') {
    redactHistory().then((result) => sendResponse({ success: true, ...result }))
      .catch((e) => sendResponse({ success: false, error: e?.message || 'logs history redact failed' }));
    return true;
  }

  // 只读进度：断点与累计计数。不改库，界面可随意轮询。
  if (message.type === 'DB:LOGS_REDACT_STATUS') {
    redactStatus().then((state) => sendResponse({ success: true, state }))
      .catch((e) => sendResponse({ success: false, error: e?.message || 'logs history status failed' }));
    return true;
  }

  if (message.type === 'DB:LOGS_EXPORT') {
    exportJSON().then((json) => sendResponse({ success: true, json }))
      .catch((e) => sendResponse({ success: false, error: e?.message || 'logs export failed' }));
    return true;
  }

  return false;
}

/**
 * SW 直写 sink：SW 自身的 console 输出与 enqueuePersistentLog 条目到不了日志中心——
 * SW 里 chrome.runtime.sendMessage 不会投递回自己（发送方被排除，实测 build48 坐实为静默丢失），
 * 因此 SW 启动路径注册此 sink 直接走 logsBulkAdd，与 DB:LOGS_BULK 消息路径共用 toLogEntries 口径。
 * bulkAdd 可注入，供测试与消息路径对表。
 */
export function createDbLogSink(bulkAdd: typeof defaultLogsBulkAdd = defaultLogsBulkAdd): LogSink {
  return async (entries) => {
    await bulkAdd(toLogEntries(entries));
  };
}

export function registerDbLogSink(): void {
  setLogSink(createDbLogSink());
}
