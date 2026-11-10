import { expect, it } from 'vitest';
import { sourceBackupFixture } from '../fixtures/sourceLibraryBackup';
import { validateSourceLibraryBackup } from '../../apps/extension/src/features/workMetadata/sourceLibraryBackup';
import { parseSiteMovieRequest, sourceWriteExpectation } from '../../apps/extension/src/shared/protocols/siteMovie';
it('round-trips explicit unset status and negative per-list choices only in backup format 4',()=>{
 const backup={...sourceBackupFixture(),version:4,sourceSubscriptions:[],sourceWorks:[]};
 Object.assign(backup.movieStates[0],{status:'untracked',statusChoice:'untracked',stateRevision:2,isFavorite:false,listIds:['kept'],listChoices:{kept:true,removed:false}});
 expect(validateSourceLibraryBackup(backup)).toEqual(backup);
 for(const version of [1,2,3])expect(()=>validateSourceLibraryBackup({...backup,version})).toThrow();
 expect(()=>validateSourceLibraryBackup({...backup,movieStates:[{...backup.movieStates[0],listChoices:{kept:false}}]})).toThrow();
 expect(()=>validateSourceLibraryBackup({...backup,movieStates:[{...backup.movieStates[0],statusChoice:'viewed'}]})).toThrow();
});
it('carries an exact group token through the shared write helper and rejects malformed expectations',()=>{
 const ref={siteId:'javbus',kind:'movie' as const,externalId:'ABC-001'};const token='a'.repeat(64);
 const expectation=sourceWriteExpectation({ref,status:'viewed',bindingRevision:0,updatedAt:1,authority:{kind:'local'},group:{token,count:2,conflicts:{status:false,favorite:false,lists:[]}}});
 expect(expectation).toEqual({expectedGroupToken:token});
 expect(parseSiteMovieRequest({type:'SITE_MOVIE:SET_STATUS',ref,status:'want',expectedBindingRevision:0,...expectation})).toMatchObject(expectation);
 for(const invalid of ['',token+'a','G'.repeat(64),1])expect(()=>parseSiteMovieRequest({type:'SITE_MOVIE:SET_STATUS',ref,status:'want',expectedBindingRevision:0,expectedGroupToken:invalid})).toThrow();
});
