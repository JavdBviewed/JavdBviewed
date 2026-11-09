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
