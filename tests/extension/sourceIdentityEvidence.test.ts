import { describe, expect, it } from 'vitest';
import { parseSourceMovieCapture, type SourceMovieHead, type SourceMovieInput } from '../../apps/extension/src/shared/protocols/sourceMovie';
import { advanceSourceMovie } from '../../apps/extension/src/features/workMetadata/sourceMovieModel';
import { resolveSourceIdentity, sameProvenWork } from '../../apps/extension/src/features/workMetadata/sourceIdentity';
import { validateSourceLibraryBackup } from '../../apps/extension/src/features/workMetadata/sourceLibraryBackup';
import { javbusIdentityClass } from '../../apps/extension/src/features/siteSupport/adapters/javbusIdentity';
const ref = { siteId: 'javbus', kind: 'movie' as const, externalId: 'ABC-001' };
const input: SourceMovieInput = { ref, sourceUrl: 'https://www.javbus.com/ABC-001', localeHint: 'und', fields: { code: { value: 'ABC-001', coverage: 'complete' }, title: { value: 'Synthetic', coverage: 'complete' } }, identity: { scheme: 'av-catalog', code: 'ABC-001', facts: [{ name: 'javbus.uc', value: '0' }] } };
const head = (value = input) => advanceSourceMovie(undefined, value, 1)!;
const profile = (row: SourceMovieHead) => row.ref.siteId === 'javbus' ? javbusIdentityClass(row.identity!, row.ref) : undefined;
const parse = (value: unknown) => parseSourceMovieCapture({ type: 'SOURCE_MOVIE:CAPTURE', movies: [value] }).movies[0];

describe('source identity evidence', () => {
 it('preserves valid generic facts and canonicalizes their order', () => {
  const identity = { ...input.identity!, facts: [{ name: 'z.fact', value: 'z' }, { name: 'a.fact', value: 'a' }] };
  expect(parse({ ...input, identity }).identity?.facts.map(f => f.name)).toEqual(['a.fact', 'z.fact']);
  expect(parse({ ...input, ref: { ...ref, siteId: 'future-site' }, identity }).identity?.facts).toHaveLength(2);
 });
 it.each([
  { ...input.identity, code: 'XYZ-002' }, { ...input.identity, code: null },
  { ...input.identity, facts: [{ name: 'dup', value: '0' }, { name: 'dup', value: '1' }] },
  { ...input.identity, facts: [{ name: 'invalid fact', value: '0' }] },
  { ...input.identity, facts: [{ name: 'valid', value: '\ud800' }] },
  { ...input.identity, facts: [{ name: 'valid', value: 'a'.repeat(4096) }] },
  { ...input.identity, facts: Array.from({length:17},(_,i)=>({name:`f${i}`,value:'x'})) },
  { ...input.identity, hidden: true },
 ])('rejects malformed or mismatched identity before persistence', identity => expect(() => parse({ ...input, identity })).toThrow());
 it('requires complete code when present and permits explicit unknown code only when absent', () => {
  expect(() => parse({ ...input, fields: { code: { value: 'ABC-001', coverage: 'partial' } } })).toThrow();
  expect(parse({ ...input, fields: {title:input.fields.title}, identity: { scheme: 'av-catalog', code: null, facts: [] } }).identity?.code).toBeNull();
 });
 it('keeps a detail identity over partial metadata and replaces it with a new valid unknown', () => {
  const first = head();
  const partial = advanceSourceMovie(first, { ...input, identity: undefined, fields: { title: { value: 'Short', coverage: 'partial' } } }, 2)!;
  expect(partial.identity).toEqual(input.identity);
  const unknown = advanceSourceMovie(partial, { ...input, identity: { ...input.identity!, facts: [] } }, 3)!;
  expect(resolveSourceIdentity(ref, [unknown], profile).status).toBe('unknown');
  expect(unknown.fields.code).toEqual(input.fields.code);
 });
 it('records P→Q→P even when code and all other fields are unchanged, with same-facts noop', () => {
  const first = head();expect(advanceSourceMovie(first,structuredClone(input),2)).toBe(first);
  const second = advanceSourceMovie(first,{...input,identity:{...input.identity!,facts:[{name:'javbus.uc',value:'1'}]}},3)!;
  const third = advanceSourceMovie(second,input,4)!;
  expect([first.revision,second.revision,third.revision]).toEqual([1,2,3]);
  expect(third.identity).toEqual(input.identity);
 });
 it('proves each subject independently and never borrows another subject’s proof', () => {
  const a=resolveSourceIdentity(ref,[head()],profile);
  const other={...ref,siteId:'future-site'};
  const unknown=resolveSourceIdentity(other,[head({...input,ref:other})],profile);
  expect(a).toMatchObject({status:'proven',code:'ABC-001',edition:'catalog-censored'});
  expect(sameProvenWork(a,unknown)).toBe(false);
  const registered=resolveSourceIdentity(other,[head({...input,ref:other})],row=>row.identity?.facts[0]?.value==='0'?'catalog-censored':undefined);
  expect(sameProvenWork(a,registered)).toBe(true);
 });
 it('checks unknown observations for code counterevidence before comparing editions', () => {
  const p=head();const unknown=head({...input,localeHint:'en',identity:{...input.identity!,facts:[]}});
  expect(resolveSourceIdentity(ref,[p,unknown],profile).status).toBe('proven');
  const different=head({...input,localeHint:'en',fields:{code:{value:'XYZ-002',coverage:'complete'}},identity:{...input.identity!,code:'XYZ-002',facts:[]}});
  expect(resolveSourceIdentity(ref,[p,different],profile)).toMatchObject({status:'conflict',reason:'code'});
  const scheme=head({...input,localeHint:'en',identity:{...input.identity!,scheme:'other'}});
  expect(resolveSourceIdentity(ref,[p,scheme],profile)).toMatchObject({status:'conflict',reason:'code'});
 });
 it('does not resolve conflicting editions by majority, timestamp or complete-field history', () => {
  const q=head({...input,localeHint:'en',identity:{...input.identity!,facts:[{name:'javbus.uc',value:'1'}]}});
  expect(resolveSourceIdentity(ref,[head(),q],profile)).toMatchObject({status:'conflict',reason:'edition'});
  const latest=advanceSourceMovie(head(),{...input,identity:{scheme:'av-catalog',code:null,facts:[]},fields:{title:input.fields.title}},2)!;
  expect(resolveSourceIdentity(ref,[latest],profile).status).toBe('unknown');
  expect(resolveSourceIdentity(ref,[head({...input,identity:undefined})],profile).status).toBe('unknown');
 });
 it('replays identity history and preserves unknown-site facts in v3 backups', () => {
  const unknown={...input,ref:{...ref,siteId:'future-site'}};const saved=head(unknown);
  const backup={format:'javdb-source-library',version:3,exportedAt:1,movieStates:[],sourceHeads:[saved],sourceObservations:[{key:[saved.key,1],headKey:saved.key,revision:1,observedAt:1,input:unknown}],sourceSubscriptions:[],sourceWorks:[]};
  expect(validateSourceLibraryBackup(backup)).toEqual(backup);
  expect(()=>validateSourceLibraryBackup({...backup,version:2})).toThrow();
  expect(()=>validateSourceLibraryBackup({...backup,sourceHeads:[{...saved,identity:{...saved.identity,facts:[]}}]})).toThrow();
 });
});

