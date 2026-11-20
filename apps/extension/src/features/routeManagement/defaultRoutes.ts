/**
 * @file defaultRoutes.ts
 * @description DOM-free default route settings shared by config and background route manager
 * @module features/routeManagement
 */
import type { ExtensionSettings } from '../../types';

export type RouteSettings = NonNullable<ExtensionSettings['routes']>;

export function createDefaultRouteSettings(now = Date.now()): RouteSettings {
  return {
    javdb: {
      primary: 'https://javdb.com',
      alternatives: [
        {
          url: 'https://javdb570.com',
          enabled: true,
          description: '备用线路1',
          addedAt: now,
        },
        {
          url: 'https://javdb575.com',
          enabled: true,
          description: '备用线路2',
          addedAt: now,
        },
        {
          url: 'https://javdb36.com',
          enabled: true,
          description: '备用线路3',
          addedAt: now,
        },
      ],
    },
    javbus: {
      primary: 'https://www.javbus.com',
      alternatives: [
        {
          url: 'https://www.seejav.cyou',
          enabled: true,
          description: '防屏蔽地址1',
          addedAt: now,
        },
        {
          url: 'https://www.busjav.cyou',
          enabled: true,
          description: '防屏蔽地址2',
          addedAt: now,
        },
        {
          url: 'https://www.fanbus.cyou',
          enabled: true,
          description: '防屏蔽地址3',
          addedAt: now,
        },
      ],
    },
    missav: {
      // 默认主线路=正站 missav.ws；镜像候选（.ai/.cm/.cyou/.vip/.run/.chat/.cloud）走
      // SITE_LINE_TYPE_META.missav.builtinHosts 内置基线自动适配，不重复登记为默认备用线路（2026-11-20 实勘定罪）。
      // 仿冒 farm missav.com/.asia/.com.tw/missav123.com 禁止登记；掉线族 life/shop 与存疑 live 不入候选（三分法见 shared/siteLines.ts）。
      primary: 'https://missav.ws',
      alternatives: [],
    },
  };
}
