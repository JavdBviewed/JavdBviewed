/** @file sourceMovieQuery.test.ts @description 来源检索边界、摘要和访问授权 @module tests/extension */
import { describe, expect, it } from 'vitest';
import { parseSourceMovieRead, summarizeSourceMovie } from '../../apps/extension/src/shared/protocols/sourceMovieQuery';
import { sourceMovieKey, type SourceMovieHead } from '../../apps/extension/src/shared/protocols/sourceMovie';
import { isSourceLibrarySenderAllowed } from '../../apps/extension/src/apps/background/sourceMovieReadHandler';
const ref = { siteId: 'javbus', kind: 'movie' as const, externalId: 'ABC-001' };
const key = sourceMovieKey({ ref, localeHint: 'und' });
const head: SourceMovieHead = { key, ref, localeHint: 'und', schemaVersion: 1, revision: 3, observedAt: 7, signature: 'internal', sourceUrl: 'https://www.javbus.com/ABC-001', fields: {
  title: { value: '<img src=x onerror=alert(1)>', coverage: 'complete' }, code: { value: 'ABC-001', coverage: 'complete' },
  actors: { value: [{ ref: {siteId:'javbus',kind:'actor',externalId:'a'},name:'Actor',url:'https://www.javbus.com/star/a' }], coverage:'complete' },
} };
describe('source library query', () => {
  it('normalizes search and limits pages while retaining unrecognized site identities', () => {
    expect(parseSourceMovieRead({ type: 'SOURCE_MOVIE:QUERY', query: ' AbC ', siteId: 'future-site', limit: 25 })).toEqual({type:'SOURCE_MOVIE:QUERY',query:'abc',siteId:'future-site',limit:25});
    expect(parseSourceMovieRead({type:'SOURCE_MOVIE:GET',key})).toEqual({type:'SOURCE_MOVIE:GET',key});
    expect(parseSourceMovieRead({type:'SOURCE_MOVIE:PROJECT',key})).toEqual({type:'SOURCE_MOVIE:PROJECT',key});
    expect(()=>parseSourceMovieRead({type:'SOURCE_MOVIE:PROJECT',key, siteId:'other'})).toThrow();
  });
  it.each([
    {limit:0}, {limit:51}, {limit:1.5}, {query:'x'.repeat(257)}, {query:42}, {siteId:'bad/site'}, {extra:true},
    {cursor:{after:key,query:'other',siteId:''}}, {cursor:{after:'bad',query:'',siteId:''}},
  ])('rejects invalid reads before touching storage: %j', patch => {
    expect(()=>parseSourceMovieRead({type:'SOURCE_MOVIE:QUERY',query:'',siteId:'',limit:25,...patch})).toThrow();
  });
  it('requires canonical source keys and exact detail request fields', () => {
    expect(()=>parseSourceMovieRead({type:'SOURCE_MOVIE:GET',key:'[]'})).toThrow();
    expect(()=>parseSourceMovieRead({type:'SOURCE_MOVIE:GET',key,includePrivate:true})).toThrow();
    expect(()=>parseSourceMovieRead({type:'SOURCE_MOVIE:GET',key:` ${key}`})).toThrow();
  });
  it('returns only list fields, excluding full metadata and unknown properties', () => {
    expect(summarizeSourceMovie({...head, notes:'private', token:'secret'} as SourceMovieHead)).toEqual({key,ref,localeHint:'und',revision:3,observedAt:7,title:'<img src=x onerror=alert(1)>',code:'ABC-001'});
    expect(head.signature).toBe('internal');
  });
});
describe('source library sender', () => {
  const allowed = () => ({id:chrome.runtime.id,url:chrome.runtime.getURL('dashboard/dashboard.html')+'#tab-sources',frameId:0});
  it('allows only the owning dashboard top frame', () => {
    expect(isSourceLibrarySenderAllowed(allowed())).toBe(true);
    for (const patch of [{id:'other'}, {frameId:1}, {url:'https://www.javbus.com/ABC-001'}, {url:chrome.runtime.getURL('popup/popup.html')}, {url:chrome.runtime.getURL('dashboard/dashboard.html/extra')}, {origin:'https://evil.invalid'}]) {
      expect(isSourceLibrarySenderAllowed({...allowed(),...patch})).toBe(false);
    }
  });
});
