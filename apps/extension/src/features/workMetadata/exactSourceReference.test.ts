import { describe, expect, it } from 'vitest';
import { exactLegacySourceRef } from './exactSourceReference';
import { createContentSiteRegistry } from '../../apps/shared/siteRegistry';
const registry = createContentSiteRegistry({});
describe('exact legacy source references', () => {
  it('identifies the exact JavDB page across registered mirrors without interpreting its code', () => {
    for (const host of ['javdb.com', 'www.javdb.com', 'javdb575.com']) {
      expect(exactLegacySourceRef(`https://${host}/v/AbC123`, registry)).toEqual({ siteId: 'javdb', kind: 'movie', externalId: 'AbC123' });
    }
    expect(exactLegacySourceRef('https://javdb.com/v/abc123', registry)?.externalId).toBe('abc123');
  });
  it.each(['https://javdb.com.attacker.test/v/AbC123', 'https://javdb.com/v/AbC123/extra', 'https://javdb.com/v/AbC123?token=x', 'https://javdb.com/v/AbC123#other', 'https://user:pass@javdb.com/v/AbC123', 'https://javdb.com/search?q=ABC-123', 'https://www.javbus.com/ABC-123', 'https://missav.ws/cn/abc-123', 'javascript:alert(1)', undefined])('does not infer an exact anchor from %s', value => {
    expect(exactLegacySourceRef(value, registry)).toBeUndefined();
  });
  it('accepts only explicitly registered additional mirrors', () => {
    const configured = createContentSiteRegistry({ routes: { javdb: { primary: 'https://catalog.example' } } });
    expect(exactLegacySourceRef('https://catalog.example/v/AbC123', configured)).toMatchObject({ externalId: 'AbC123' });
    expect(exactLegacySourceRef('https://catalog.example/v/AbC123', registry)).toBeUndefined();
  });
  it('excludes user lines that are disabled or marked unadapted', () => {
    const configured = createContentSiteRegistry({
      routes: { javdb: {
        primary: 'https://off.example',
        primaryAdapted: false,
        alternatives: [
          { url: 'https://gone.example', enabled: false },
          { url: 'https://na.example', enabled: true, adapted: false },
          { url: 'https://ok.example', enabled: true },
        ],
      } },
    });
    expect(exactLegacySourceRef('https://off.example/v/AbC123', configured)).toBeUndefined();
    expect(exactLegacySourceRef('https://gone.example/v/AbC123', configured)).toBeUndefined();
    expect(exactLegacySourceRef('https://na.example/v/AbC123', configured)).toBeUndefined();
    expect(exactLegacySourceRef('https://ok.example/v/AbC123', configured)).toMatchObject({ externalId: 'AbC123' });
  });
});
