/**
 * @file earlyThemeBootManifest.test.ts
 * @description 锁住早期主题预涂的两处形态：静态脚本与 TS 侧字面量同一份；脚本只能由构建期接进产物
 * @module tests/regression
 *
 * 为什么锁这两件事：
 * 1. 预涂脚本必须是「不经打包器的裸文件」——@crxjs/vite-plugin 会把 src/manifest.json 登记的
 *    每个内容脚本包成 `await import(chrome.runtime.getURL(...))` 的异步 loader，document_start
 *    于是退化成「排队一次动态导入」，站点 head 的内联脚本先跑完，同步上装失效（12-11 e2e 实测拿到 null）。
 *    所以脚本写在 assets/ 由 scripts/build.ts 逐字节复制，src manifest 里**不许**再出现它的条目
 *    （出现了就是有人把它改回打包路径，症状是「有的域名重新闪一下」）。
 * 2. 裸文件里的镜像键 / 样式节点 id / 预涂 CSS 必须与 TS 侧常量逐字一致，否则读写的不是同一个键，
 *    症状是「怎么都不生效」且类型检查与单测都发现不了。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import sourceManifest from '../../apps/extension/src/manifest.json';
import {
  EARLY_THEME_MIRROR_KEY,
  EARLY_THEME_STYLE_ID,
  buildEarlyThemeCss,
} from '../../apps/extension/src/apps/content/earlyThemeBoot';
import { EARLY_THEME_BOOT_FILE, EARLY_THEME_BOOT_SOURCE } from '../../scripts/earlyThemeBootManifest';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT_SOURCE = readFileSync(path.join(ROOT, EARLY_THEME_BOOT_SOURCE), 'utf8');

describe('早期主题预涂脚本与 TS 侧同一份字面量', () => {
  it('脚本里用的是 TS 侧那一个镜像键', () => {
    expect(SCRIPT_SOURCE).toContain(`'${EARLY_THEME_MIRROR_KEY}'`);
  });

  it('样式节点 id 两侧一致', () => {
    expect(SCRIPT_SOURCE).toContain(`'${EARLY_THEME_STYLE_ID}'`);
  });

  it('预涂 CSS 与 buildEarlyThemeCss() 逐字相同', () => {
    expect(SCRIPT_SOURCE).toContain(`'${buildEarlyThemeCss()}'`);
  });

  it('脚本自己写主题属性时用的是 data-theme（与 Dashboard / 站点同一开关）', () => {
    expect(SCRIPT_SOURCE).toContain("'data-theme'");
  });

  it('脚本只认 light / dark 两个值，不自己发明第三态', () => {
    expect(SCRIPT_SOURCE).toContain("saved !== 'light' && saved !== 'dark'");
  });
});

describe('预涂脚本的接线方式', () => {
  it('src manifest 不登记它：登记了就会被 crxjs 包成异步 loader', () => {
    const registered = sourceManifest.content_scripts.some((entry) =>
      (entry.js as string[]).some((file) => file.includes(EARLY_THEME_BOOT_FILE)),
    );

    expect(registered).toBe(false);
  });

  it('dist 侧文件名与源文件路径都在单一常量里（构建脚本按它复制与补条目）', () => {
    expect(EARLY_THEME_BOOT_FILE).toBe('assets/early-theme-boot.js');
    expect(EARLY_THEME_BOOT_SOURCE).toBe('apps/extension/src/assets/early-theme-boot.js');
  });

  it('脚本是自执行 IIFE，不依赖任何模块导入（document_start 时没有别的脚本可等）', () => {
    expect(SCRIPT_SOURCE).not.toMatch(/^\s*(import|export)\s/m);
  });
});