it('retains an older complete code as counterevidence without treating it as a new proof', () => {
 const old=head({...input,localeHint:'en',identity:undefined,fields:{code:{value:'XYZ-002',coverage:'complete'}}});
 expect(resolveSourceIdentity(ref,[head(),old],profile)).toMatchObject({status:'conflict',reason:'code'});
 old.fields.code={value:'ABC-001',coverage:'complete'};
 expect(resolveSourceIdentity(ref,[head(),old],profile).status).toBe('proven');
});
it('normalizes unordered generic facts during backup replay without discarding any', () => {
 const changed={...input,identity:{...input.identity!,facts:[{name:'z',value:'2'},{name:'a',value:'1'}]}};
 const saved=head(changed);const raw=structuredClone(saved);raw.identity!.facts.reverse();
 const backup={format:'javdb-source-library',version:3,exportedAt:1,movieStates:[],sourceHeads:[raw],sourceObservations:[{key:[saved.key,1],headKey:saved.key,revision:1,observedAt:1,input:changed}],sourceSubscriptions:[],sourceWorks:[]};
 const parsed=validateSourceLibraryBackup(backup);expect(parsed.sourceHeads[0]).toEqual(saved);
 expect(parsed.sourceObservations[0].input.identity?.facts.map(f=>f.name)).toEqual(['a','z']);
});

it('does not silently truncate current evidence or mix different subjects',()=>{
 expect(()=>resolveSourceIdentity(ref,Array.from({length:65},(_,i)=>head({...input,localeHint:`x-${i}`})),profile)).toThrow('范围');
 expect(()=>resolveSourceIdentity(ref,[head(),head()],profile)).toThrow('匹配');
 expect(()=>resolveSourceIdentity(ref,[head({...input,ref:{...ref,externalId:'XYZ-002'}})],profile)).toThrow('匹配');
});

it('does not activate declared JavBus facts for another source route or code scheme',()=>{
 expect(javbusIdentityClass({...input.identity!,code:'XYZ-002'},ref)).toBeUndefined();
 expect(javbusIdentityClass({...input.identity!,scheme:'fc2-ppv'},ref)).toBeUndefined();
 expect(javbusIdentityClass(input.identity!,{...ref,siteId:'future-site'})).toBeUndefined();
});

it('applies the UTF-8 envelope bound at exactly 4096 bytes, independently of the fact count',()=>{
 const identity={...input.identity!,facts:Array.from({length:8},(_,i)=>({name:`f${i}`,value:'a'.repeat(500)}))};
 const bytes=()=>new TextEncoder().encode(JSON.stringify(identity)).length;
 const excess=bytes()-4096;expect(excess).toBeGreaterThan(0);
 identity.facts[7].value=identity.facts[7].value.slice(excess);expect(bytes()).toBe(4096);
 expect(parse({...input,identity}).identity).toEqual(identity);
 identity.facts[7].value+='x';expect(bytes()).toBe(4097);expect(()=>parse({...input,identity})).toThrow();
});
