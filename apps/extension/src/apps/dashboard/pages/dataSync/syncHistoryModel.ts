/**
 * @file syncHistoryModel.ts
 * @description 同步记录的显示口径：一条记录换一行字，纯函数，不碰存储也不碰 DOM
 * @module apps/dashboard/pages/dataSync
 *
 * 这一层只做翻译：什么时候 · 哪一项 · 什么状态 · 为什么 · 多少条 · 跑了多久。
 * 文案在这里定死，界面与用例读同一份，免得"页面上一句、测试里另一句"。
 * 没跑成的那条为什么只在浮动提示里闪过几秒，事后回看就没了；这里把它端进记录行。
 */
import type { SyncRunRecord } from '../../../../platform/storage/syncHistory';
import { formatClockTime } from './siteSyncModel';

/** 一行同步记录那一格的话：显示用的，加悬浮里补全的。 */
export interface SyncHistoryDetailModel {
  /** 格子里显示的话 */
  text: string;
  /** 格子装不下 / 不适合直接显示的那句完整话；空字符串就别说悬浮说明 */
  tip: string;
}

/** 一行同步记录。 */
export interface SyncHistoryRowModel {
  id: string;
  /** 时刻文案：今天 22:31 / 昨天 22:31 / 12-01 22:31 */
  timeText: string;
  /** 哪一项：JavDB · 已观看+想看 / StripChat / 云端同步 */
  label: string;
  /** 状态：跑完了 / 没跑成 / 中途取消 */
  outcomeText: string;
  /** 条数或断点：新增 12 · 更新 3；没跑成时先说为什么，再补"停在第 7 页" */
  detailText: string;
  /** 那一格说不完的话（被裁短的原因、或翻成人话的那句原话）；没有就别加悬浮说明 */
  detailTip: string;
  /** 耗时：1 分 20 秒 */
  durationText: string;
  /** 语义色：成功、失败、取消、页面关闭等中断 */
  tone: 'ok' | 'failed' | 'cancelled' | 'interrupted';
}

const OUTCOME_TEXT: Readonly<Record<SyncRunRecord['outcome'], string>> = {
  ok: '跑完了',
  failed: '没跑成',
  cancelled: '中途取消',
  interrupted: '中途中断',
};

/** 断点所在阶段与页码：有总页数时说「第 4/67 页」，拿不到总页数时保持旧说法「停在第 4 页」 */
function pushBreakpoint(parts: string[], record: SyncRunRecord): void {
  if (record.stageName) parts.push(record.stageName);
  if (record.lastPage != null) {
    parts.push(record.totalPages != null && record.totalPages > 0
      ? `第 ${record.lastPage}/${record.totalPages} 页`
      : `停在第 ${record.lastPage} 页`);
  }
}

/** 那一格只能塞一句短话：原因最多说这么多字，说不完的进悬浮说明。 */
const REASON_LIMIT = 40;
/** 整理之后仍然这么长的，就当它不是一句给人读的话，悬浮说明里也裁到这一截。 */
const REASON_FULL_LIMIT = 200;

