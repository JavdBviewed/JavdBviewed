/** @file siteMovieSender.test.ts @description 状态消息的页面身份边界 @module tests/extension */
import { describe, expect, it } from 'vitest';
import { isSiteMovieSenderAllowed } from '../../apps/extension/src/apps/background/siteMovieMessageRouter';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
const ref = { siteId: 'javbus', kind: 'movie' as const, externalId: 'ABC-001' };
const url = 'https://www.javbus.com/ABC-001';
const sender = () => ({ id: chrome.runtime.id, url, origin: 'https://www.javbus.com', frameId: 0, tab: { id: 4 } } as chrome.runtime.MessageSender);
describe('site movie sender', () => {
  it('accepts the registered actual detail and an owned extension page', () => {
    expect(isSiteMovieSenderAllowed(sender(), ref, DEFAULT_SETTINGS, url)).toBe(true);
    expect(isSiteMovieSenderAllowed({ id: chrome.runtime.id, url: chrome.runtime.getURL('dashboard/dashboard.html') }, ref, DEFAULT_SETTINGS)).toBe(true);
  });
  it.each([
    { id: 'another-extension' }, { frameId: 2 }, { origin: 'https://evil.invalid' },
    { url: 'https://www.javbus.com.evil.invalid/ABC-001' }, { url: 'https://www.javbus.com/XYZ-002' },
    { url: 'https://www.javbus.com/forum/' },
  ])('rejects mismatched sender %j', change => {
    expect(isSiteMovieSenderAllowed({ ...sender(), ...change }, ref, DEFAULT_SETTINGS, url)).toBe(false);
  });
  it('rejects a stale tab URL and a different claimed site', () => {
    expect(isSiteMovieSenderAllowed(sender(), ref, DEFAULT_SETTINGS, 'https://www.javbus.com/XYZ-002')).toBe(false);
    expect(isSiteMovieSenderAllowed(sender(), { ...ref, siteId: 'missav' }, DEFAULT_SETTINGS, url)).toBe(false);
  });
});
it.each(['/', '/page/2', '/star/example', '/member/&mdl=favor&mod=ce&sort=0'])('accepts a registered top-frame card page %s', pathname => {
  const cardUrl = new URL(pathname, url).href;
  expect(isSiteMovieSenderAllowed({ ...sender(), url: cardUrl }, ref, DEFAULT_SETTINGS, cardUrl)).toBe(true);
  expect(isSiteMovieSenderAllowed({ ...sender(), url: cardUrl }, { ...ref, siteId: 'missav' }, DEFAULT_SETTINGS, cardUrl)).toBe(false);
});
it('refuses an obsolete query route even when its pathname is unchanged', () => {
  const cardUrl = 'https://www.javbus.com/member/?mdl=favor&mod=ce&sort=0';
  expect(isSiteMovieSenderAllowed({ ...sender(), url: cardUrl }, ref, DEFAULT_SETTINGS, cardUrl.replace('sort=0', 'sort=1'))).toBe(false);
});
