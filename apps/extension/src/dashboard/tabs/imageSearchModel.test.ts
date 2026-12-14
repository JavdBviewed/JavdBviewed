import { describe, expect, it } from 'vitest';
import {
  IMAGE_SEARCH_MAX_RECORDS,
  extractCodes,
  filterRecords,
  isImageUrl,
  paginate,
  pushRecord,
  type ImageSearchRecord,
} from './imageSearchModel';

function rec(partial: Partial<ImageSearchRecord> = {}): ImageSearchRecord {
  return {
    id: partial.id ?? 'r',
    at: partial.at ?? 0,
    source: partial.source ?? 'local',
    status: partial.status ?? 'success',
    imageName: partial.imageName ?? 'a.png',
    matches: partial.matches ?? [],
    note: partial.note,
    thumb: partial.thumb,
  };
}

describe('extractCodes', () => {
  it('识别常见番号形态并统一大写', () => {
    expect(extractCodes('SSIS-001 4K.png')).toEqual(['SSIS-001']);
    expect(extractCodes('xvsr219.mp4')).toEqual(['XVSR-219']);
    expect(extractCodes('Screenshot_abc_123.png')).toEqual(['ABC-123']);
  });

  it('没有番号时返回空数组', () => {
    expect(extractCodes('clipboard.png')).toEqual([]);
    expect(extractCodes('')).toEqual([]);
  });

  it('多个番号去重保序', () => {
    expect(extractCodes('SSIS-001_SSIS-001_MIDE-012')).toEqual(['SSIS-001', 'MIDE-012']);
  });
});

describe('pushRecord', () => {
  it('新记录置顶', () => {
    const list = [rec({ id: 'old' })];
    expect(pushRecord(list, rec({ id: 'new' })).map(r => r.id)).toEqual(['new', 'old']);
  });

  it('超过上限丢最旧', () => {
    const list = Array.from({ length: IMAGE_SEARCH_MAX_RECORDS }, (_, i) => rec({ id: `r${i}` }));
    const next = pushRecord(list, rec({ id: 'latest' }));
    expect(next).toHaveLength(IMAGE_SEARCH_MAX_RECORDS);
    expect(next[0].id).toBe('latest');
    expect(next.some(r => r.id === `r${IMAGE_SEARCH_MAX_RECORDS - 1}`)).toBe(false);
  });
});

describe('filterRecords / paginate', () => {
  const list = [rec({ id: '1', status: 'success' }), rec({ id: '2', status: 'empty' }), rec({ id: '3', status: 'success' })];

  it('all 返回全部，其余按状态过滤', () => {
    expect(filterRecords(list, 'all')).toHaveLength(3);
    expect(filterRecords(list, 'success').map(r => r.id)).toEqual(['1', '3']);
    expect(filterRecords(list, 'failed')).toHaveLength(0);
  });

  it('分页夹取页码并给出总页数', () => {
    const page1 = paginate(Array.from({ length: 13 }, (_, i) => i), 1, 6);
    expect(page1).toMatchObject({ page: 1, pages: 3 });
    expect(page1.rows).toHaveLength(6);

    const page3 = paginate(Array.from({ length: 13 }, (_, i) => i), 3, 6);
    expect(page3.rows).toHaveLength(1);

    const clamped = paginate(Array.from({ length: 13 }, (_, i) => i), 99, 6);
    expect(clamped.page).toBe(3);
  });

  it('空列表也有 1 页', () => {
    expect(paginate([], 1)).toMatchObject({ page: 1, pages: 1, rows: [] });
  });
});

describe('isImageUrl', () => {
  it('只认 http/https 且带域名的地址', () => {
    expect(isImageUrl('https://i.imgur.com/abc.jpg')).toBe(true);
    expect(isImageUrl('http://example.com/a.png')).toBe(true);
  });

  it('缺协议、缺域名、带空格都判不合法', () => {
    expect(isImageUrl('i.imgur.com/abc.jpg')).toBe(false);
    expect(isImageUrl('ftp://example.com/a.png')).toBe(false);
    expect(isImageUrl('https://localhost/a.png')).toBe(false);
    expect(isImageUrl('https://example.com/a b.png')).toBe(false);
    expect(isImageUrl('')).toBe(false);
  });
});
