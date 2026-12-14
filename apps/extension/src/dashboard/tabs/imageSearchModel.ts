/**
 * @file imageSearchModel.ts
 * @description 识图页的纯函数：番号提取、历史入列上限、筛选与分页。无副作用，便于单测。
 * @module dashboard/tabs
 */

export type ImageSearchSource = 'lens' | 'yandex' | 'local';
export type ImageSearchStatus = 'success' | 'empty' | 'failed' | 'started';

export interface ImageSearchMatch {
  code: string;
  title?: string;
  actor?: string;
  /** 本地番号库里有没有这一条（站内识别用；外部源不填） */
  inLibrary?: boolean;
  /** 这一条在原站搜索页的地址 */
  siteSearchUrl?: string;
}

export interface ImageSearchRecord {
  id: string;
  at: number;
  source: ImageSearchSource;
  status: ImageSearchStatus;
  imageName: string;
  thumb?: string;
  matches: ImageSearchMatch[];
  note?: string;
}

/** 历史保留上限：超出丢最旧 */
export const IMAGE_SEARCH_MAX_RECORDS = 200;
/** 每页条数 */
export const IMAGE_SEARCH_PAGE_SIZE = 6;

/** 全角转半角 + 各种破折号统一成 ASCII 连字符（OCR 与文件名都会带这些） */
function normalizeCodeText(input: string): string {
  return String(input || '')
    // 全角 ASCII 段（！-～）整体减 0xFEE0 落到半角；全角空格单独处理
    .replace(/[\uFF01-\uFF5E]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/\u3000/g, ' ')
    .replace(/[\u2010-\u2015\u2212\uFE58\uFE63]/g, '-');
}

/**
 * 数字位上的形近字纠正（O→0、l/I→1、S→5、Z→2）。
 * 只对"2–6 个字母 + 可选分隔符 + 全是形近字符的尾巴"这种整段生效，
 * 目的是把 OCR 出来的 `SSIS-OOl` 认成 `SSIS-001`，而不是去改英文单词：
 * 没有分隔符时要求尾巴至少 3 位，否则 `hello` 会被切成 `hel10` 这种假番号。
 */
function repairDigitLookalikes(token: string): string {
  const m = /^([A-Za-z]{2,6})([-_ ]?)([0-9OoIlSZ]{2,5})$/.exec(token);
  if (!m) return token;
  if (!m[2] && m[3].length < 3) return token;
  const digits = m[3]
    .replace(/[Oo]/g, '0')
    .replace(/[Il]/g, '1')
    .replace(/S/g, '5')
    .replace(/Z/g, '2');
  return `${m[1]}${m[2]}${digits}`;
}

/**
 * 把 OCR 常见的"单字符散开"重新拼回一个词：`S S I S - 0 0 1` → `SSIS-001`。
 * 只拼接长度 ≤2 的短片段，长单词一律原样保留，避免把正常句子拼成一长串。
 */
function stitchShortTokens(text: string): string {
  const tokens = text.split(/\s+/).filter(Boolean);
  const merged: string[] = [];
  let buffer = '';
  const flush = (): void => {
    if (!buffer) return;
    merged.push(buffer);
    buffer = '';
  };
  for (const token of tokens) {
    const isShort = token.length <= 2 && /^[A-Za-z0-9-]+$/.test(token);
    if (isShort) {
      buffer += token;
      continue;
    }
    flush();
    merged.push(token);
  }
  flush();
  return merged.join(' ');
}

/**
 * 从文件名或 OCR 文本里提取番号（ABC-123 / abcd123 → ABC-123），去重保序。
 * 能容忍的噪声：全角字符、字母被空格拆开（`S S I S - 0 0 1`）、
 * 换行断开（`SSIS-\n001`）、无分隔符（`SSIS001`）、数字位形近字（`SSIS-OOl`）。
 */
export function extractCodes(input: string): string[] {
  const normalized = stitchShortTokens(normalizeCodeText(input))
    // OCR 常在连字符两侧各加空格（`SSIS - 001`），拼接完再把这种空隙收掉
    .replace(/\s*-\s*/g, '-');
  const stitched = normalized
    .split(/\s+/)
    .map(repairDigitLookalikes)
    .join(' ');
  const found = new Set<string>();
  // 前面不能紧贴字母/数字（避免从长单词中间截一段），后面不能还有数字（避免把 20240101 截成番号）
  const re = /(?<![A-Za-z0-9])([A-Za-z]{2,6})[-\s_]{0,2}(\d{2,5})(?!\d)/g;
  let m: RegExpExecArray | null = re.exec(stitched);
  while (m) {
    found.add(`${m[1].toUpperCase()}-${m[2]}`);
    m = re.exec(stitched);
  }
  return [...found];
}

/** 新记录置顶 + 超上限截断 */
export function pushRecord(list: ImageSearchRecord[], record: ImageSearchRecord): ImageSearchRecord[] {
  return [record, ...list].slice(0, IMAGE_SEARCH_MAX_RECORDS);
}

export function filterRecords(list: ImageSearchRecord[], filter: string): ImageSearchRecord[] {
  if (filter === 'all') return list;
  return list.filter(r => r.status === filter);
}

export function paginate<T>(
  list: T[],
  page: number,
  size = IMAGE_SEARCH_PAGE_SIZE,
): { rows: T[]; page: number; pages: number } {
  const pages = Math.max(1, Math.ceil(list.length / size));
  const safePage = Math.min(Math.max(1, page), pages);
  const start = (safePage - 1) * size;
  return { rows: list.slice(start, start + size), page: safePage, pages };
}
