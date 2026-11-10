import { describe, expect, it } from 'vitest';
import { projectAutomaticMovieState, changeLocalMovieChoice, canonicalSourceStateSnapshot } from '../../apps/extension/src/features/workMetadata/automaticMovieState';
import { siteMovieKey, type SiteMovieRecord } from '../../apps/extension/src/shared/protocols/siteMovie';
function record(extra: Partial<SiteMovieRecord> = {}): SiteMovieRecord { const ref = { siteId: 'synthetic', kind: 'movie' as const, externalId: 'A' }; return { key: siteMovieKey(ref), ref, schemaVersion: 1, status: 'untracked', bindingRevision: 0, updatedAt: 0, ...extra }; }
describe('automatic movie choices', () => {
 it('does not turn missing choices into negative votes', () => {
  expect(projectAutomaticMovieState([record({status:'viewed',isFavorite:true,listIds:['one']}),record()])).toEqual({status:'viewed',isFavorite:true,listIds:['one'],conflicts:{status:false,favorite:false,lists:[]}});
 });
 it('keeps explicit status, favorite and per-list contradictions visible', () => {
  const result=projectAutomaticMovieState([record({status:'viewed',isFavorite:true,listIds:['one']}),record({statusChoice:'untracked',isFavorite:false,listChoices:{one:false,two:true},listIds:['two']})]);
  expect(result).toEqual({status:null,isFavorite:null,listIds:['two'],conflicts:{status:true,favorite:true,lists:['one']}});
 });
 it('writes one chosen dimension and preserves all other choices and bindings',()=>{
  const old=record({status:'viewed',statusChoice:'viewed',isFavorite:true,listIds:['one'],listChoices:{one:true},bindingRevision:2,title:'other title'});
  const request={type:'SITE_MOVIE:SET_LIST' as const,ref:old.ref,listId:'two',included:false,expectedBindingRevision:2};
  const next=changeLocalMovieChoice(old,request,10);
  expect(next).toEqual({...old,listChoices:{one:true,two:false},updatedAt:10,stateRevision:1});expect(old.listChoices).toEqual({one:true});
  expect(changeLocalMovieChoice(old,{type:'SITE_MOVIE:SET_STATUS',ref:old.ref,status:'untracked',expectedBindingRevision:2},11)).toMatchObject({status:'untracked',statusChoice:'untracked',isFavorite:true,listIds:['one']});
 });
 it('records an explicit false even when favorite was absent',()=>{
  const old=record();expect(changeLocalMovieChoice(old,{type:'SITE_MOVIE:SET_FAVORITE',ref:old.ref,isFavorite:false,expectedBindingRevision:0},1).isFavorite).toBe(false);
 });
 it('does not copy the clicked page title to a different source member',()=>{
  const old=record({title:'own title'});
  expect(changeLocalMovieChoice(old,{type:'SITE_MOVIE:SET_STATUS',ref:{...old.ref,externalId:'other'},status:'viewed',title:'clicked title',expectedBindingRevision:0},1).title).toBe('own title');
 });
 it('canonicalizes object order while retaining changes to nested evidence and choices',()=>{
  expect(canonicalSourceStateSnapshot({b:2,a:{y:1,x:0}})).toBe(canonicalSourceStateSnapshot({a:{x:0,y:1},b:2}));
  expect(canonicalSourceStateSnapshot({a:false})).not.toBe(canonicalSourceStateSnapshot({}));
 });
});

it('changes the group snapshot for A→B→A even when all operations have the same clock',()=>{
 const a=record({status:'viewed',statusChoice:'viewed',updatedAt:10});
 const b=changeLocalMovieChoice(a,{type:'SITE_MOVIE:SET_STATUS',ref:a.ref,status:'want',expectedBindingRevision:0},10);
 const again=changeLocalMovieChoice(b,{type:'SITE_MOVIE:SET_STATUS',ref:a.ref,status:'viewed',expectedBindingRevision:0},10);
 expect(again.status).toBe(a.status);expect(again.updatedAt).toBe(a.updatedAt);
 expect(canonicalSourceStateSnapshot(again)).not.toBe(canonicalSourceStateSnapshot(a));
 expect(again.stateRevision).toBe(2);
 expect(()=>changeLocalMovieChoice({...again,stateRevision:Number.MAX_SAFE_INTEGER},{type:'SITE_MOVIE:SET_STATUS',ref:a.ref,status:'want',expectedBindingRevision:0},10)).toThrow('版本');
});
