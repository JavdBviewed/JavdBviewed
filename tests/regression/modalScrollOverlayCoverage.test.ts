/**
 * @file modalScrollOverlayCoverage.test.ts
 * @description 弹窗滚动守卫的覆盖契约 —— 新弹窗家族必须在守卫里登记，锁背景滚动只留一套写法
 * @module tests/regression
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MODAL_OVERLAY_CLASS_NAMES,
  MODAL_SCROLL_LOCK_CLASS_NAME,
} from '../../apps/extension/src/dashboard/ui/modalScrollGuard';

const projectRoot = process.cwd();
const dashboardStylesDir = resolve(projectRoot, 'apps/extension/src/dashboard/styles');
const dashboardSourceDir = resolve(projectRoot, 'apps/extension/src/dashboard');
const bootstrapPath = resolve(projectRoot, 'apps/extension/src/apps/dashboard/bootstrap.ts');

function readProjectFile(path: string): string {
  return readFileSync(path, 'utf8');
}

function walkFiles(dir: string, extension: string, collected: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      walkFiles(full, extension, collected);
    } else if (name.endsWith(extension)) {
      collected.push(full);
    }
  }
  return collected;
}

/**
 * 从样式表里挑出“整屏 fixed 层”对应的单个类名。
 *
 * 判据：position: fixed + top: 0 + 盖满视口（bottom: 0 或 height: 100%/100vh）+ z-index ≥ 1000。
 * 只有选择器本身就是单个类名时才收（`.modal-overlay.visible` 这类状态规则跳过）。
 */
function collectFullScreenFixedLayers(css: string): string[] {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const classNames: string[] = [];
  const rulePattern = /([^{}]+)\{([^{}]*)\}/g;
  let match = rulePattern.exec(withoutComments);
  while (match) {
    const selectorGroup = match[1].trim();
    const body = match[2];
    const isFullScreenFixed = /position:\s*fixed/.test(body)
      && /top:\s*0(px)?\s*(;|$)/.test(body)
      && (/bottom:\s*0(px)?\s*(;|$)/.test(body) || /height:\s*100(%|vh)\s*;/.test(body));
    const zIndexMatch = /z-index:\s*(\d+)\s*;/.exec(body);
    const hasHighZIndex = zIndexMatch !== null && Number(zIndexMatch[1]) >= 1000;
    if (isFullScreenFixed && hasHighZIndex) {
      for (const selector of selectorGroup.split(',')) {
        const singleClass = /^\.([A-Za-z][\w-]*)$/.exec(selector.trim());
        if (singleClass) classNames.push(singleClass[1]);
      }
    }
    match = rulePattern.exec(withoutComments);
  }
  return classNames;
}

describe('弹窗滚动守卫覆盖契约', () => {
  it('样式表里的整屏 fixed 弹窗层都在守卫里登记过', () => {
    const registered = new Set<string>(MODAL_OVERLAY_CLASS_NAMES);
    const missing: string[] = [];

    for (const file of walkFiles(dashboardStylesDir, '.css')) {
      const classNames = collectFullScreenFixedLayers(readProjectFile(file));
      for (const className of classNames) {
        if (!registered.has(className)) {
          missing.push(`${relative(projectRoot, file)} -> .${className}`);
        }
      }
    }

    expect(missing).toEqual([]);
  });

  it('锁背景滚动只有一个类名契约：body.modal-open 仍然锁住 overflow', () => {
    const legacyCss = readProjectFile(resolve(dashboardStylesDir, '04-components/modalLegacy.css'));
    const lockRule = new RegExp(`body\\.${MODAL_SCROLL_LOCK_CLASS_NAME}\\s*\\{[^}]*overflow:\\s*hidden`, 'i');
    expect(MODAL_SCROLL_LOCK_CLASS_NAME).toBe('modal-open');
    expect(lockRule.test(legacyCss)).toBe(true);
  });

  it('页面级 overflow 只有守卫一处写，别的模块不许自己锁 html', () => {
    const writers: string[] = [];
    for (const file of walkFiles(dashboardSourceDir, '.ts')) {
      if (file.endsWith('modalScrollGuard.ts')) continue;
      const source = readProjectFile(file);
      if (/documentElement\.style\.overflow/.test(source)) {
        writers.push(relative(projectRoot, file));
      }
    }
    expect(writers).toEqual([]);
  });

  it('dashboard 入口装上了守卫，否则弹窗打开时没人看', () => {
    const bootstrapSource = readProjectFile(bootstrapPath);
    expect(bootstrapSource).toContain("from '../../dashboard/ui/modalScrollGuard'");
    expect(/installModalScrollGuard\(\)\s*;/.test(bootstrapSource)).toBe(true);
  });
});