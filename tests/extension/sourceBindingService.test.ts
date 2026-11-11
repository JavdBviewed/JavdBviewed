import {beforeEach,expect,it,vi} from 'vitest';
import {createLocalMovieService} from '../../apps/extension/src/features/workMetadata/localMovieService';
import {initialLocalMovie} from '../../apps/extension/src/features/workMetadata/automaticMovieState';
import {parseSiteMovieRequest,siteMovieKey,type SiteMovieRecord,type SiteMovieRef} from '../../apps/extension/src/shared/protocols/siteMovie';
import {validateSourceLibraryBackup} from '../../apps/extension/src/features/workMetadata/sourceLibraryBackup';
const source:SiteMovieRef={siteId:'javbus',kind:'movie',externalId:'ABC-001'},target={...source,siteId:'missav'};
let rows:Map<string,SiteMovieRecord>;let service:ReturnType<typeof createLocalMovieService>;
beforeEach(()=>{rows=new Map([source,target].map(ref=>[siteMovieKey(ref),{...initialLocalMovie(ref),status:'viewed',isFavorite:true}]));
 service=createLocalMovieService({read:async ref=>rows.get(siteMovieKey(ref)),readMany:async refs=>refs.map(ref=>rows.get(siteMovieKey(ref))),update:async(ref,mutate)=>{const row=mutate(rows.get(siteMovieKey(ref)));rows.set(row.key,row);return row;},sourceExists:async()=>false,getLegacy:async()=>undefined,getLegacyMany:async()=>[],searchLegacy:async()=>[],getLists:async()=>[],readMedia:async()=>new Map(),setLegacyStatus:vi.fn(),setLegacyFavorite:vi.fn(),setLegacyList:vi.fn()});});
const bind=(extra={})=>service.execute(parseSiteMovieRequest({type:'SITE_MOVIE:BIND_SOURCE',ref:source,targetRef:target,expectedTargetBindingRevision:0,expectedBindingRevision:0,...extra}));
it('persists only the fixed target and relation revision while retaining original choices',async()=>{
 const before=structuredClone(rows.get(siteMovieKey(source))!);await bind();
 const {updatedAt,...choices}=before;expect(rows.get(siteMovieKey(source))).toMatchObject({...choices,bindingRevision:1,sourceTarget:target});
 expect(rows.get(siteMovieKey(target))?.bindingRevision).toBe(0);
 await service.execute({type:'SITE_MOVIE:UNBIND',ref:source,expectedBindingRevision:1});
 expect(rows.get(siteMovieKey(source))?.sourceTarget).toBeUndefined();expect(rows.get(siteMovieKey(source))?.status).toBe('viewed');
});
it.each(['missing','rebound','legacy','revision'] as const)('rejects a stale target after %s without changing source choices',async condition=>{
 const before=structuredClone(rows.get(siteMovieKey(source))!);const old=rows.get(siteMovieKey(target))!;
 if(condition==='missing')rows.delete(old.key);
 if(condition==='rebound')rows.set(old.key,{...old,bindingRevision:1,sourceTarget:source});
 if(condition==='legacy')rows.set(old.key,{...old,bindingRevision:1,legacyRecordId:'old'});
 if(condition==='revision')rows.set(old.key,{...old,bindingRevision:1});
 await expect(bind()).rejects.toThrow();expect(rows.get(before.key)).toEqual(before);
});
it('can explicitly return to its own stable seed without following the current target',async()=>{
 await bind();await bind({targetRef:source,expectedBindingRevision:1,expectedTargetBindingRevision:1});
 expect(rows.get(siteMovieKey(source))).toMatchObject({sourceTarget:source,bindingRevision:2,status:'viewed'});
});
it('validates exact source target shapes and independent revision fences',()=>{
 for(const extra of [{targetRef:'ABC-001'},{targetRef:{...target,extra:1}},{expectedTargetBindingRevision:-1},{expectedTargetBindingRevision:0.5},{expectedTargetBindingRevision:undefined}])expect(()=>parseSiteMovieRequest({type:'SITE_MOVIE:BIND_SOURCE',ref:source,targetRef:target,expectedTargetBindingRevision:0,expectedBindingRevision:0,...extra})).toThrow();
});
it('roundtrips fixed targets only in backup format5 and rejects dual authority',()=>{
 const row={...initialLocalMovie(source),sourceTarget:target,bindingRevision:1};const backup={format:'javdb-source-library',version:5,exportedAt:1,movieStates:[row],sourceHeads:[],sourceObservations:[],sourceSubscriptions:[],sourceWorks:[]};
 expect(validateSourceLibraryBackup(backup).movieStates[0]).toEqual(row);
 for(const version of [2,3,4])expect(()=>validateSourceLibraryBackup({...backup,version})).toThrow();
 for(const state of [{...row,legacyRecordId:'old'},{...row,bindingRevision:0},{...row,sourceTarget:{...target,kind:'actor'}}])expect(()=>validateSourceLibraryBackup({...backup,movieStates:[state]})).toThrow();
});