/** 有中文就说明这句话本来就是写给用户看的，原样端出去。 */
const HAS_CHINESE = /[\u4e00-\u9fff]/;
/** 堆栈里的栈帧行：`at runSync (...)`，以及 `sync.ts:88:9` 这种文件位置。 */
const STACK_LINE = /^(?:at\s+\S|\S*\.(?:tsx?|jsx?|mjs|cjs|json)(?::\d+){1,2}$)/;
/** 行内粘着的栈帧：`... at Object.<anonymous> (chrome-extension://...)` */
const INLINE_STACK = /\s+at\s+[A-Za-z_$][\w$]*(?:\.[A-Za-z_$<>[\]]+)+\s*\(/;
/** 错误类名前缀：`TypeError: `、`DOMException: ` */
const ERROR_PREFIX = /^(?:[A-Za-z0-9_$]*(?:Error|Exception|Fault))?\s*[:：]\s*/i;
/** 网址、本机路径、令牌——这些不该出现在同步记录那一格里。 */
const NOISE_URL = /\b(?:https?|ftp|ws|wss|chrome-extension|moz-extension|file):\/\/[^\s，。；;、)）]+/gi;
const NOISE_PATH = /(?:[A-Za-z]:\\|\/(?:home|root|Users|var|usr|opt|srv|tmp|app|workspace)\b)[^\s，。；;、]*/g;
const NOISE_SECRET = /\b(?:access[_-]?token|refresh[_-]?token|token|api[_-]?key|apikey|authorization|cookie|secret|password|passwd)\s*[:=]\s*[^\s，。；;、]+/gi;
const NOISE_BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const NOISE_BLOB = /\b[0-9a-f]{12,}\b|\b[A-Za-z0-9+/]{24,}={0,2}\b|\b[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{6,}\b/gi;
const NOISE_TAG = /<[^>]*>/g;
/** 整句就是这些占位值时，等于没给原因。 */
const EMPTY_PLACEHOLDER = /^(?:undefined|null|NaN|\[object Object\]|\{\}|\[\]|[-—]+)$/i;

/** 不像人话的那句原话，对着常见形状换一句用户看得懂的话；原话留在悬浮说明里。 */
const RAW_REASON_SHAPES: readonly { test: RegExp; text: string }[] = [
  {
    test: /(unauthoriz|forbidden|not\s+logged\s*in|login\s+(?:required|first)|please\s+(?:log\s*in|sign\s*in)|session\s+(?:expired|invalid)|token\s+expired|\b401\b|\b403\b)/i,
    text: '账号在这一站的登录已经失效，重新登录一次再试',
  },
  {
    test: /(failed to fetch|fetch failed|networkerror|net::|err_[a-z_]+|econn|ehostunreach|enetunreach|enotfound|eai_again|socket hang|timed?\s*out|timeout|network)/i,
    text: '站点没连上，可能是网络不稳，也可能站点一时打不开',
  },
  {
    test: /(internal server error|bad gateway|service unavailable|gateway time|\b5\d\d\b)/i,
    text: '站点一时没有回应，过一会儿再试一次',
  },
  {
    test: /(aborted?|cancelled|canceled|interrupted)/i,
    text: '这一趟跑到一半被停下了',
  },
];
/** 形状都对不上时的那句稳妥话——不把后端原样甩给用户。 */
const RAW_REASON_FALLBACK = '同步请求没有成功，可以再试一次';

/** 按字数裁短，裁掉的用省略号表示；按字符裁，汉字和字母算一样长。 */
function clipText(value: string, limit: number): string {
  const chars = Array.from(value);
  if (chars.length <= limit) return value;
  return `${chars.slice(0, Math.max(1, limit - 1)).join('').replace(/\s+$/, '')}…`;
}

/**
 * 把流程留下的那句话整理成能给用户看的一句短话。
 *
 * 只整理不编造：去掉栈帧、网址、本机路径、令牌之后什么都不剩的，就当作没给原因，
 * 宁可少说一句，也不把一坨技术字符串端进界面。
 */
function tidyFailureReason(value: unknown): string {
  if (typeof value !== 'string') return '';
  const firstLine = value
    .split(/\r?\n/)
    .map(line => line.trim())
    .find(line => line.length > 0 && !STACK_LINE.test(line));
  if (!firstLine) return '';
  const cleaned = (INLINE_STACK.exec(firstLine)
    ? firstLine.slice(0, (firstLine.match(INLINE_STACK)?.index ?? firstLine.length))
    : firstLine
  )
    .replace(NOISE_TAG, ' ')
    .replace(ERROR_PREFIX, '')
    .replace(NOISE_URL, ' ')
    .replace(NOISE_SECRET, ' ')
    .replace(NOISE_BEARER, ' ')
    .replace(NOISE_PATH, ' ')
    .replace(NOISE_BLOB, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^(?:[\s,，。.;；:：\-—|·、~`"'`]+)+/, '')
    .replace(/(?:[\s,，;；:：\/\\|]{2,})+/g, ' ')
    .trim();
  if (!cleaned) return '';
  if (EMPTY_PLACEHOLDER.test(cleaned)) return '';
  if (!/[A-Za-z\u4e00-\u9fff0-9]/.test(cleaned)) return '';
  return clipText(cleaned, REASON_FULL_LIMIT);
}

/** 没跑成时那一格要说的那句原因，以及悬浮里补的完整说法。 */
function shapeFailureReason(value: unknown): { shown: string; full: string } {
  const full = tidyFailureReason(value);
  if (!full) return { shown: '', full: '' };
  if (HAS_CHINESE.test(full)) return { shown: clipText(full, REASON_LIMIT), full };
  const shape = RAW_REASON_SHAPES.find(item => item.test.test(full));
  return { shown: shape ? shape.text : RAW_REASON_FALLBACK, full };
}

/** 耗时按人读得懂的粒度说：不足一秒就说不足一秒，不写 0.3 秒。 */
export function formatDurationText(startedAt: number, finishedAt: number): string {
  const ms = Math.max(0, finishedAt - startedAt);
  if (ms < 1000) return '不到 1 秒';
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (minutes < 60) return rest > 0 ? `${minutes} 分 ${rest} 秒` : `${minutes} 分`;
  const hours = Math.floor(minutes / 60);
  return `${hours} 小时 ${minutes % 60} 分`;
}

/** 时刻：今天/昨天用相对日，其余按日期；不显示秒。 */
export function formatHistoryTime(stamp: number, now: number): string {
  const clock = formatClockTime(stamp, now) || '';
  const hhmm = clock.slice(-5);
  const dayStart = (value: number): number => {
    const d = new Date(value);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  };
  const today = dayStart(now);
  const target = dayStart(stamp);
  if (target === today) return `今天 ${hhmm}`;
  if (target === today - 24 * 60 * 60 * 1000) return `昨天 ${hhmm}`;
  return clock;
}

/**
 * 条数那一栏：跑成的说新增/更新，没跑成的先说为什么、再说断在哪。
 *
 * 只说记录里真有的数：拿不到就不提，不拿 0 顶替（0 是"确实没有"，两者不是一件事）。
 * 没跑成时流程早就把原因写进 message 了，这里只负责把它说成人话；
 * 没有原因就跟以前一样只报断点，不编一句出来。
 */
export function buildHistoryDetail(record: SyncRunRecord): SyncHistoryDetailModel {
  const parts: string[] = [];
  const fullParts: string[] = [];
  if (record.outcome === 'ok') {
    if (record.syncedCount > 0) parts.push(`同步 ${record.syncedCount} 条`);
    if (record.skippedCount > 0) parts.push(`跳过 ${record.skippedCount} 条`);
    if (record.errorCount > 0) parts.push(`出错 ${record.errorCount} 条`);
    if (parts.length === 0) parts.push('没有要写入的内容');
    return { text: parts.join(' · '), tip: '' };
  }
  if (record.outcome === 'cancelled') {
    pushBreakpoint(parts, record);
    if (record.syncedCount > 0) parts.push(`已同步 ${record.syncedCount} 条`);
    return { text: parts.length > 0 ? parts.join(' · ') : '已停止', tip: '' };
  }
  // 没跑成 / 中途中断：原因说在前头，阶段、断点跟在后面
  const reason = shapeFailureReason(record.message);
  if (reason.full) {
    parts.push(reason.shown);
    fullParts.push(reason.full);
  }
  const breakpoints: string[] = [];
  if (record.stageName) breakpoints.push(record.stageName);
  if (record.lastPage != null) {
    breakpoints.push(record.totalPages != null && record.totalPages > 0
      ? `第 ${record.lastPage}/${record.totalPages} 页`
      : `停在第 ${record.lastPage} 页`);
  }
  if (record.errorCount > 0) breakpoints.push(`出错 ${record.errorCount} 条`);
  parts.push(...breakpoints);
  fullParts.push(...breakpoints);
  const text = parts.join(' · ');
  const fullText = fullParts.join(' · ');
  return { text, tip: fullText === text ? '' : fullText };
}

/** 只要那一格显示的那句话。 */
export function buildHistoryDetailText(record: SyncRunRecord): string {
  return buildHistoryDetail(record).text;
}

/** 一条记录 → 一行字。 */
export function buildSyncHistoryRow(record: SyncRunRecord, now: number): SyncHistoryRowModel {
  const detail = buildHistoryDetail(record);
  return {
    id: record.id,
    timeText: formatHistoryTime(record.startedAt, now),
    label: record.label,
    outcomeText: OUTCOME_TEXT[record.outcome],
    detailText: detail.text,
    detailTip: detail.tip,
    durationText: formatDurationText(record.startedAt, record.finishedAt),
    tone: record.outcome,
  };
}

/** 一张表的显示模型：新的在上，最多显示多少条由存储那头定，这里不再裁。 */
export function buildSyncHistoryRows(records: readonly SyncRunRecord[], now: number): SyncHistoryRowModel[] {
  return [...records]
    .sort((a, b) => b.startedAt - a.startedAt)
    .map(record => buildSyncHistoryRow(record, now));
}
