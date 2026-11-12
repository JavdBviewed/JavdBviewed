/**
 * @file siteMovieNativeProtocol.test.ts
 * @description 原站写消息与日志条目的严格校验：只收本片字段，拒绝多余键与不一致目标
 * @module tests/extension
 */
import { describe, expect, it } from 'vitest';
import { parseNativeWriteJournalEntry, parseSiteMovieRequest } from '../../apps/extension/src/shared/protocols/siteMovie';
import type { NativeWriteJournalEntry, SiteMovieRef } from '../../apps/extension/src/shared/protocols/siteMovie';
const ref: SiteMovieRef = { siteId: 'javbus', kind: 'movie', externalId: 'ABC-001' };
const capability = { siteId: 'javbus', origin: 'https://www.javbus.com', ready: true, probedAt: 1 };
function journal(overrides: Partial<NativeWriteJournalEntry> = {}): NativeWriteJournalEntry {
  return { id: 'ab-12-34567890', siteId: 'javbus', origin: 'https://www.javbus.com', ref, target: 'ABC-001', intent: 'favorite', at: 100, result: 'known-success', ...overrides };
}
describe('parseNativeWriteJournalEntry', () => {
  it('accepts a well-formed entry and preserves the optional reason', () => {
    expect(parseNativeWriteJournalEntry(journal())).toEqual(journal());
    expect(parseNativeWriteJournalEntry(journal({ result: 'unknown', reason: '请求未确认' }))).toMatchObject({ result: 'unknown', reason: '请求未确认' });
  });
  it.each([
    ['unknown key', { ...journal(), token: 'x' }],
    ['short id', journal({ id: 'abc' })],
    ['bad siteId case', journal({ siteId: 'JavBus' })],
    ['non-http origin', journal({ origin: 'ftp://www.javbus.com' })],
    ['origin with userinfo', journal({ origin: 'https://user:pass@www.javbus.com' })],
    ['wrong intent', journal({ intent: 'unfavorite' })],
    ['bad result', journal({ result: 'maybe' })],
    ['negative at', journal({ at: -1 })],
    ['long reason', journal({ reason: 'x'.repeat(129) })],
    ['empty reason', journal({ reason: '' })],
  ])('rejects %s', (_label, bad) => {
    expect(() => parseNativeWriteJournalEntry(bad)).toThrow('原站写记录无效');
  });
});
describe('parseSiteMovieRequest WRITE_NATIVE_FAVORITE', () => {
  it('accepts a consistent capability and journal', () => {
    const request = parseSiteMovieRequest({ type: 'SITE_MOVIE:WRITE_NATIVE_FAVORITE', ref, capability, journal: journal() });
    expect(request).toMatchObject({ type: 'SITE_MOVIE:WRITE_NATIVE_FAVORITE', ref, capability, journal: journal() });
  });
  it.each([
    ['capability from another site', () => ({ type: 'SITE_MOVIE:WRITE_NATIVE_FAVORITE', ref, capability: { ...capability, siteId: 'missav' }, journal: journal() })],
    ['capability not ready as non-bool', () => ({ type: 'SITE_MOVIE:WRITE_NATIVE_FAVORITE', ref, capability: { ...capability, ready: 'yes' }, journal: journal() })],
    ['capability origin mismatch with journal', () => ({ type: 'SITE_MOVIE:WRITE_NATIVE_FAVORITE', ref, capability, journal: journal({ origin: 'https://other.example' }) })],
    ['journal for another movie', () => ({ type: 'SITE_MOVIE:WRITE_NATIVE_FAVORITE', ref, capability, journal: journal({ target: 'XYZ-002', ref: { ...ref, externalId: 'XYZ-002' } }) })],
    ['journal target differs from the claimed movie', () => ({ type: 'SITE_MOVIE:WRITE_NATIVE_FAVORITE', ref, capability, journal: journal({ target: 'XYZ-002' }) })],
    ['journal site mismatch', () => ({ type: 'SITE_MOVIE:WRITE_NATIVE_FAVORITE', ref, capability, journal: journal({ siteId: 'missav' }) })],
  ])('rejects %s', (_label, build) => {
    expect(() => parseSiteMovieRequest(build())).toThrow();
  });
});
describe('parseSiteMovieRequest READ_NATIVE_JOURNAL', () => {
  it('accepts a bare read and rejects extra fields', () => {
    expect(parseSiteMovieRequest({ type: 'SITE_MOVIE:READ_NATIVE_JOURNAL', ref })).toMatchObject({ type: 'SITE_MOVIE:READ_NATIVE_JOURNAL', ref });
    expect(() => parseSiteMovieRequest({ type: 'SITE_MOVIE:READ_NATIVE_JOURNAL', ref, unexpected: 1 })).toThrow('影片参数无效');
  });
});
