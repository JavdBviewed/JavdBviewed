/** @file siteDetailMetadata.test.ts @description 双站详情日期/时长/来源实体的共同输出 @module tests/dom */
import { describe, it, expect } from 'vitest';
import { createSiteRegistry, javdbAdapter, javbusAdapter } from '../../apps/extension/src/features/siteSupport';
const registry=createSiteRegistry([{adapter:javbusAdapter,origins:['https://bus.example']},{adapter:javdbAdapter,origins:['https://db.example']}]);
const bus=(rows:string)=>`<div class="container"><h3>ABC-001 Title</h3><div class="movie"><div class="info"><p><span class="header">ID:</span> ABC-001</p>${rows}</div></div></div>`;
const db=(rows:string)=>`<h2 class="title is-4"><strong>ABC-001</strong><span class="current-title">Title</span></h2><div class="movie-panel-info">${rows}</div>`;
function parse(html:string,url:string){document.body.innerHTML=html;const page=registry.parse({url,document,pageInstanceId:'meta'});if(page.snapshot.kind!=='detail')throw new Error('Expected detail');return page.snapshot.movies[0];}
describe('explicit detail metadata',()=>{
 it('reads all JavBus actor boxes and deduplicates the image and text links',()=>{
  const movie=parse(bus('<div class="star-box"><a href="/star/a"><img title="Actor A"></a><a href="/star/a">Actor A</a></div><div class="star-box"><a href="/star/b">Actor B</a></div>'),'https://bus.example/ABC-001');
  expect(movie.actors?.value.map(item=>item.ref.externalId)).toEqual(['a','b']);
 });
 it('reads JavBus category links from the following value row only',()=>{
  const movie=parse(bus('<p class="header">類別:</p><p><span class="genre"><a href="/genre/4m">Category</a></span></p><p class="header">其他:</p><p><a href="/genre/9x">Unrelated</a></p>'),'https://bus.example/ABC-001');
  expect(movie.genres?.value.map(item=>item.ref.externalId)).toEqual(['4m']);
 });
 it('keeps JavDB query tag groups distinct and recognizes the observed maker filter',()=>{
  const movie=parse(db('<div class="panel-block"><strong>Maker:</strong><span class="value"><a href="/makers/opaque?f=download">Studio</a></span></div><div class="panel-block"><strong>Tags:</strong><span class="value"><a href="/tags?c2=14">Category A</a><a href="/tags?c4=14">Category B</a></span></div>'),'https://db.example/v/opaque');
  expect(movie.makers?.value[0].ref.externalId).toBe('opaque');
  expect(movie.genres?.value.map(item=>item.ref.externalId)).toEqual(['["c2","14"]','["c4","14"]']);
 });
 it.each(['/makers/opaque?token=secret','/makers/opaque?f=download&f=download','/tags?c2=14&c4=15','/tags?c9=14','/tags/14','/tags?c2=14#anchor'])('does not accept unverified or ambiguous entity URLs: %s',url=>{
  const movie=parse(db(`<div class="panel-block"><strong>Maker:</strong><span class="value"><a href="${url}">Name</a></span></div><div class="panel-block"><strong>Tags:</strong><span class="value"><a href="${url}">Name</a></span></div>`),'https://db.example/v/opaque');
  expect(movie.makers).toBeUndefined();expect(movie.genres).toBeUndefined();
 });

 it('extracts JavBus fields and stable site entity refs without changing the movie ID',()=>{
  const movie=parse(bus('<p><span class="header">發行日期:</span> 2024-02-29</p><p><span class="header">長度:</span> 120分鐘</p><p><span class="header">製作商:</span><a href="/studio/abc">Studio</a></p><p><span class="header">導演:</span><a href="/director/abc">Director</a></p><p><span class="header">系列:</span><a href="/series/abc">Series</a></p><p><span class="header">類別:</span><span><a href="/genre/4m">Category</a></span></p><div class="star-box"><a href="/star/abc">Actor</a></div>'),'https://bus.example/ABC-001');
  expect(movie.releaseDate).toEqual({value:'2024-02-29',coverage:'complete'});expect(movie.durationMinutes).toEqual({value:120,coverage:'complete'});
  expect(movie.makers?.value).toEqual([{ref:{siteId:'javbus',kind:'maker',externalId:'abc'},name:'Studio',url:'https://bus.example/studio/abc'}]);
  expect(movie.actors?.value[0].ref).toEqual({siteId:'javbus',kind:'actor',externalId:'abc'});expect(movie.directors?.value[0].ref.kind).toBe('director');expect(movie.series?.value[0].ref.kind).toBe('series');expect(movie.genres?.value[0].ref.externalId).toBe('4m');
  expect(movie.ref.externalId).toBe('ABC-001');
 });
 it('extracts the real JavDB English labels and keeps its opaque IDs',()=>{
  const row=(label:string,value:string)=>`<div class="panel-block"><strong>${label}</strong><span class="value">${value}</span></div>`;
  const movie=parse(db(row('Released Date:','2024-02-29')+row('Duration:','120 minute(s)')+row('Maker:','<a href="/makers/opaque">Studio</a>')+row('Actor(s):','<a href="/actors/opaque">Actor</a>')+row('Tags:','<a href="/tags?c2=14">Category</a>')),'https://db.example/v/ExactOpaque');
  expect(movie.releaseDate?.value).toBe('2024-02-29');expect(movie.durationMinutes?.value).toBe(120);expect(movie.makers?.value[0].ref).toEqual({siteId:'javdb',kind:'maker',externalId:'opaque'});expect(movie.actors?.value[0].ref.kind).toBe('actor');expect(movie.genres?.value[0].ref.kind).toBe('genre');expect(movie.ref.externalId).toBe('ExactOpaque');
 });
 it.each(['2023-02-29','2024-13-01','2024-04-31','2024-02','unknown'])('omits invalid/incomplete calendar value %s',date=>{
  const movie=parse(bus(`<p><span class="header">發行日期:</span>${date}</p>`),'https://bus.example/ABC-001');expect(movie.releaseDate).toBeUndefined();
 });
 it.each(['120','120 seconds','-1分鐘','0分鐘','1h 30m','120分鐘 bonus 3'])('does not invent minutes from %s',duration=>{
  const movie=parse(bus(`<p><span class="header">長度:</span>${duration}</p>`),'https://bus.example/ABC-001');expect(movie.durationMinutes).toBeUndefined();
 });
 it('does not fabricate an entity ID from a name or a wrong/cross-origin route',()=>{
  const movie=parse(bus('<p><span class="header">製作商:</span><a href="https://other.example/studio/abc">Other</a><a href="/star/abc">Wrong</a><span>Name only</span></p>'),'https://bus.example/ABC-001');expect(movie.makers).toBeUndefined();
 });
 it('deduplicates identical refs but refuses conflicting names for the same ref',()=>{
  const movie=parse(bus('<p><span class="header">製作商:</span><a href="/studio/abc">Studio</a><a href="/studio/abc">Studio</a></p><div class="star-box"><a href="/star/abc">Actor A</a><a href="/star/abc">Actor B</a></div>'),'https://bus.example/ABC-001');expect(movie.makers?.value).toHaveLength(1);expect(movie.actors).toBeUndefined();
 });
});
