import { describe, expect, it } from 'vitest';
import { readSourceWorkGroup } from '../../apps/extension/src/features/workMetadata/sourceWorkGroup';
import { advanceSourceMovie } from '../../apps/extension/src/features/workMetadata/sourceMovieModel';
import { initialLocalMovie } from '../../apps/extension/src/features/workMetadata/automaticMovieState';
import { siteMovieKey, type SiteMovieRecord, type SiteMovieRef } from '../../apps/extension/src/shared/protocols/siteMovie';
import type { SourceMovieHead } from '../../apps/extension/src/shared/protocols/sourceMovie';
const ref=(siteId:string):SiteMovieRef=>({siteId,kind:'movie',externalId:'item'});
const refs=['j','b','x','y'].map(ref);
function head(ref:SiteMovieRef,code='ABC-001',edition='normal'):SourceMovieHead{return advanceSourceMovie(undefined,{ref,sourceUrl:`https://${ref.siteId}.example/item`,localeHint:'und',fields:{code:{value:code,coverage:'complete'}},identity:{scheme:'av-catalog',code,facts:[{name:'fixture.edition',value:edition}]}},1)!;}
function setup(){
 const heads=refs.map((ref,i)=>head(ref,i===3?'XYZ-002':'ABC-001'));
 const states=refs.map(ref=>({...initialLocalMovie(ref),status:'browsed' as const})) as SiteMovieRecord[];
 states[2]={...states[2],sourceTarget:refs[0],bindingRevision:1,status:'viewed'};
 const reader={readSubject:async(ref:SiteMovieRef)=>({heads:heads.filter(h=>siteMovieKey(h.ref)===siteMovieKey(ref)),state:states.find(s=>s.key===siteMovieKey(ref))}),findCode:async(scheme:string,code:string)=>heads.filter(h=>h.identity?.scheme===scheme&&h.identity.code===code),findSourceTarget:async(ref:SiteMovieRef)=>states.filter(s=>s.sourceTarget&&siteMovieKey(s.sourceTarget)===siteMovieKey(ref))};
 return {heads,states,reader,get:(anchor:SiteMovieRef)=>readSourceWorkGroup(anchor,reader,h=>h.identity?.facts[0]?.value)};
}
const keys=(refs:SiteMovieRef[])=>refs.map(ref=>ref.siteId).sort();
describe('stable source work targets',()=>{
 it('keeps J/B roots and X attachment symmetric without moving original X state',async()=>{
  const f=setup();const before=structuredClone(f.states);
  for(const anchor of refs.slice(0,3)){const group=await f.get(anchor);expect(keys(group.roots)).toEqual(['b','j']);expect(keys(group.subjects)).toEqual(['b','j','x']);}
  expect(f.states).toEqual(before);
 });
 it('does not let an attachment expand or negate its target group',async()=>{
  const f=setup();f.heads[2]=head(refs[2],'XYZ-002','other');
  expect(keys((await f.get(refs[2])).roots)).toEqual(['b','j']);expect(keys((await f.get(refs[3])).roots)).toEqual(['y']);
 });
 it('does not follow a target seed when its original page is rebound elsewhere',async()=>{
  const f=setup();f.states[0]={...f.states[0],sourceTarget:refs[3],bindingRevision:1};
  const x=await f.get(refs[2]);expect(keys(x.roots)).toEqual(['j']);expect(keys(x.subjects)).toEqual(['x']);
  expect(keys((await f.get(refs[0])).roots)).toEqual(['y']);expect(keys((await f.get(refs[1])).subjects)).toEqual(['b']);
 });
 it('keeps blocked targets outside automatic proof while explicit attachments retain their exact seed',async()=>{
  const f=setup();f.states[0].bindingRevision=1;
  expect(keys((await f.get(refs[2])).roots)).toEqual(['j']);expect(keys((await f.get(refs[1])).roots)).toEqual(['b']);
  f.states[0].sourceTarget=refs[0];expect(keys((await f.get(refs[2])).roots)).toEqual(['b','j']);
 });
 it('does not chase cycles or borrow evidence from missing targets',async()=>{
  const f=setup();f.states[0]={...f.states[0],sourceTarget:refs[2],bindingRevision:1};
  expect(keys((await f.get(refs[2])).roots)).toEqual(['j']);expect(keys((await f.get(refs[0])).roots)).toEqual(['x']);
  f.states[2].sourceTarget=ref('missing');expect(keys((await f.get(refs[2])).roots)).toEqual(['missing']);expect(keys((await f.get(refs[2])).subjects)).toEqual(['x']);
 });
 it('rejects oversized reverse membership instead of dropping attachments',async()=>{
  const f=setup();for(let i=0;i<63;i++)f.states.push({...initialLocalMovie(ref(`extra-${i}`)),sourceTarget:refs[0],bindingRevision:1});
  await expect(f.get(refs[0])).rejects.toThrow('范围');
 });
});
describe('discovery resolver wiring',()=>{
 // 镜像 sourceDiscoveryGroupStore.readGroup 的成员解析：subjects→states，basis 按 roots/sourceTarget 判定。
 async function group(f:ReturnType<typeof setup>,anchor:SiteMovieRef){
  const resolved=await f.get(anchor);
  const states=await Promise.all(resolved.subjects.map(async ref=>({key:siteMovieKey(ref),bindingRevision:(await f.reader.readSubject(ref)).state?.bindingRevision??0})));
  const anchorState=f.states.find(state=>state.key===siteMovieKey(anchor));
  const basis=resolved.roots.length>1?'proven-identity':anchorState?.sourceTarget?'explicit-source':'same-source';
  return {...resolved,states,basis,multi:resolved.subjects.length>1};
 }
 it('resolves a fixed target group to proven roots plus the exact attachment',async()=>{
  const g=await group(setup(),refs[2]);
  expect(g.multi).toBe(true);expect(keys(g.roots)).toEqual(['b','j']);expect(keys(g.subjects)).toEqual(['b','j','x']);
  expect(g.states.map(s=>s.key)).toEqual(g.subjects.map(siteMovieKey));
  expect(g.states.find(s=>s.key===siteMovieKey(refs[2]))?.bindingRevision).toBe(1);expect(g.basis).toBe('proven-identity');
 });
 it('falls back to a single member when the target resolves to nothing new',async()=>{
  const f=setup();f.states[2]={...f.states[2],sourceTarget:ref('missing')};
  const g=await group(f,refs[2]);
  expect(g.multi).toBe(false);expect(keys(g.subjects)).toEqual(['x']);
 });
 it('labels a two-member explicit target group as explicit-source and a lone anchor as same-source',async()=>{
  const f=setup();f.heads[1]=head(refs[1],'OTHER-001');
  const bound=await group(f,refs[2]);
  expect(keys(bound.roots)).toEqual(['j']);expect(keys(bound.subjects)).toEqual(['j','x']);expect(bound.basis).toBe('explicit-source');
  const lone=await group(f,refs[3]);
  expect(keys(lone.subjects)).toEqual(['y']);expect(lone.basis).toBe('same-source');
 });
});
describe('automatic cross-site identity groups',()=>{
  const profile=(h:SourceMovieHead)=>h.identity?.facts[0]?.value;
  it('groups two sites with independently proven equal scheme and code without conflict marks',async()=>{
   const f=setup();
   for(const anchor of refs.slice(0,3)){const g=await f.get(anchor);expect(keys(g.roots)).toEqual(['b','j']);expect(keys(g.subjects)).toEqual(['b','j','x']);expect(g.conflicts).toEqual([]);}
   const y=await f.get(refs[3]);expect(keys(y.roots)).toEqual(['y']);expect(keys(y.subjects)).toEqual(['y']);expect(y.conflicts).toEqual([]);
  });
  it('exposes a self-contradictory candidate while silently skipping a number gap without marking it',async()=>{
   const f=setup();
   // 同一主体保存了两份不同code：矛盾号不进组并显式暴露
   const extra=head(refs[1],'XYZ-001');extra.key=siteMovieKey(refs[1])+'#en';extra.localeHint='en';f.heads.push(extra);
   let g=await f.get(refs[0]);
   expect(keys(g.roots)).toEqual(['j']);
   expect(g.conflicts).toEqual([{key:siteMovieKey(refs[1]),reason:'code'}]);
   // 同一主体多一个缺号（code:null）记录：缺号不强行合并且不标记
   f.heads.length=3;f.heads[1]=head(refs[1]);
   const gap=head(refs[1],null);gap.key=siteMovieKey(refs[1])+'#en';gap.localeHint='en';f.heads.push(gap);
   g=await f.get(refs[0]);
   expect(keys(g.roots)).toEqual(['j']);
   expect(g.conflicts).toEqual([]);
  });
  it('exposes per-subject and cross-subject edition contradictions and never merges a subset',async()=>{
   const f=setup();
   const extra=head(refs[1],'ABC-001','premium');extra.key=siteMovieKey(refs[1])+'#en';extra.localeHint='en';f.heads.push(extra);
   let g=await f.get(refs[0]); // 同主体两条同号不同版本记录：该主体矛盾
   expect(keys(g.roots)).toEqual(['j']);
   expect(g.conflicts).toEqual([{key:siteMovieKey(refs[1]),reason:'edition'}]);
   f.heads.length=3;f.heads[1]=head(refs[1],'ABC-001','premium'); // 不同主体证明不同版本：不静默选一个
   g=await f.get(refs[0]);
   expect(keys(g.roots)).toEqual(['j']);
   expect(g.conflicts).toEqual([{key:siteMovieKey(refs[1]),reason:'edition'}]);
  });
  it('keeps a single subject when the anchor lacks proof and marks nothing',async()=>{
   const f=setup();
   const bare:SourceMovieHead={...f.heads[0]};delete bare.identity;f.heads[0]=bare;
   const g=await f.get(refs[0]);
   expect(keys(g.roots)).toEqual(['j']);expect(g.conflicts).toEqual([]);
   const b=await f.get(refs[1]); // 缺证据主体被静默跳过，不误标
   expect(keys(b.roots)).toEqual(['b']);expect(b.conflicts).toEqual([]);
  });
  it('rejects bucket, candidate and member fanout over the existing limits',async()=>{
   const f=setup();
   const flood=Array.from({length:4097},()=>f.heads[0]);
   const reader={...f.reader,findCode:async()=>flood};
   await expect(readSourceWorkGroup(refs[0],reader,profile)).rejects.toThrow('同号来源超过本次识别范围');
   const many=[f.heads[0],...Array.from({length:64},(_,i)=>head(ref(`flood-${i}`)))];
   const wide={readSubject:async(ref:SiteMovieRef)=>({heads:many.filter(h=>siteMovieKey(h.ref)===siteMovieKey(ref))}),findCode:async()=>many,findSourceTarget:async()=>[]};
   await expect(readSourceWorkGroup(refs[0],wide,profile)).rejects.toThrow('同号来源超过本次识别范围');
   const denseHead=(ref:SiteMovieRef,locale:string):SourceMovieHead=>advanceSourceMovie(undefined,{ref,sourceUrl:`https://${ref.siteId}.example/item`,localeHint:locale,fields:{code:{value:'ABC-001',coverage:'complete'}},identity:{scheme:'av-catalog',code:'ABC-001',facts:[{name:'fixture.edition',value:'normal'}]}},1)!;
   const dense=Array.from({length:40},(_,s)=>Array.from({length:7},(_,l)=>denseHead(ref(`dense-${s}`),`x-${l}`))).flat();
   const denseReader={readSubject:async(ref:SiteMovieRef)=>({heads:dense.filter(h=>siteMovieKey(h.ref)===siteMovieKey(ref))}),findCode:async()=>dense,findSourceTarget:async()=>[]};
   await expect(readSourceWorkGroup(dense[0].ref,denseReader,profile)).rejects.toThrow('关联资料超过本次比较范围');
  });
});
