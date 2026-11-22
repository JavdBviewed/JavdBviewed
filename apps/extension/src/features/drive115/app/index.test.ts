/**
 * @file index.test.ts
 * @description 115 应用层离线链接校验单测（磁力 + ed2k）
 * @module features/drive115
 */
import { describe, expect, it, vi } from 'vitest';

// 仅测纯校验函数，屏蔽 v2/服务依赖链
vi.mock('../v2', () => ({ getDrive115V2Service: vi.fn() }));
vi.mock('../v2/search', () => ({ searchFilesV2: vi.fn() }));
vi.mock('./logger', () => ({ getDrive115AppLogger: vi.fn() }));
vi.mock('./adapters', () => ({ mapV2SearchItem: vi.fn() }));
vi.mock('./runtime', () => ({
  getDrive115RuntimeState: vi.fn(),
  isDrive115EnabledState: vi.fn(),
}));

import { isSupportedOfflineUrl } from './index';

const HASH32 = '0123456789abcdef0123456789ABCDEF';

describe('isSupportedOfflineUrl', () => {
  it('accepts magnet links', () => {
    expect(isSupportedOfflineUrl('magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567')).toBe(true);
    expect(isSupportedOfflineUrl('  MAGNET:?XT=URN:BTIH:abc&dn=x  ')).toBe(true);
  });

  it('accepts well-formed ed2k file links', () => {
    expect(isSupportedOfflineUrl(`ed2k://|file|ABC-123.mp4|2147483648|${HASH32}|/`)).toBe(true);
    expect(isSupportedOfflineUrl(`ed2k://|file|名称 带 空格.iso|10|${HASH32}|/|dc/640x480:25|/`)).toBe(true);
  });

  it('rejects malformed or unsupported links', () => {
    expect(isSupportedOfflineUrl('')).toBe(false);
    expect(isSupportedOfflineUrl('https://example.com/file.mp4')).toBe(false);
    expect(isSupportedOfflineUrl('magnet:?xt=sample')).toBe(false);
    // ed2k 缺段 / 非法大小 / 非法哈希
    expect(isSupportedOfflineUrl('ed2k://|file|onlyname|')).toBe(false);
    expect(isSupportedOfflineUrl(`ed2k://|file|a.mp4|abc|${HASH32}|/`)).toBe(false);
    expect(isSupportedOfflineUrl('ed2k://|file|a.mp4|10|zzzz|/')).toBe(false);
    expect(isSupportedOfflineUrl('ed2k://|server|host|1000|/')).toBe(false);
  });
});
