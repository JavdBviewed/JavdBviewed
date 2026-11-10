import { expect, it } from 'vitest';
import { createSourceIdentityProfile } from '../../apps/extension/src/apps/shared/sourceIdentityProfile';
import { createContentSiteRegistry } from '../../apps/extension/src/apps/shared/siteRegistry';
import { advanceSourceMovie } from '../../apps/extension/src/features/workMetadata/sourceMovieModel';
import type { SourceMovieInput } from '../../apps/extension/src/shared/protocols/sourceMovie';
const input: SourceMovieInput = { ref: { siteId: 'javbus', kind: 'movie', externalId: 'ABC-001' }, sourceUrl: 'https://www.javbus.com/ABC-001', localeHint: 'und', fields: { code: { value: 'ABC-001', coverage: 'complete' } }, identity: { scheme: 'av-catalog', code: 'ABC-001', facts: [{ name: 'javbus.uc', value: '0' }] } };
const profile = createSourceIdentityProfile(createContentSiteRegistry({}));
it('activates a registered classification only for that exact registered detail subject', () => {
  const head = advanceSourceMovie(undefined, input, 1)!;
  expect(profile(head)).toBe('catalog-censored');
  for (const changed of [
    { ...head, sourceUrl: 'https://unknown.example/ABC-001' },
    { ...head, sourceUrl: 'https://www.javbus.com/ABC-002' },
    { ...head, sourceUrl: 'https://www.javbus.com/star/ABC-001' },
    { ...head, ref: { ...head.ref, siteId: 'future-site' } },
    { ...head, sourceUrl: 'https://missav.ws/cn/ABC-001', ref: { ...head.ref, siteId: 'missav' } },
    { ...head, sourceUrl: 'https://javdb.com/v/ABC-001', ref: { ...head.ref, siteId: 'javdb' } },
    { ...head, identity: undefined },
  ]) expect(profile(changed)).toBeUndefined();
});
