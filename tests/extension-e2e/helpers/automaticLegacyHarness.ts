/** 仅浏览器测试装配：注入合成profile，其他服务/IDB/旧库patch使用产品实现。 */
import { createAutomaticMovieService } from '../../../apps/extension/src/features/workMetadata/automaticMovieService';
import { createLocalMovieService } from '../../../apps/extension/src/features/workMetadata/localMovieService';
import { readProvenSourceMembers } from '../../../apps/extension/src/features/workMetadata/provenSourceMembers';
import { readAutomaticMovieSnapshots, writeAutomaticMovieSnapshot } from '../../../apps/extension/src/platform/storage/automaticMovieStateStore';
import { withSourceMovieRelationWrite } from '../../../apps/extension/src/platform/storage/sourceMovieRelationLock';
import { readSiteMovie, readSiteMovies, updateSiteMovie } from '../../../apps/extension/src/platform/storage/siteMovieStore';
import { findSourceLegacy, patchSourceLegacy } from '../../../apps/extension/src/apps/background/exactSourceLegacy';
import { readSiteMovieMedia } from '../../../apps/extension/src/apps/background/siteMovieMediaReader';
import { viewedGet, viewedGetMany, viewedPatchStatus, viewedPatchFavorite, viewedPatchListIds, listsGetAll } from '../../../apps/extension/src/platform/storage/indexedDb';
import { openMultisiteDatabase } from '../../../apps/extension/src/platform/storage/multisiteDatabase';
import { advanceSourceMovie } from '../../../apps/extension/src/features/workMetadata/sourceMovieModel';
import { initialLocalMovie } from '../../../apps/extension/src/features/workMetadata/automaticMovieState';
import type { SourceMovieInput } from '../../../apps/extension/src/shared/protocols/sourceMovie';
import type { SiteMovieRef } from '../../../apps/extension/src/shared/protocols/siteMovie';
const resolve: Parameters<typeof readAutomaticMovieSnapshots>[1] = (head,reader) => readProvenSourceMembers(head,reader,row=>row.identity?.facts.find(f=>f.name==='fixture.edition')?.value);
const automatic=createAutomaticMovieService({readSnapshots:refs=>readAutomaticMovieSnapshots(refs,resolve),writeSnapshot:(ref,mutate)=>writeAutomaticMovieSnapshot(ref,resolve,mutate),findLegacy:findSourceLegacy,patchLegacy:patchSourceLegacy,getLists:listsGetAll,readMedia:readSiteMovieMedia});
export const service=createLocalMovieService({projectAutomatic:automatic.projectViews,changeAutomatic:automatic.change,withRelationWrite:withSourceMovieRelationWrite,
 findSourceLegacy,patchSourceLegacy,getLists:listsGetAll,readMedia:readSiteMovieMedia,read:readSiteMovie,readMany:readSiteMovies,update:updateSiteMovie,
 getLegacy:viewedGet,getLegacyMany:viewedGetMany,setLegacyStatus:viewedPatchStatus,setLegacyFavorite:viewedPatchFavorite,searchLegacy:async()=>[],
 setLegacyList:async(id,listId,included)=>{const result=await viewedPatchListIds(id,listId,included?'add':'remove',{requireLocalList:true});if(!result.record)throw new Error('Missing record');return result.record;}});
export const refs: SiteMovieRef[]=[{siteId:'javdb',kind:'movie',externalId:'AbC123'},{siteId:'javbus',kind:'movie',externalId:'ABC-001'},{siteId:'javdb',kind:'movie',externalId:'Second'}];
export async function seed() {
 const db=await openMultisiteDatabase(); const tx=db.transaction(['sourceHeads','sourceObservations','movieStates'],'readwrite');
 for(const ref of refs){
  const input:SourceMovieInput={ref,sourceUrl:ref.siteId==='javdb'?`https://javdb.com/v/${ref.externalId}`:`https://www.javbus.com/${ref.externalId}`,localeHint:'und',fields:{code:{value:'ABC-001',coverage:'complete'}},identity:{scheme:'av-catalog',code:'ABC-001',facts:[{name:'fixture.edition',value:'catalog-censored'}]}};
  const head=advanceSourceMovie(undefined,input,1)!;
  await tx.objectStore('sourceHeads').put(head);await tx.objectStore('sourceObservations').put({key:[head.key,1],headKey:head.key,revision:1,observedAt:1,input});
  await tx.objectStore('movieStates').put({...initialLocalMovie(ref),status:'browsed'});
 }
 await tx.done;
}
export async function states(){return (await openMultisiteDatabase()).getAll('movieStates');}
