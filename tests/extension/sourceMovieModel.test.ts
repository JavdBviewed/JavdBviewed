/** @file sourceMovieModel.test.ts @description 来源字段保留、重复采集及严格入口 @module tests/extension */
import { describe, expect, it } from 'vitest';
import { advanceSourceMovie } from '../../apps/extension/src/features/workMetadata/sourceMovieModel';
import { parseSourceMovieCapture, sourceMovieKey, type SourceMovieInput } from '../../apps/extension/src/shared/protocols/sourceMovie';
const input: SourceMovieInput = { ref: { siteId: 'javbus', kind: 'movie', externalId: 'ABC-001' }, sourceUrl: 'https://www.javbus.com/ABC-001', localeHint: 'und', fields: { code: { value: 'ABC-001', coverage: 'complete' }, title: { value: 'Complete title', coverage: 'complete' }, coverUrl: { value: 'https://www.javbus.com/cover.jpg', coverage: 'complete' } } };
describe('source observations', () => {
  it('keeps a complete title/cover when a later partial list has less data', () => {
    const first = advanceSourceMovie(undefined, input, 1);
    const next = advanceSourceMovie(first, { ...input, fields: { title: { value: 'Short…', coverage: 'partial' } } }, 2);
    expect(next?.fields).toEqual(input.fields); expect(next?.revision).toBe(2);
    expect(advanceSourceMovie(next, { ...input, fields: {} }, 3)).toBe(next);
  });
  it('records A→B→A while a repeated A or a different collection time does not change state', () => {
    const first = advanceSourceMovie(undefined, input, 1);
    expect(advanceSourceMovie(first, structuredClone(input), 9)).toBe(first);
    const second = advanceSourceMovie(first, { ...input, fields: { title: { value: 'Changed', coverage: 'complete' } } }, 10);
    const third = advanceSourceMovie(second, input, 11);
    expect([first?.revision, second?.revision, third?.revision]).toEqual([1, 2, 3]); expect(third?.fields.title?.value).toBe('Complete title');
  });
  it('keeps exact site/locale sources distinct and rejects a mismatched previous row', () => {
    const other = { ...input, ref: { ...input.ref, siteId: 'future-site' } };
    expect(sourceMovieKey(input)).not.toBe(sourceMovieKey(other));
    expect(sourceMovieKey(input)).not.toBe(sourceMovieKey({ ...input, localeHint: 'en' }));
    expect(() => advanceSourceMovie(advanceSourceMovie(undefined,input,1),other,2)).toThrow('身份');
  });
  it('treats sourceURL mirror and object key order as transport/encoding differences, not new values', () => {
    const first = advanceSourceMovie(undefined,input,1);
    expect(advanceSourceMovie(first,{ ...input, sourceUrl: 'https://mirror.invalid/ABC-001', fields: { coverUrl: input.fields.coverUrl, title: input.fields.title, code: input.fields.code } },2)).toBe(first);
  });
  it('does not mutate the original saved data', () => {
    const first = advanceSourceMovie(undefined,input,1); const snapshot=structuredClone(first);
    advanceSourceMovie(first,{ ...input, fields: {title:{value:'New',coverage:'complete'}} },2); expect(first).toEqual(snapshot);
  });
});
describe('capture validation', () => {
  it('accepts the exact serializable fields and no arbitrary state operation', () => {
    expect(parseSourceMovieCapture({type:'SOURCE_MOVIE:CAPTURE',movies:[input]}).movies).toEqual([input]);
  });
  it.each([
    { ...input, fields: { title: {value:'',coverage:'complete'} } },
    { ...input, fields: { status: 'viewed' } },
    { ...input, fields: { title: {value:'bad\ud800',coverage:'complete'} } },
    { ...input, fields: { code: {value:'not-a-code',coverage:'complete'} } },
    { ...input, fields: { coverUrl: {value:'https://example.invalid/img?token=synthetic',coverage:'complete'} } },
    { ...input, fields: { coverUrl: {value:'javascript:alert(1)',coverage:'complete'} } },
    { ...input, sourceUrl:'https://name:secret@example.invalid/a' },
    { ...input, ref:{...input.ref,kind:'actor'} },
    { ...input, localeHint:'../../other' },
    { ...input, clock:Date.now() },
  ])('rejects the whole batch containing an invalid item', bad => {
    expect(() => parseSourceMovieCapture({type:'SOURCE_MOVIE:CAPTURE',movies:[input,{...bad,ref:{...bad.ref,externalId:'XYZ-002'}}]})).toThrow();
  });
  it('rejects duplicate identities rather than treating array order as source history', () => {
    expect(() => parseSourceMovieCapture({type:'SOURCE_MOVIE:CAPTURE',movies:[input,input]})).toThrow('重复');
  });
  it.each([0,51])('rejects an invalid batch size %d', length => {
    expect(() => parseSourceMovieCapture({type:'SOURCE_MOVIE:CAPTURE',movies:Array.from({length},()=>input)})).toThrow();
  });
});
describe('typed detail fields',()=>{
 const maker={ref:{siteId:'javbus',kind:'maker' as const,externalId:'studio1'},name:'Example',url:'https://www.javbus.com/studio/studio1'};
 it('accepts calendar dates, numeric minutes and same-site typed entity lists',()=>{
  const rich={...input,fields:{releaseDate:{value:'2024-02-29',coverage:'complete'},durationMinutes:{value:120,coverage:'complete'},makers:{value:[maker],coverage:'partial'}}};
  expect(parseSourceMovieCapture({type:'SOURCE_MOVIE:CAPTURE',movies:[rich]}).movies[0].fields).toEqual(rich.fields);
 });
 it.each([
  {releaseDate:{value:'2023-02-29',coverage:'complete'}},
  {durationMinutes:{value:'120',coverage:'complete'}},
  {durationMinutes:{value:Infinity,coverage:'complete'}},
  {actors:{value:[maker],coverage:'partial'}},
  {makers:{value:[maker,maker],coverage:'partial'}},
  {makers:{value:[],coverage:'complete'}},
  {makers:{value:[{...maker,ref:{...maker.ref,siteId:'javdb'}}],coverage:'partial'}},
  {makers:{value:[{...maker,url:'https://foreign.invalid/studio/studio1'}],coverage:'partial'}},
 ])('rejects malformed typed values before writes',fields=>{
  expect(()=>parseSourceMovieCapture({type:'SOURCE_MOVIE:CAPTURE',movies:[{...input,fields}]})).toThrow();
 });
 it('ignores object-property order in an unchanged source entity',()=>{
  const a={...input,fields:{makers:{value:[maker],coverage:'partial' as const}}};
  const old=advanceSourceMovie(undefined,a,1);
  const reordered={url:maker.url,name:maker.name,ref:{externalId:'studio1',kind:'maker' as const,siteId:'javbus'}};
  expect(advanceSourceMovie(old,{...a,fields:{makers:{value:[reordered],coverage:'partial'}}},2)).toBe(old);
 });
});
