/**
 * @file siteDisplayName.test.ts
 * @description 站点显示名出口：线路表已有的名字不重抄、没线路的站点靠补充表、认不出的原样显示
 * @module shared/records
 */
import { describe, expect, it } from 'vitest';
import { hasSiteDisplayName, siteDisplayName } from './siteDisplayName';

describe('siteDisplayName', () => {
  it('线路表登记过的三站直接沿用它的名字（番号库/演员库不再各抄一份）', () => {
    expect(siteDisplayName('javdb')).toBe('JavDB');
    expect(siteDisplayName('javbus')).toBe('JavBus');
    expect(siteDisplayName('missav')).toBe('MissAV');
  });

  // 这次就是漏了这一站：直播记录进番号库后界面上露出原始英文键
  it('没有线路登记的站点也答得出名字', () => {
    expect(siteDisplayName('stripchat')).toBe('StripChat');
  });

  it('认不出的站点原样显示，不猜一个名字', () => {
    expect(siteDisplayName('somefuture')).toBe('somefuture');
    expect(hasSiteDisplayName('somefuture')).toBe(false);
  });

  it('空值/非字符串回落到「站点」，不会渲染出 undefined', () => {
    expect(siteDisplayName('')).toBe('站点');
    expect(siteDisplayName('   ')).toBe('站点');
    expect(siteDisplayName(undefined)).toBe('站点');
    expect(siteDisplayName(null)).toBe('站点');
    expect(siteDisplayName(123)).toBe('站点');
    expect(hasSiteDisplayName('')).toBe(false);
    expect(hasSiteDisplayName(undefined)).toBe(false);
  });

  it('大小写与首尾空格：站点标识是精确值，前后空格不影响取名', () => {
    expect(siteDisplayName(' javbus ')).toBe('JavBus');
    // 站点标识本身区分大小写（登记表就是这个形状），不要顺手改成大小写不敏感
    expect(siteDisplayName('JavBus')).toBe('JavBus');
  });
});
