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

/** 从文件名里提取番号（ABC-123 / abcd123 → ABC-123），去重保序 */
export function extractCodes(input: string): string[] {
  const text = String(input || '');
  const found = new Set<string>();
  const re = /([A-Za-z]{2,6})[-_\s]?(\d{2,5})/g;
  let m: RegExpExecArray | null = re.exec(text);
  while (m) {
    found.add(`${m[1].toUpperCase()}-${m[2]}`);
    m = re.exec(text);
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

/**
 * 图片地址直搜用的校验：只认 http/https 且看起来指向一个文件/图片。
 * 不做网络探测（不发请求），只挡明显不合法的输入。
 */
export function isImageUrl(value: string): boolean {
  const text = value.trim();
  if (!/^https?:\/\/[^\s]+$/i.test(text)) return false;
  try {
    const url = new URL(text);
    if (!url.hostname.includes('.')) return false;
    return true;
  } catch {
    return false;
  }
}
