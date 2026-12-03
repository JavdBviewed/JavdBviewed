/**
 * @file privacyContentPagesSiteRoster.test.ts
 * @description 内容页截图保护的站点集合跟着站点名册走：界面、默认配置、运行时三处同源
 * @module tests/dom
 *
 * 钉的是三件事：
 * 1. 保护的站点集合来自站点名册，不是任何一处写死的站点清单；
 * 2. 界面上出现的站点名不再写死，避免出现「界面上两格、实际四个站」；
 * 3. 老配置只有 javdb / javbus 两格时，其它已登记站点跟随功能开关（视为开），不静默关保护。
 *
 * 只用假 URL 与假配置。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { REGISTERED_SITE_IDS } from '../../apps/extension/src/features/siteSupport/domain/dataKinds';
import {
  contentScreenshotSiteIds,
  createDefaultContentPagesSites,
  normalizeContentPagesSites,
} from '../../apps/extension/src/features/privacy/domain/contentPageProfiles';
import { resolveContentScreenshotSettings } from '../../apps/extension/src/features/privacy/content/contentScreenshotBlur';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';

const PRIVACY_DIR = 'apps/extension/src/apps/dashboard/pages/settings/privacy';
const pageSrc = readFileSync(resolve(process.cwd(), PRIVACY_DIR, 'PrivacySettingsPage.tsx'), 'utf8');
const actionsSrc = readFileSync(resolve(process.cwd(), PRIVACY_DIR, 'privacySettingsActions.ts'), 'utf8');

describe('内容页截图保护 · 站点集合派生', () => {
  it('保护范围里的每一站都来自站点名册', () => {
    const roster = REGISTERED_SITE_IDS.map(String);
    for (const siteId of contentScreenshotSiteIds()) {
      expect(roster, `站点 ${siteId} 必须先在名册里登记`).toContain(String(siteId));
    }
  });

  it('名册里已登记且已有内容页档案的站点，一站都不漏', () => {
    // 影片三站是本轮要覆盖到的站：javbus 与 missav 都必须在保护范围内
    for (const siteId of ['javdb', 'javbus', 'missav']) {
      expect(contentScreenshotSiteIds().map(String), `站点 ${siteId} 应在保护范围内`).toContain(siteId);
    }
  });

  it('默认配置与界面说明用的站点集合完全一致（同一函数派生）', () => {
    const defaults = createDefaultContentPagesSites();
    expect(Object.keys(defaults).sort()).toEqual(contentScreenshotSiteIds().map(String).sort());
    expect(DEFAULT_SETTINGS.privacy.screenshotMode.contentPages.sites).toEqual(defaults);
  });

  it('设置页不再写死站点名，站点清单按名册现算', () => {
    expect(pageSrc).toContain('listContentPageSites(');
    // 界面文案里不出现「只有某一两站」的写法
    expect(pageSrc, '不该再有 JavDB-only 的写法').not.toContain('普通内容页截图模糊（JavDB）');
    expect(pageSrc).not.toContain('JavDB / JavBus');
  });

  it('保存动作按名册整表回写站点开关，三处都不写死站点名', () => {
    for (const name of ['setContentPagesScreenshotEnabled', 'setContentPagesBlurTitles', 'setContentPagesBlurImages']) {
      const start = actionsSrc.indexOf(`export async function ${name}(`);
      expect(start, `${name} 在位`).toBeGreaterThan(-1);
      const body = actionsSrc.slice(start, actionsSrc.indexOf('export ', start + 1));
      expect(body, `${name} 按名册归一站点开关`).toContain('normalizeContentPagesSites(current?.sites)');
      expect(body, `${name} 不该再写死站点名`).not.toMatch(/javdb:\s*current\?\.sites/);
    }
  });
});

describe('内容页截图保护 · 存量配置口径', () => {
  it('老配置只有两格：其余已登记站点按开处理', () => {
    const legacy = { javdb: true, javbus: true };
    expect(normalizeContentPagesSites(legacy)).toEqual(createDefaultContentPagesSites());

    const resolved = resolveContentScreenshotSettings({
      privacy: { screenshotMode: { enabled: true, contentPages: { enabled: true, sites: legacy } } },
    } as any);
    for (const siteId of contentScreenshotSiteIds()) {
      expect(resolved.sites?.[siteId], `站点 ${siteId} 缺格应为开`).toBe(true);
    }
  });

  it('显式 false 才关，且只关那一站', () => {
    const resolved = resolveContentScreenshotSettings({
      privacy: { screenshotMode: { enabled: true, contentPages: { enabled: true, sites: { javdb: false } } } },
    } as any);
    expect(resolved.sites?.javdb).toBe(false);
    expect(resolved.sites?.missav).toBe(true);
    expect(resolved.sites?.javbus).toBe(true);
  });

  it('功能开关关着时，所有站点都不保护（缺省跟随的是功能开关）', () => {
    const resolved = resolveContentScreenshotSettings({
      privacy: { screenshotMode: { enabled: true, contentPages: { enabled: false, sites: {} } } },
    } as any);
    expect(resolved.enabled).toBe(false);
  });
});
