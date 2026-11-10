import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAutomaticMovieService } from '../../apps/extension/src/features/workMetadata/automaticMovieService';
import { initialLocalMovie } from '../../apps/extension/src/features/workMetadata/automaticMovieState';
import { siteMovieKey, sourceWriteExpectation, type SiteMovieRef } from '../../apps/extension/src/shared/protocols/siteMovie';
import type { AutomaticMovieSnapshot } from '../../apps/extension/src/shared/protocols/automaticMovieState';
import type { VideoRecord } from '../../apps/extension/src/types';
const refs: SiteMovieRef[] = [{siteId:'javdb',kind:'movie',externalId:'exact'}, {siteId:'javbus',kind:'movie',externalId:'ABC-001'}];
let snapshot: AutomaticMovieSnapshot | null;
let matches: Map<string, VideoRecord | null>;
let legacy: VideoRecord;
let service: ReturnType<typeof createAutomaticMovieService>;
const patchLegacy = vi.fn(); const writeSnapshot = vi.fn();
const views = () => refs.map(ref => ({...initialLocalMovie(ref), authority:{kind:'local' as const}}));
async function read() { return (await service.projectViews(views()))[1]; }
async function command(extra: Record<string, unknown> = {}) {
 const view = await read();
 return service.change({type:'SITE_MOVIE:SET_STATUS',ref:refs[1],status:'want',expectedBindingRevision:0,...sourceWriteExpectation(view),...extra},initialLocalMovie(refs[1]));
}
beforeEach(() => {
 vi.clearAllMocks();
 snapshot = {members:refs.map(ref=>({ref,state:{...initialLocalMovie(ref),status:'browsed'}})),heads:[]};
 legacy = {id:'old',title:'Synthetic',status:'viewed',isFavorite:true,listIds:['local'],userNotes:'Private note',createdAt:1,updatedAt:2};
 matches = new Map([[siteMovieKey(refs[0]),legacy]]);
 patchLegacy.mockImplementation(async (_ref,_id,request)=> { legacy = {...legacy, ...(request.type==='SITE_MOVIE:SET_STATUS'?{status:request.status}:{})}; return legacy; });
 service = createAutomaticMovieService({readSnapshots:async inputs=>new Map(inputs.map(ref=>[siteMovieKey(ref),snapshot])),writeSnapshot,
  findLegacy:async()=>matches,patchLegacy,getLists:async()=>[],readMedia:async()=>new Map([['old',{state:'ready' as const,inLibrary:true,realWatched:true}]])});
});
describe('automatic groups with one exact legacy authority',()=> {
 it('shares old state and media without copying personal data into source choices',async()=>{
  const before = structuredClone(snapshot);
  expect(await read()).toMatchObject({status:'viewed',isFavorite:true,listIds:['local'],authority:{kind:'legacy',legacyRecordId:'old',via:'proven-identity'},group:{count:2},media:{realWatched:true},shared:{userNotes:'Private note'}});
  expect(snapshot).toEqual(before);expect(patchLegacy).not.toHaveBeenCalled();expect(writeSnapshot).not.toHaveBeenCalled();
  expect((await service.projectViews(views(),false))[1].shared).toBeUndefined();
 });
 it('requires both the displayed proof group and exact target and writes only the old record',async()=>{
  const before=structuredClone(snapshot); const view=await read();expect(sourceWriteExpectation(view)).toEqual({expectedGroupToken:view.group!.token,expectedSourceRecordId:'old'});
  for(const extra of [{expectedGroupToken:undefined},{expectedSourceRecordId:undefined},{expectedSourceRecordId:'other'}]) await expect(command(extra)).rejects.toThrow('变化');
  expect(await command()).toMatchObject({status:'want',authority:{legacyRecordId:'old'}});
  expect(patchLegacy).toHaveBeenCalledTimes(1);expect(patchLegacy.mock.calls[0][3]).toEqual([refs[0]]);expect(writeSnapshot).not.toHaveBeenCalled();expect(snapshot).toEqual(before);
 });
 it('guards all exact member refs so another old target cannot appear during the patch',async()=>{
  const extra={...refs[0],externalId:'second'}; snapshot!.members.push({ref:extra,state:null});
  await command();expect(patchLegacy.mock.calls[0][3]).toEqual([refs[0],extra]);
 });
 it.each(['duplicate','different-target','disappeared','new-proof','unlink'] as const)('rejects a stale displayed command after %s',async change=>{
  const view=await read();
  if(change==='duplicate')matches.set(siteMovieKey(refs[0]),null);
  if(change==='different-target')matches.set(siteMovieKey(refs[0]),{...legacy,id:'other'});
  if(change==='disappeared')matches.clear();
  if(change==='new-proof')snapshot!.members[0].state!.stateRevision=1;
  if(change==='unlink')snapshot=null;
  await expect(service.change({type:'SITE_MOVIE:SET_STATUS',ref:refs[1],status:'want',expectedBindingRevision:0,...sourceWriteExpectation(view)},initialLocalMovie(refs[1]))).rejects.toThrow('变化');
  expect(patchLegacy).not.toHaveBeenCalled();expect(writeSnapshot).not.toHaveBeenCalled();
 });
 it('makes the unique deleted target unavailable and only permits a validated explicit relation action',async()=>{
  matches.set(siteMovieKey(refs[0]),{...legacy,deletedAt:3});
  const view=await read();expect(view).toMatchObject({status:null,authority:{kind:'unavailable',legacyRecordId:'old'},group:{count:2}});
  await expect(command()).rejects.toThrow('删除');
  expect(await service.change({type:'SITE_MOVIE:UNBIND',ref:refs[1],expectedBindingRevision:0,...sourceWriteExpectation(view)},initialLocalMovie(refs[1]))).toBe('relation-validated');
  expect(patchLegacy).not.toHaveBeenCalled();
 });
 it('closes an ambiguous old bridge instead of choosing one target or sharing its state',async()=>{
  matches.set(siteMovieKey(refs[0]),null);
  expect(await read()).toMatchObject({authority:{kind:'local'},identityConflict:true});expect((await read()).group).toBeUndefined();
  const extra={...refs[0],externalId:'another'};snapshot!.members.push({ref:extra,state:null});matches.set(siteMovieKey(refs[0]),legacy);matches.set(siteMovieKey(extra),{...legacy,id:'another'});
  expect((await read()).group).toBeUndefined();
 });
 it('never projects manual relations or explicit unlinks through an automatic target',async()=>{
  const input=views();input[1].bindingRevision=1;
  expect((await service.projectViews(input))[1]).toEqual(input[1]);
 });
});
