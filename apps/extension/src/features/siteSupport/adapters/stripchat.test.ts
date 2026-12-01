/**
 * @file stripchat.test.ts
 * @description StripChat 站点登记与主机族判定（纯逻辑，无 DOM）
 * @module features/siteSupport/adapters
 */
import { describe, expect, it } from 'vitest';
import { STRIPCHAT_FOLLOWS_URL, STRIPCHAT_SITE_ID, isStripchatFollowsPageUrl, isStripchatHost, isStripchatPageUrl } from './stripchat';
import { REGISTERED_SITE_IDS, SITE_DATA_KINDS, adapterDataKinds, siteHasDataKind } from '../domain/dataKinds';

describe('StripChat 主机族', () => {
  it('站点标识就是站点名', () => {
    expect(STRIPCHAT_SITE_ID).toBe('stripchat');
  });

  it('主域与任意级语言子域都算站内', () => {
    expect(isStripchatHost('stripchat.com')).toBe(true);
    expect(isStripchatHost('www.stripchat.com')).toBe(true);
    expect(isStripchatHost('zh.stripchat.com')).toBe(true);
    expect(isStripchatHost('pt-br.stripchat.com')).toBe(true);
    expect(isStripchatHost('ZH.StripChat.COM')).toBe(true);
    expect(isStripchatHost('zh.stripchat.com:443')).toBe(true);
  });

  it('仿冒写法挡在门外（前后缀拼接与外链都不是站内）', () => {
    expect(isStripchatHost('evilstripchat.com')).toBe(false);
    expect(isStripchatHost('stripchat.com.evil.io')).toBe(false);
    expect(isStripchatHost('stripchat.co')).toBe(false);
    expect(isStripchatHost('.stripchat.com')).toBe(false);
    expect(isStripchatHost('')).toBe(false);
    expect(isStripchatHost(undefined)).toBe(false);
    expect(isStripchatHost(null)).toBe(false);
  });

  it('采集目标只认 https + 站内主机；http、其它协议、坏 URL 一律不收', () => {
    expect(isStripchatPageUrl('https://zh.stripchat.com/favorites')).toBe(true);
    expect(isStripchatPageUrl('http://zh.stripchat.com/favorites')).toBe(false);
    expect(isStripchatPageUrl('https://evilstripchat.com/favorites')).toBe(false);
    expect(isStripchatPageUrl('https://stripchat.com.evil.io/').valueOf()).toBe(false);
    expect(isStripchatPageUrl('not-a-url')).toBe(false);
    expect(isStripchatPageUrl(undefined)).toBe(false);
  });

  it('关注页判定沿用同一套域名规则，只多要求路径是 /favorites', () => {
    // 站内 + https + 关注页路径：主域、语言子域、带查询串、带尾斜杠、子路径都认
    expect(isStripchatFollowsPageUrl('https://www.stripchat.com/favorites')).toBe(true);
    expect(isStripchatFollowsPageUrl('https://zh.stripchat.com/favorites')).toBe(true);
    expect(isStripchatFollowsPageUrl('https://www.stripchat.com/favorites?tab=online')).toBe(true);
    expect(isStripchatFollowsPageUrl('https://www.stripchat.com/favorites/')).toBe(true);
    expect(isStripchatFollowsPageUrl('https://www.stripchat.com/favorites/models')).toBe(true);
    // 站内的别的页面不是关注页
    expect(isStripchatFollowsPageUrl('https://www.stripchat.com/zqfake-alpha')).toBe(false);
    expect(isStripchatFollowsPageUrl('https://www.stripchat.com/')).toBe(false);
    expect(isStripchatFollowsPageUrl('https://www.stripchat.com/my/favorites')).toBe(false);
    // 域名与协议这一层完全沿用 isStripchatPageUrl：仿冒域、http、坏值一律不收
    expect(isStripchatFollowsPageUrl('http://www.stripchat.com/favorites')).toBe(false);
    expect(isStripchatFollowsPageUrl('https://evilstripchat.com/favorites')).toBe(false);
    expect(isStripchatFollowsPageUrl('https://stripchat.com.evil.io/favorites')).toBe(false);
    expect(isStripchatFollowsPageUrl('https://javdb.com/favorites')).toBe(false);
    expect(isStripchatFollowsPageUrl('chrome://settings')).toBe(false);
    expect(isStripchatFollowsPageUrl(undefined)).toBe(false);
    expect(isStripchatFollowsPageUrl(null)).toBe(false);
    expect(isStripchatFollowsPageUrl('')).toBe(false);
  });

  it('自开标签用的地址就是规范主域下的关注页', () => {
    expect(STRIPCHAT_FOLLOWS_URL).toBe('https://www.stripchat.com/favorites');
    expect(isStripchatFollowsPageUrl(STRIPCHAT_FOLLOWS_URL)).toBe(true);
  });
});

describe('StripChat 在数据种类表里的登记', () => {
  it('登记为已注册站点（演员库筛选项与统计会自动多出这一站）', () => {
    expect(REGISTERED_SITE_IDS).toContain('stripchat');
    expect(Object.keys(SITE_DATA_KINDS)).toContain('stripchat');
  });

  it('只有主播账号：没有影片、没有新作品、没有增强信息，三条 JavDB 流程天然不碰它', () => {
    expect(SITE_DATA_KINDS.stripchat).toEqual([]);
    expect(siteHasDataKind('stripchat', 'video')).toBe(false);
    expect(siteHasDataKind('stripchat', 'newWork')).toBe(false);
    expect(siteHasDataKind('stripchat', 'enhancedData')).toBe(false);
    expect(adapterDataKinds({ siteId: 'stripchat' })).toEqual([]);
  });
});
