/**
 * @file nativeFavoriteWrite.test.ts
 * @description 原站收藏写的执行边界：目标/令牌守卫、结果三态分类、不自动重试
 * @module tests/extension
 */
import { describe, expect, it, vi } from 'vitest';
import { buildNativeFavoriteWriteUrl, readNativeFavoriteTarget, readNativeFavoriteToken, writeNativeFavorite } from '../../apps/extension/src/features/workMetadata/nativeFavoriteWrite';
import type { SiteMovieRef } from '../../apps/extension/src/shared/protocols/siteMovie';
const ref: SiteMovieRef = { siteId: 'javbus', kind: 'movie', externalId: 'ABC-001' };
const ORIGIN = 'https://www.javbus.com';
const TOKEN = 'synthetic-token-1';
function page(code = 'ABC-001', token = TOKEN, withAnchor = true): Document {
  const doc = document.implementation.createHTMLDocument('native-write');
  const info = doc.createElement('div'); info.className = 'info';
  if (withAnchor) { const anchor = doc.createElement('button'); anchor.className = 'mypointer'; anchor.setAttribute('value', code); info.append(anchor); }
  doc.body.append(info);
  if (token) { const input = doc.createElement('input'); input.id = 'token'; input.value = token; doc.body.append(input); }
  return doc;
}
const json = (value: unknown, ok = true, status = 200) => ({ ok, status, text: async () => JSON.stringify(value) } as Response);
describe('buildNativeFavoriteWriteUrl', () => {
  it('builds the addfavorite endpoint with code and token only', () => {
    expect(buildNativeFavoriteWriteUrl(ORIGIN, 'ABC-001', TOKEN)).toBe(`${ORIGIN}/ajax/addfavorite.php?code=ABC-001&token=${TOKEN}`);
  });
});
describe('readNativeFavoriteTarget / Token (read-only)', () => {
  it('reads the write anchor value and page token', () => {
    const doc = page();
    expect(readNativeFavoriteTarget(doc)).toBe('ABC-001');
    expect(readNativeFavoriteToken(doc)).toBe(TOKEN);
  });
  it('returns null when the anchor or token is absent', () => {
    expect(readNativeFavoriteTarget(page('ABC-001', TOKEN, false))).toBeNull();
    expect(readNativeFavoriteToken(page('ABC-001', '', true))).toBeNull();
  });
});
describe('writeNativeFavorite preconditions (not-sent, no request)', () => {
  it.each([
    ['missing anchor', () => page('ABC-001', TOKEN, false)],
    ['target mismatch', () => page('XYZ-002', TOKEN, true)],
    ['missing token', () => page('ABC-001', '', true)],
  ])('refuses to send when %s', async (_label, buildDoc) => {
    const fetchImpl = vi.fn();
    const outcome = await writeNativeFavorite(ref, { doc: buildDoc(), origin: ORIGIN, fetchImpl });
    expect(outcome.kind).toBe('not-sent');
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
describe('writeNativeFavorite result classification (single request, no retry)', () => {
  it('classifies a 2xx {act,token} response as known-success and captures the rotated token', async () => {
    const fetchImpl = vi.fn(async () => json({ act: 'ok', code: 'ABC-001', token: 'synthetic-token-2' }));
    const outcome = await writeNativeFavorite(ref, { doc: page(), origin: ORIGIN, fetchImpl, newId: () => 'native-test-id-0000' });
    expect(outcome.kind).toBe('sent');
    if (outcome.kind !== 'sent') return;
    expect(outcome.result).toBe('known-success');
    expect(outcome.rotatedToken).toBe('synthetic-token-2');
    expect(outcome.entry).toMatchObject({ id: 'native-test-id-0000', siteId: 'javbus', target: 'ABC-001', intent: 'favorite', result: 'known-success', origin: ORIGIN });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url] = fetchImpl.mock.calls[0];
    expect(url).toContain('/ajax/addfavorite.php?code=ABC-001&token=synthetic-token-1&floor=');
  });
  it('classifies act=err as known-fail', async () => {
    const fetchImpl = vi.fn(async () => json({ act: 'err', token: 'synthetic-token-2' }));
    const outcome = await writeNativeFavorite(ref, { doc: page(), origin: ORIGIN, fetchImpl, newId: () => 'native-test-id-0001' });
    expect(outcome.kind).toBe('sent');
    if (outcome.kind !== 'sent') return;
    expect(outcome.result).toBe('known-fail');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it('classifies a network drop as unknown and never retries', async () => {
    const fetchImpl = vi.fn(async () => { throw new Error('synthetic network drop'); });
    const outcome = await writeNativeFavorite(ref, { doc: page(), origin: ORIGIN, fetchImpl, newId: () => 'native-test-id-0002' });
    expect(outcome.kind).toBe('sent');
    if (outcome.kind !== 'sent') return;
    expect(outcome.result).toBe('unknown');
    expect(outcome.entry.reason).toContain('结果未确认');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it('classifies a non-2xx response as unknown', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: false, status: 503, text: async () => 'busy' } as Response));
    const outcome = await writeNativeFavorite(ref, { doc: page(), origin: ORIGIN, fetchImpl, newId: () => 'native-test-id-0003' });
    expect(outcome.kind).toBe('sent');
    if (outcome.kind !== 'sent') return;
    expect(outcome.result).toBe('unknown');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it('classifies an unreadable or non-JSON body as unknown', async () => {
    const badText = vi.fn(async () => { throw new Error('synthetic unreadable body'); });
    const outcome = await writeNativeFavorite(ref, { doc: page(), origin: ORIGIN, fetchImpl: vi.fn(async () => ({ ok: true, status: 200, text: badText }) as Response), newId: () => 'native-test-id-0004' });
    expect(outcome.kind).toBe('sent');
    if (outcome.kind !== 'sent') return;
    expect(outcome.result).toBe('unknown');
    const outcome2 = await writeNativeFavorite(ref, { doc: page(), origin: ORIGIN, fetchImpl: vi.fn(async () => ({ ok: true, status: 200, text: async () => 'not-json' }) as Response), newId: () => 'native-test-id-0005' });
    expect(outcome2.kind).toBe('sent');
    if (outcome2.kind !== 'sent') expect(outcome2.result).toBe('unknown');
    const outcome3 = await writeNativeFavorite(ref, { doc: page(), origin: ORIGIN, fetchImpl: vi.fn(async () => json({ act: 'ok' })), newId: () => 'native-test-id-0006' });
    expect(outcome3.kind).toBe('sent');
    if (outcome3.kind !== 'sent') expect(outcome3.result).toBe('unknown');
  });
  it('keeps the journal entry token-free across every outcome', async () => {
    for (const fetchImpl of [vi.fn(async () => json({ act: 'ok', token: 'synthetic-secret-token' })), vi.fn(async () => { throw new Error('drop'); })]) {
      const outcome = await writeNativeFavorite(ref, { doc: page(), origin: ORIGIN, fetchImpl, newId: () => 'native-test-id-0007' });
      if (outcome.kind !== 'sent') continue;
      expect(JSON.stringify(outcome.entry)).not.toContain('synthetic-secret-token');
      expect(outcome.entry).not.toHaveProperty('token');
    }
  });
});
