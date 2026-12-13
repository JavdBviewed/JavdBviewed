/**
 * @file siteLineDisplayNames.test.ts
 * @description 线路管理页内置域名中文显示名：表逐条断言 + 未命中回退 + title 保留（英文标签已中文化）
 *              + builtinHosts 防漂移同步锁 + 英文残留（third-party / official mirror）测试锁
 * @module shared
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SITE_LINE_TYPES, SITE_LINE_TYPE_META } from './siteLines';
import {
  BUILTIN_HOST_DISPLAY_NAMES,
  resolveRouteDisplayName,
  zhLocalizedLineDescription,
} from './siteLineDisplayNames';

const here = dirname(fileURLToPath(import.meta.url));
const pageSource = readFileSync(
  join(here, '../apps/dashboard/pages/settings/networkTest/NetworkTestSettingsPage.tsx'),
  'utf8',
);

describe('内置线路域名中文显示名（host 派生）', () => {
  it('missav 官方族八域逐条命中中文名（镜像号按 siteLines 内置序）', () => {
    expect(resolveRouteDisplayName('missav', 'https://missav.ws', 'MissAV Official Mirror')).toEqual({
      text: 'MissAV 主站',
      title: 'MissAV 官方镜像',
    });
    const expected: Array<[string, string]> = [
      ['missav.ai', 'MissAV 官方镜像 1'],
      ['missav.cm', 'MissAV 官方镜像 2'],
      ['missav.cyou', 'MissAV 官方镜像 3'],
      ['missav.vip', 'MissAV 官方镜像 4'],
      ['missav.run', 'MissAV 官方镜像 5'],
      ['missav.chat', 'MissAV 官方镜像 6'],
      ['missav.cloud', 'MissAV 官方镜像 7'],
    ];
    for (const [host, name] of expected) {
      expect(resolveRouteDisplayName('missav', `https://${host}/cn`, `MissAV Official Mirror`)).toEqual(
        { text: name, title: 'MissAV 官方镜像' },
      );
    }
  });

  it('javdb 内置四域命中主站/镜像中文名', () => {
    expect(resolveRouteDisplayName('javdb', 'https://javdb.com', '备用线路1')).toEqual({
      text: 'JavDB 主站',
      title: '备用线路1',
    });
    expect(resolveRouteDisplayName('javdb', 'https://www.javdb.com', '')).toEqual({
      text: 'JavDB 主站',
      title: null,
    });
    expect(resolveRouteDisplayName('javdb', 'https://javdb570.com', 'x')).toEqual({
      text: 'JavDB 镜像 1',
      title: 'x',
    });
    expect(resolveRouteDisplayName('javdb', 'https://javdb575.com', 'x')).toEqual({
      text: 'JavDB 镜像 2',
      title: 'x',
    });
  });

  it('未命中内置基线（用户自定义线路/非本站点域）→ 原样直出 description，不改数据', () => {
    expect(resolveRouteDisplayName('javdb', 'https://my-home-proxy.example.com', '自建反代')).toEqual({
      text: '自建反代',
      title: null,
    });
    expect(resolveRouteDisplayName('javdb', 'https://my-home-proxy.example.com', '')).toEqual({
      text: '',
      title: null,
    });
    // 域名对但站点段不对：仍按所在站点类型的 builtinHosts 判定，不越界改名
    expect(resolveRouteDisplayName('javbus', 'https://javdb.com', '备用线路')).toEqual({
      text: '备用线路',
      title: null,
    });
    // 坏 URL / 非内置 host 一律回退
    expect(resolveRouteDisplayName('missav', 'not-a-url', 'desc')).toEqual({ text: 'desc', title: null });
    expect(resolveRouteDisplayName('missav', '', 'desc')).toEqual({ text: 'desc', title: null });
  });

  it('javbus 无内置镜像族，不登记显示名（裁决口径）', () => {
    expect(BUILTIN_HOST_DISPLAY_NAMES.javbus).toBeUndefined();
  });

  it('防漂移同步锁：builtinHosts 每个域必须有显示名或显式不映射白名单', () => {
    const UNMAPPED_BASELINE_HOSTS: Record<string, string> = {
      'javbus.com': 'JavBus 主站域=品牌本身，无镜像族，不改名（2026-11-20 裁决）',
      'www.javbus.com': '同 javbus.com www 形态',
    };
    for (const type of SITE_LINE_TYPES) {
      for (const host of SITE_LINE_TYPE_META[type].builtinHosts) {
        const mapped = BUILTIN_HOST_DISPLAY_NAMES[type]?.[host];
        expect(
          mapped || UNMAPPED_BASELINE_HOSTS[host],
          `内置基线域 ${host}（${type}）缺中文显示名：siteLines.builtinHosts 变更时必须同步 siteLineDisplayNames 表`,
        ).toBeTruthy();
      }
    }
  });

  it('渲染位点接线锁：线路行 description 走显示名函数且 title 保留原值，不留双轨', () => {
    expect(pageSource).toContain('resolveRouteDisplayName');
    expect(pageSource).toContain("from '../../../../../shared/siteLineDisplayNames'");
    // 旧裸直出位点必须已被替换（{route.description} 单花括号直出不再存在）
    expect(pageSource).not.toMatch(/\{\s*route\.description\s*\}/);
  });
});

describe('线路说明英文残留中文化（third-party / official mirror 这一族）', () => {
  it('定案两处：括号里的英文换成中文，行名照旧走中文派生', () => {
    expect(resolveRouteDisplayName('missav', 'https://missav.cm', '官方镜像（third-party）')).toEqual({
      text: 'MissAV 官方镜像 2',
      title: '官方镜像（第三方）',
    });
    expect(
      resolveRouteDisplayName('missav', 'https://missav.ai', 'MissAV · https://missav.ai（official mirror）'),
    ).toEqual({
      text: 'MissAV 官方镜像 1',
      title: 'MissAV · https://missav.ai（官方镜像）',
    });
  });

  it('自定义线路（未命中内置基线）走同一口径，说明原样位置不变', () => {
    expect(resolveRouteDisplayName('missav', 'https://mirror.example.com', '官方镜像（third-party）')).toEqual({
      text: '官方镜像（第三方）',
      title: null,
    });
  });

  it('散装写法一并收：大小写、连字符、空格式、缺连字符、复数', () => {
    expect(zhLocalizedLineDescription('Third Party 线路')).toBe('第三方 线路');
    expect(zhLocalizedLineDescription('thirdparty 镜像')).toBe('第三方 镜像');
    expect(zhLocalizedLineDescription('3rd-party Mirror')).toBe('第三方 Mirror');
    expect(zhLocalizedLineDescription('Official-Mirror')).toBe('官方镜像');
    expect(zhLocalizedLineDescription('Official 镜像')).toBe('官方 镜像');
    // 已经是中文的口径不重复替换，空值原样返回（存储数据不动）
    expect(zhLocalizedLineDescription('备用线路1')).toBe('备用线路1');
    expect(zhLocalizedLineDescription('')).toBe('');
  });

  it('测试锁：所有内置基线域的渲染结果不再出现 third-party / official mirror', () => {
    const EN_DESCRIPTION = 'MissAV Official Mirror (third-party)';
    for (const type of SITE_LINE_TYPES) {
      for (const host of SITE_LINE_TYPE_META[type].builtinHosts) {
        const rendered = resolveRouteDisplayName(type, `https://${host}`, EN_DESCRIPTION);
        expect(
          `${rendered.text}|${rendered.title ?? ''}`,
          `内置基线域 ${host}（${type}）的线路说明仍带英文标签`,
        ).not.toMatch(/third-party|official mirror/i);
      }
    }
  });
});
