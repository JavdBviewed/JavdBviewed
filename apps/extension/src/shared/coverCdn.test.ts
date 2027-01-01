/**
 * @file coverCdn.test.ts
 * @description 封面 / 头像 CDN 归一：当前 CDN 域原样、其他 jdbstatic 子域归一、非 jdbstatic / 空值 / 非法值不动；
 *              id 派生时只有目录段小写、文件名保持原样大小写；旧 rhe951l4q 写法等价替换。
 * @module shared
 */
import { describe, expect, it } from 'vitest';
import {
  COVER_CDN_BASE,
  buildCoverUrlFromId,
  normalizeCoverUrl,
  normalizeJdbstaticAssetUrl,
  normalizeLegacyCoverUrl,
} from './coverCdn';

describe('CDN 常量', () => {
  it('基址固定为当前 CDN', () => {
    expect(COVER_CDN_BASE).toBe('https://c0.jdbstatic.com');
  });
});

describe('normalizeCoverUrl / normalizeJdbstaticAssetUrl 主机归一', () => {
  it('c0 域原样返回（路径、查询串、哈希都保留）', () => {
    const url = 'https://c0.jdbstatic.com/covers/ab/Ab12Cd.jpg?v=2#top';
    expect(normalizeCoverUrl(url)).toBe(url);
    expect(normalizeJdbstaticAssetUrl(url)).toBe(url);
  });

  it('其他 jdbstatic 子域换到当前 CDN，只换主机名', () => {
    expect(normalizeCoverUrl('https://c1.jdbstatic.com/covers/ab/Ab12Cd.jpg?x=1&y=2#h'))
      .toBe('https://c0.jdbstatic.com/covers/ab/Ab12Cd.jpg?x=1&y=2#h');
    expect(normalizeJdbstaticAssetUrl('https://img.jdbstatic.com/avatars/05/05OX.jpg'))
      .toBe('https://c0.jdbstatic.com/avatars/05/05OX.jpg');
    // 裸根域也属于 jdbstatic.com
    expect(normalizeCoverUrl('https://jdbstatic.com/covers/ab/Ab12Cd.jpg'))
      .toBe('https://c0.jdbstatic.com/covers/ab/Ab12Cd.jpg');
  });

  it('http 同样归一到 https 基址', () => {
    expect(normalizeCoverUrl('http://c2.jdbstatic.com/covers/ab/Ab12Cd.jpg'))
      .toBe('https://c0.jdbstatic.com/covers/ab/Ab12Cd.jpg');
  });

  it('大小写主机名也能识别', () => {
    expect(normalizeCoverUrl('https://C1.JDBSTATIC.COM/covers/ab/Ab12Cd.jpg'))
      .toBe('https://c0.jdbstatic.com/covers/ab/Ab12Cd.jpg');
  });

  it('非 jdbstatic 域不动', () => {
    const url = 'https://img.example.com/cover.jpg';
    expect(normalizeCoverUrl(url)).toBe(url);
    expect(normalizeJdbstaticAssetUrl('https://notjdbstatic.com/covers/a.jpg')).toBe('https://notjdbstatic.com/covers/a.jpg');
    expect(normalizeCoverUrl('https://images.javdb.com/avatars/x.jpg')).toBe('https://images.javdb.com/avatars/x.jpg');
  });

  it('空值、非 http(s)、解析不了的地址原样返回', () => {
    for (const value of ['', '   ', 'not a url', 'data:image/jpeg;base64,AAAA', 'ftp://c1.jdbstatic.com/x.jpg', '//c1.jdbstatic.com/covers/a.jpg', 'chrome-extension://abc/a.png']) {
      expect(normalizeCoverUrl(value)).toBe(value);
      expect(normalizeJdbstaticAssetUrl(value)).toBe(value);
    }
  });
});

describe('normalizeLegacyCoverUrl 老写法等价替换', () => {
  it('任意主机的 /rhe951l4q 段换成当前 CDN 基址', () => {
    expect(normalizeLegacyCoverUrl('https://foo.example.com/rhe951l4q/covers/ab/Ab12Cd.jpg'))
      .toBe('https://c0.jdbstatic.com/covers/ab/Ab12Cd.jpg');
    expect(normalizeLegacyCoverUrl('https://1.2.3.4/rhe951l4q/avatars/05/05OX.jpg?x=1'))
      .toBe('https://c0.jdbstatic.com/avatars/05/05OX.jpg?x=1');
    // 老正则只匹配 https，http 写法保持原行为不动
    expect(normalizeLegacyCoverUrl('http://1.2.3.4/rhe951l4q/avatars/05/05OX.jpg'))
      .toBe('http://1.2.3.4/rhe951l4q/avatars/05/05OX.jpg');
  });

  it('已是当前 CDN 的地址不变，其他 jdbstatic 子域一并归一', () => {
    expect(normalizeLegacyCoverUrl('https://c0.jdbstatic.com/covers/ab/Ab12Cd.jpg'))
      .toBe('https://c0.jdbstatic.com/covers/ab/Ab12Cd.jpg');
    expect(normalizeLegacyCoverUrl('https://c3.jdbstatic.com/covers/ab/Ab12Cd.jpg'))
      .toBe('https://c0.jdbstatic.com/covers/ab/Ab12Cd.jpg');
  });

  it('非 jdbstatic 且不含老路径段的地址不动，空值原样返回', () => {
    expect(normalizeLegacyCoverUrl('https://img.example.com/cover.jpg')).toBe('https://img.example.com/cover.jpg');
    expect(normalizeLegacyCoverUrl('')).toBe('');
    expect(normalizeLegacyCoverUrl('not a url')).toBe('not a url');
  });
});

describe('buildCoverUrlFromId 短 id 派生', () => {
  it('目录段取前 2 位小写，文件名保持原样大小写', () => {
    expect(buildCoverUrlFromId('Kk5KA7')).toBe('https://c0.jdbstatic.com/covers/kk/Kk5KA7.jpg');
    expect(buildCoverUrlFromId('J0yR4x')).toBe('https://c0.jdbstatic.com/covers/j0/J0yR4x.jpg');
    expect(buildCoverUrlFromId('dex8mg')).toBe('https://c0.jdbstatic.com/covers/de/dex8mg.jpg');
    expect(buildCoverUrlFromId('82gm63')).toBe('https://c0.jdbstatic.com/covers/82/82gm63.jpg');
  });

  it('形状不合返回 null', () => {
    for (const id of ['', 'SSIS-001', 'ABC-001', 'XyZ9', 'Short', 'TOOLONGID7', 'has_underscore', 'has-dash', '  Kk5KA7  ']) {
      expect(buildCoverUrlFromId(id)).toBeNull();
    }
  });
});
