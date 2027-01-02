/**
 * @file manifestContract.test.ts
 * @description extension manifest contract 测试
 * @module tests/extension
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import manifest from '../../apps/extension/src/manifest.json';

describe('extension manifest contract', () => {
  it('declares the expected Manifest V3 extension entry points', () => {
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.background).toMatchObject({
      service_worker: 'background/background.ts',
      type: 'module',
    });
    expect(manifest.action.default_popup).toBe('popup/popup.html');
    expect(manifest.options_ui).toMatchObject({
      page: 'dashboard/dashboard.html',
      open_in_tab: true,
    });
  });

  it('keeps core extension permissions available', () => {
    expect(manifest.permissions).toEqual(
      expect.arrayContaining([
        'storage',
        'tabs',
        'alarms',
        'scripting',
        'unlimitedStorage',
        'cookies',
      ]),
    );
  });

  it('不再申请浏览器系统通知权限（扩展不向用户弹系统通知）', () => {
    expect(manifest.permissions).not.toContain('notifications');
  });

  it('扩展源码不再调用 chrome.notifications 浏览器通知 API', () => {
    const srcRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../apps/extension/src');
    const offenders: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== 'node_modules') walk(full);
          continue;
        }
        if (!/\.(ts|tsx)$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) continue;
        if (/chrome\.notifications/.test(fs.readFileSync(full, 'utf8'))) {
          offenders.push(path.relative(srcRoot, full));
        }
      }
    };
    walk(srcRoot);
    expect(offenders).toEqual([]);
  });

  it('loads the expected content scripts on JavDB, JavBus, MissAV, 115, and all-frame helpers', () => {
    expect(manifest.content_scripts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          js: expect.arrayContaining(['content/index.ts']),
          matches: expect.arrayContaining(['*://*.javdb.com/*', '*://*.javbus.com/*', 'https://missav.ws/*']),
          run_at: 'document_end',
        }),
        expect.objectContaining({
          js: expect.arrayContaining(['content/drive115-content.ts']),
          matches: expect.arrayContaining(['*://115.com/*', '*://*.115.com/*']),
          run_at: 'document_end',
        }),
        expect.objectContaining({
          js: expect.arrayContaining(['content/drive115-verify.ts']),
          matches: expect.arrayContaining(['*://captchaapi.115.com/*']),
          run_at: 'document_end',
        }),
        expect.objectContaining({
          js: expect.arrayContaining(['content/passwordHelper-standalone.ts']),
          matches: expect.arrayContaining(['<all_urls>']),
          run_at: 'document_idle',
        }),
      ]),
    );
  });
  it('声明既有会话采集权限和明确登记的站点权限', () => {
    expect(manifest.permissions).toContain('cookies');
    expect(manifest.host_permissions).toEqual([
      '*://*.javbus.com/*',
      'https://missav.ws/*',
      'https://missav.ai/*',
      'https://missav.cm/*',
      'https://missav.cyou/*',
      'https://missav.vip/*',
      'https://missav.run/*',
      'https://missav.chat/*',
      'https://missav.cloud/*',
      '*://*.javdb.com/*',
      '*://javdb.com/*',
      '*://javdb570.com/*',
      '*://javdb575.com/*',
      '*://avmoo.shop/*',
      '*://www.avmoo.shop/*',
      '*://avmoo.com/*',
      '*://*.avmoo.com/*',
      '*://avmoo.cyou/*',
      '*://javlibrary.com/*',
      '*://*.javlibrary.com/*',
      // StripChat 关注页采集（12-01）：主域 + 语言子域；只给 host 权限，不做静态内容脚本注入
      '*://stripchat.com/*',
      '*://*.stripchat.com/*',
      'https://dav.jianguoyun.com/*',
      'https://*.teracloud.jp/*',
      'https://*.webdav.yandex.com/*',
      'https://*.nextcloud.com/*',
      '*://*.sukebei.nyaa.si/*',
      '*://*.btdig.com/*',
      '*://*.btsow.com/*',
      '*://*.torrentz2.eu/*',
      'https://*.owncloud.com/*',
      'https://115.com/*',
      'https://*.115.com/*',
      'https://webapi.115.com/*',
      'https://captchaapi.115.com/*',
      'https://uplb.115.com/*',
      'https://v.anxia.com/*',
      'https://123av.com/*',
      'https://fc2ppvdb.com/*',
      'https://adult.contents.fc2.com/*',
      'https://*/*',
      'http://*/*',
    ]);
  });
});
