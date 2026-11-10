/** @file sourceMovieSender.test.ts @description 来源页面与影片URL双向校验 @module tests/extension */
import { beforeEach, expect, it } from 'vitest';
import { isSourceMovieSenderAllowed } from '../../apps/extension/src/apps/background/sourceMovieMessageRouter';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
import type { SourceMovieInput } from '../../apps/extension/src/shared/protocols/sourceMovie';
const input: SourceMovieInput = { ref: {siteId:'javbus',kind:'movie',externalId:'ABC-001'},sourceUrl:'https://www.javbus.com/ABC-001',localeHint:'und',fields:{} };
let sender: chrome.runtime.MessageSender;
beforeEach(() => { sender = { id: chrome.runtime.id, url:'https://www.javbus.com/',origin:'https://www.javbus.com',frameId:0,tab:{id:7} } as chrome.runtime.MessageSender; });
it('accepts a current registered list and an accurately matching detail', () => {
  expect(isSourceMovieSenderAllowed(sender,[input],DEFAULT_SETTINGS,sender.url)).toBe(true);
  expect(isSourceMovieSenderAllowed({...sender,url:input.sourceUrl},[input],DEFAULT_SETTINGS,input.sourceUrl)).toBe(true);
});
it.each([
  {...input,sourceUrl:'https://unregistered.invalid/ABC-001'},
  {...input,sourceUrl:'https://www.javbus.com/XYZ-002'},
  {...input,sourceUrl:'https://www.javbus.com/forum/'},
  {...input,ref:{...input.ref,siteId:'missav'}},
])('rejects the whole batch when one source URL is forged', bad => {
  expect(isSourceMovieSenderAllowed(sender,[input,bad],DEFAULT_SETTINGS,sender.url)).toBe(false);
});
it('refuses subframes, old tabs and extension-page capture claims', () => {
  expect(isSourceMovieSenderAllowed({...sender,frameId:1},[input],DEFAULT_SETTINGS,sender.url)).toBe(false);
  expect(isSourceMovieSenderAllowed(sender,[input],DEFAULT_SETTINGS,'https://www.javbus.com/page/2')).toBe(false);
  const own=chrome.runtime.getURL('popup/popup.html');
  expect(isSourceMovieSenderAllowed({...sender,url:own},[input],DEFAULT_SETTINGS,own)).toBe(false);
});
it('does not accept complete detail coverage from a list page', () => {
  const complete = {...input,fields:{title:{value:'Complete title',coverage:'complete' as const}}};
  expect(isSourceMovieSenderAllowed(sender,[complete],DEFAULT_SETTINGS,sender.url)).toBe(false);
  expect(isSourceMovieSenderAllowed({...sender,url:input.sourceUrl},[complete],DEFAULT_SETTINGS,input.sourceUrl)).toBe(true);
});
it('validates entity URL identity against registered per-site routes',()=>{
 const item={...input,fields:{makers:{value:[{ref:{siteId:'javbus',kind:'maker' as const,externalId:'studio1'},name:'Studio',url:'https://www.javbus.com/studio/studio1'}],coverage:'partial' as const}}};
 expect(isSourceMovieSenderAllowed(sender,[item],DEFAULT_SETTINGS,sender.url)).toBe(true);
 item.fields.makers.value[0].url='https://www.javbus.com/star/studio1';
 expect(isSourceMovieSenderAllowed(sender,[item],DEFAULT_SETTINGS,sender.url)).toBe(false);
});

it('accepts only the registered JavDB query identity without discarding unknown parameters',()=>{
 const item: SourceMovieInput={ref:{siteId:'javdb',kind:'movie',externalId:'opaque'},sourceUrl:'https://javdb.com/v/opaque',localeHint:'und',fields:{genres:{value:[{ref:{siteId:'javdb',kind:'genre',externalId:'["c2","14"]'},name:'Category',url:'https://javdb.com/tags?c2=14'}],coverage:'partial'}}};
 const tab={...sender,url:item.sourceUrl,origin:'https://javdb.com'};
 expect(isSourceMovieSenderAllowed(tab,[item],DEFAULT_SETTINGS,item.sourceUrl)).toBe(true);
 const values=item.fields.genres!.value as import('../../apps/extension/src/shared/protocols/sourceMovie').SourceEntity[];
 values[0].url+='&token=secret';
 expect(isSourceMovieSenderAllowed(tab,[item],DEFAULT_SETTINGS,item.sourceUrl)).toBe(false);
 values[0].url='https://javdb.com/tags?c4=14';
 expect(isSourceMovieSenderAllowed(tab,[item],DEFAULT_SETTINGS,item.sourceUrl)).toBe(false);
});
it('uses the same source admission contract for MissAV routes and exact actor namespaces', () => {
 const item: SourceMovieInput = { ref: { siteId: 'missav', kind: 'movie', externalId: 'abc-001-uncensored-leak' }, sourceUrl: 'https://missav.ws/dm75/cn/abc-001-uncensored-leak', localeHint: 'zh-Hans', fields: { title: { value: 'Synthetic', coverage: 'complete' }, actors: { value: [{ ref: { siteId: 'missav', kind: 'actor', externalId: 'actresses/actor-a' }, name: 'Synthetic actor', url: 'https://missav.ws/dm31/cn/actresses/actor-a' }], coverage: 'partial' } } };
 const tab = { ...sender, url: item.sourceUrl, origin: 'https://missav.ws' };
 expect(isSourceMovieSenderAllowed(tab, [item], DEFAULT_SETTINGS, item.sourceUrl)).toBe(true);
 expect(isSourceMovieSenderAllowed({ ...tab, url: 'https://missav.ws/dm247/cn' }, [item], DEFAULT_SETTINGS, 'https://missav.ws/dm247/cn')).toBe(false);
 expect(isSourceMovieSenderAllowed(tab, [{ ...item, ref: { ...item.ref, externalId: 'abc-001' } }], DEFAULT_SETTINGS, item.sourceUrl)).toBe(false);
 const actor = (item.fields.actors!.value as import('../../apps/extension/src/shared/protocols/sourceMovie').SourceEntity[])[0];
 actor.url = 'https://missav.ws/cn/actors/actor-a';
 expect(isSourceMovieSenderAllowed(tab, [item], DEFAULT_SETTINGS, item.sourceUrl)).toBe(false);
});

it('rejects identity observations from partial list pages even without a complete field claim',()=>{
 const identity={scheme:'av-catalog',code:null,facts:[]};
 expect(isSourceMovieSenderAllowed(sender,[{...input,identity}],DEFAULT_SETTINGS,sender.url)).toBe(false);
 expect(isSourceMovieSenderAllowed({...sender,url:input.sourceUrl},[{...input,identity}],DEFAULT_SETTINGS,input.sourceUrl)).toBe(true);
});
