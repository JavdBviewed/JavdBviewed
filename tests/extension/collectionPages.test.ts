import { describe, expect, it, vi } from 'vitest';
import { createSiteRegistry, javbusAdapter } from '../../apps/extension/src/features/siteSupport';
import { startCollectionPreview, readCollectionBatch } from '../../apps/extension/src/features/workMetadata/collectionPages';
const origin='https://www.javbus.com';const url=(n=1)=>`${origin}/member/&mdl=favor&mod=ce&sort=0${n===1?'':`&page=${n}`}`;
const registry=createSiteRegistry([{adapter:javbusAdapter,origins:[origin]}]);
const identity=(raw:string)=>registry.resolve(raw);
function page(n=1,last=3){const document=new DOMParser().parseFromString(`<div id="waterfall"><div class="item"><a class="movie-box" href="/ABC-${n}"><div class="photo-info"><date>ABC-${n}</date></div></a></div></div>${n<last?`<a id="next" href="${url(n+1)}">Next</a>`:''}`,'text/html');return registry.parse({url:url(n),document,pageInstanceId:String(n)});}
describe('explicit collection continuation previews',()=>{
 it('reads next links without writes and preserves exact unique movie identities',async()=>{
  const state=startCollectionPreview(page(),url(),identity);const calls:string[]=[];
  const result=await readCollectionBatch(state,{resolve:identity,readPage:async target=>{calls.push(target);return page(Number(new URL(target).pathname.match(/page=(\d+)/)?.[1]));},isActive:()=>true});
  expect(calls).toEqual([url(2),url(3)]);expect(result.movies).toHaveLength(3);expect(result.nextUrl).toBeUndefined();expect(result.visited).toHaveLength(3);
 });
 it('limits each preview to ten pages and continues from the exact next URL',async()=>{
  const start=startCollectionPreview(page(1,12),url(),identity);const readPage=async(target:string)=>page(Number(target.match(/page=(\d+)/)?.[1]||1),12);
  const first=await readCollectionBatch(start,{resolve:identity,readPage,isActive:()=>true});expect(first.movies).toHaveLength(10);expect(first.nextUrl).toBe(url(11));
  const second=await readCollectionBatch({...first,movies:[],batchPages:0},{resolve:identity,readPage,isActive:()=>true});expect(second.movies).toHaveLength(2);expect(second.nextUrl).toBeUndefined();expect(second.visited).toHaveLength(12);
 });
 it('retains successful pages and the failed page for an explicit retry',async()=>{
  const start=startCollectionPreview(page(),url(),identity);
  const result=await readCollectionBatch(start,{resolve:identity,readPage:async()=>{throw Error('private response');},isActive:()=>true});
  expect(result.movies).toHaveLength(1);expect(result.nextUrl).toBe(url(2));expect(result.notice).toContain('读取失败');expect(result.notice).not.toContain('private');
 });
 it('rejects action parameters, foreign origins, changed collections and pagination loops',async()=>{
  for(const next of ['https://evil.example/member/&mdl=favor&mod=ce',url(2)+'&token=secret',url(2).replace('sort=0','sort=1'),url()]){
   const p=page();p.bindings.nextPage?.setAttribute('href',next);
   expect(()=>startCollectionPreview(p,url(),identity)).toThrow();
  }
 });
 it('does not accept a late fetched page after cancellation or replace failure with an empty snapshot',async()=>{
  let active=true;const start=startCollectionPreview(page(),url(),identity);
  const result=await readCollectionBatch(start,{resolve:identity,readPage:async()=>{active=false;return page(2);},isActive:()=>active});expect(result.movies).toHaveLength(1);expect(result.nextUrl).toBe(url(2));
 });
});
it('revalidates the registry after pacing and accepts no request after cancellation', async () => {
  let active = true; let registered = true; const readPage = vi.fn(async () => page(2));
  const start = startCollectionPreview(page(), url(), identity);
  const cancelled = await readCollectionBatch(start, { resolve: identity, readPage, isActive: () => active, waitForPage: async () => { active = false; } });
  expect(readPage).not.toHaveBeenCalled(); expect(cancelled.movies).toHaveLength(1);
  const changed = await readCollectionBatch(start, { resolve: raw => { if (!registered) throw Error('Settings changed'); return identity(raw); }, readPage, isActive: () => true, waitForPage: async () => { registered = false; } });
  expect(readPage).not.toHaveBeenCalled(); expect(changed.nextUrl).toBe(url(2));
});
it('rejects empty pages, mismatched exact references and overlarge pages without discarding previous pages', async () => {
  const start = startCollectionPreview(page(), url(), identity);
  for (const change of [(p: any) => { p.snapshot.movies = []; }, (p: any) => { p.snapshot.movies[0].ref.externalId = 'WRONG-1'; }, (p: any) => { p.snapshot.movies = Array(201).fill(p.snapshot.movies[0]); }]) {
    const next = page(2); change(next);
    const result = await readCollectionBatch(start, { resolve: identity, readPage: async () => next, isActive: () => true });
    expect(result.movies).toHaveLength(1); expect(result.nextUrl).toBe(url(2)); expect(result.visited).toHaveLength(1);
  }
});
it('deduplicates exact references and accepts 200 cards while bounding continuous pages before another request', async () => {
  const initial = page(); if (initial.snapshot.kind === 'unsupported') throw Error('Fixture');
  initial.snapshot.movies = Array(200).fill(initial.snapshot.movies[0]);
  const start = startCollectionPreview(initial, url(), identity); expect(start.movies).toHaveLength(1);
  const readPage = vi.fn(async () => page(2));
  const result = await readCollectionBatch({ ...start, visited: Array(1000).fill(url()) }, { resolve: identity, readPage, isActive: () => true });
  expect(readPage).not.toHaveBeenCalled(); expect(result.movies).toHaveLength(1); expect(result.notice).toContain('上限');
});
it('rejects duplicate, malformed and credentialed pagination parameters', () => {
  for (const bad of [url(2) + '&page=3', url(2) + '&action=delete', url(2).replace('page=2', 'page=0'), url(2) + '?token=private', url(2) + '#part', url(2).replace('https://', 'https://user:pass@')]) {
    const p = page(); p.bindings.nextPage?.setAttribute('href', bad);
    expect(() => startCollectionPreview(p, url(), identity)).toThrow();
  }
});
