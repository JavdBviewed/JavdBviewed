/**
 * @file source.test.ts
 * @description BTSearch 适配器签名与 JSON 解析单测
 * @module features/magnets
 */
import { describe, expect, it } from 'vitest';
import {
  BTSEARCH_BASE_URL,
  buildBtsearchApiRequest,
  buildBtsearchSearchPageUrl,
  createBtsearchSearchParams,
  formatBtsearchSize,
  parseBtsearchResponse,
  signBtsearch,
} from './source';

const HASH_40 = 'abcdef0123456789'.repeat(2) + 'abcdef01'; // 40 位
const HASH_32 = '0123456789abcdef0123456789abcdef';

describe('btsearch adapter', () => {
  it('builds params and deterministic request URL/headers', () => {
    const params = createBtsearchSearchParams('SSIS-001');
    expect(params).toEqual({
      keyword: 'SSIS-001',
      limit: '10',
      offset: '0',
      mode: '',
      time: '',
      sort: 'size',
      sort_type: 'desc',
      size: '',
    });

    const request = buildBtsearchApiRequest('SSIS-001', 1_700_000_000_000, 'AbCd1234');
    expect(request.searchUrl).toBe('https://btsearch.love/search?keyword=SSIS-001');
    expect(request.url).toBe(
      `${BTSEARCH_BASE_URL}/api/search?keyword=SSIS-001&limit=10&offset=0&mode=&time=&sort=size&sort_type=desc&size=`,
    );
    expect(request.headers).toMatchObject({
      Accept: 'application/json, text/plain, */*',
      Referer: buildBtsearchSearchPageUrl('SSIS-001'),
      'x-timestamp': '1700000000',
      'x-nonce': 'AbCd1234',
      'x-sign': '69EBBC00AF8F89B6F7FBC2E4B9BEC7CA',
    });
    expect(signBtsearch(params, '1700000000', 'AbCd1234')).toBe('69EBBC00AF8F89B6F7FBC2E4B9BEC7CA');
  });

  it('formats byte sizes', () => {
    expect(formatBtsearchSize(1024 ** 3)).toBe('1.0 GB');
    expect(formatBtsearchSize(1024)).toBe('1.0 KB');
    expect(formatBtsearchSize(512)).toBe('512 B');
    expect(formatBtsearchSize(0)).toBe('');
    expect(formatBtsearchSize('bad')).toBe('');
  });

  it('parses flat and nested data lists with name/size/date mapping', () => {
    const payload = {
      data: [
        {
          hash: `magnet:?xt=urn:btih:${HASH_40}`,
          name: '<b>SSIS-001 1080p</b>  中字',
          size: 1073741824,
          created_at: '2026-12-21T12:34:56Z',
        },
        { hash: HASH_32, name: 'SSIS-001 short hash', size: 2048, created_time: '2026-12-20 01:02:03' },
        { hash: 'not-a-hash', name: 'bad' },
        { hash: HASH_40, name: 'duplicate' },
      ],
    };
    const results = parseBtsearchResponse(JSON.stringify(payload), 'SSIS-001');
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({
      name: 'SSIS-001 1080p 中字',
      magnet: `magnet:?xt=urn:btih:${HASH_40}`,
      size: '1.0 GB',
      sizeBytes: 1073741824,
      date: '2026-12-21 12:34',
      source: 'BTSearch',
      hasSubtitle: true,
      quality: '1080p',
    });
    expect(results[1]).toMatchObject({
      name: 'SSIS-001 short hash',
      magnet: `magnet:?xt=urn:btih:${HASH_32}`,
      size: '2.0 KB',
      date: '2026-12-20 01:02',
    });

    const nested = parseBtsearchResponse(JSON.stringify({ data: { data: payload.data } }));
    expect(nested).toHaveLength(2);
  });

  it('throws on non-JSON or missing result list responses', () => {
    expect(() => parseBtsearchResponse('<html>502 Bad Gateway</html>')).toThrow('BTSearch 响应不是有效 JSON');
    expect(() => parseBtsearchResponse(JSON.stringify({ data: null }))).toThrow('BTSearch 响应缺少结果列表');
    expect(() => parseBtsearchResponse(JSON.stringify({ code: 500 }))).toThrow('BTSearch 响应缺少结果列表');
  });
});
