import { expect, it } from 'vitest';
import { querySiteMovieFavorites } from '../../apps/extension/src/features/workMetadata/siteMovieFavorites';
import { querySiteMovieList } from '../../apps/extension/src/features/workMetadata/siteMovieLists';
import { siteMovieKey, type SiteMovieRecord, type SiteMovieView } from '../../apps/extension/src/shared/protocols/siteMovie';
const ref={siteId:'synthetic',kind:'movie' as const,externalId:'A'};
const row:SiteMovieRecord={key:siteMovieKey(ref),ref,schemaVersion:1,status:'untracked',bindingRevision:0,updatedAt:0};
const view:SiteMovieView={ref,status:'viewed',isFavorite:true,listIds:['one'],bindingRevision:0,updatedAt:1,authority:{kind:'local'},group:{token:'a'.repeat(64),count:2,conflicts:{status:false,favorite:false,lists:[]}}};
const deps={scan:async()=>({records:[row],hasMore:false}),getLegacyMany:async()=>[],projectAutomatic:async()=>new Map([[row.key,view]]),getList:async()=>({id:'one',name:'one',type:'local' as const,source:'local' as const,createdAt:1,updatedAt:1}),legacyPage:async()=>({items:[],hasMore:false})};
it('filters by effective group favorites and lists before emitting cursor pages',async()=>{
 const favorites=await querySiteMovieFavorites({type:'SITE_MOVIE:QUERY_FAVORITES',limit:25},deps);
 expect(favorites.items).toHaveLength(1);expect(favorites.items[0]).toMatchObject({status:'viewed',group:view.group});
 const lists=await querySiteMovieList({type:'SITE_LIST:QUERY',listId:'one',limit:25},deps);
 expect(lists.items).toHaveLength(1);expect(lists.items[0]).toMatchObject({status:'viewed',group:view.group});
});
it('keeps conflicting choices visible and does not silently favor a positive vote',async()=>{
 const conflict:SiteMovieView={...view,status:null,isFavorite:null,listIds:[],group:{token:'a'.repeat(64),count:2,conflicts:{status:true,favorite:true,lists:['one']}}};
 const changed={...deps,projectAutomatic:async()=>new Map([[row.key,conflict]])};
 expect((await querySiteMovieFavorites({type:'SITE_MOVIE:QUERY_FAVORITES',limit:25},changed)).items[0]).toMatchObject({status:null,group:conflict.group});
 expect((await querySiteMovieList({type:'SITE_LIST:QUERY',listId:'one',limit:25},changed)).items[0]).toMatchObject({status:null,group:conflict.group});
 const removed={...deps,projectAutomatic:async()=>new Map([[row.key,{...view,isFavorite:false,listIds:[]}]])};
 expect((await querySiteMovieFavorites({type:'SITE_MOVIE:QUERY_FAVORITES',limit:25},removed)).items).toHaveLength(0);
 expect((await querySiteMovieList({type:'SITE_LIST:QUERY',listId:'one',limit:25},removed)).items).toHaveLength(0);
});
it('carries the automatic legacy target in favorites and avoids duplicate legacy list entries',async()=>{
 const bridged:SiteMovieView={...view,authority:{kind:'legacy',legacyRecordId:'old',via:'proven-identity'}};
 const changed={...deps,projectAutomatic:async()=>new Map([[row.key,bridged]])};
 expect((await querySiteMovieFavorites({type:'SITE_MOVIE:QUERY_FAVORITES',limit:25},changed)).items[0]).toMatchObject({authority:'legacy',group:bridged.group,expectedSourceRecordId:'old'});
 expect((await querySiteMovieList({type:'SITE_LIST:QUERY',listId:'one',limit:25},changed)).items).toHaveLength(0);
});
it('does not show retained local favorite or list state behind an unavailable automatic target',async()=>{
 const unavailable:SiteMovieView={...view,status:null,isFavorite:null,listIds:null,authority:{kind:'unavailable',legacyRecordId:'old',via:'proven-identity'}};
 const changed={...deps,scan:async()=>({records:[{...row,isFavorite:true,listIds:['one']}],hasMore:false}),projectAutomatic:async()=>new Map([[row.key,unavailable]])};
 expect((await querySiteMovieFavorites({type:'SITE_MOVIE:QUERY_FAVORITES',limit:25},changed)).items).toHaveLength(0);
 expect((await querySiteMovieList({type:'SITE_LIST:QUERY',listId:'one',limit:25},changed)).items).toHaveLength(0);
});
