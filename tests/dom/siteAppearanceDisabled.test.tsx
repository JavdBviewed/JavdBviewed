/**
 * @file siteAppearanceDisabled.test.tsx
 * @description 站点外观包停用锁（12-02 拍板：外观包用户频率太低，先停用，以后再说）：
 *   1) 入口不再生效 —— javdb.com / www.javdb.com / javdb570.com 三种域名都不注入样式、不打根属性、不注册观察器；
 *   2) 关的方式只有一处 —— 判定恒等于「SITE_APPEARANCE_ENABLED ∧ 域名面」，改回 true 即恢复；
 *   3) 界面不留死入口 —— 卡内与功能树都不出现可点的外观开关，且明确显示已停用；
 *   4) 依赖面不被打断 —— 外观包产出物无人使用，被别的功能复用的域名判定保持原样。
 * @module tests/dom
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

// 跨线路登录态卡会发异步运行时消息，与本用例无关；桩掉以免 act 噪声影响判定
vi.mock('../../apps/extension/src/apps/dashboard/pages/settings/enhancement/CrosslineSessionSettings', () => ({
  CrosslineSessionSettings: () => null,
}));

import {
  isJavdbAppearanceSupportedHost,
  isSiteAppearanceActive,
  SITE_APPEARANCE_ENABLED,
  SiteAppearanceManager,
  syncSiteAppearance,
} from '../../apps/extension/src/features/siteAppearance';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
import { ENHANCEMENT_FEATURE_META } from '../../apps/extension/src/apps/dashboard/pages/settings/enhancement/_shared';
import { EnhancementFeatureTreePanel } from '../../apps/extension/src/apps/dashboard/pages/settings/enhancement/EnhancementFeatureTreePanel';
import { OtherTab } from '../../apps/extension/src/apps/dashboard/pages/settings/enhancement/OtherTab';
import {
  DEFAULT_ENHANCEMENT_SETTINGS_FORM,
  type EnhancementSettingsFormState,
} from '../../apps/extension/src/apps/dashboard/pages/settings/enhancement/enhancementSettingsModel';
import { findFeatureNodeBySlug } from '../../apps/extension/src/apps/dashboard/pages/settings/enhancement/enhancementFeatureTree';

const here = dirname(fileURLToPath(import.meta.url));
const SRC_ROOT = resolve(here, '../../apps/extension/src');
const APPEARANCE_STYLE_ID = 'x-javdb-site-appearance';
const APPEARANCE_ROOT_ATTR = 'data-x-javdb-appearance';

/** 外观包全开设置：停用期也要按最坏输入验证（用户此前打开过外观包）。 */
const ALL_ON_SETTINGS = {
  enabled: true,
  listCards: true,
  detailAndRelated: true,
  magnetList: true,
  previewImages: true,
  autoExpandReplaceTip: true,
};

/** 外观包名义上覆盖的域名 + 已在 manifest 里的数字线路域名。 */
const APPEARANCE_HOSTS = ['javdb.com', 'www.javdb.com', 'javdb570.com', 'javdb575.com'];

function resetPage(html = '<main class="movie-list"><div class="item"><div class="box">影片</div></div></main>'): void {
  document.head.innerHTML = '';
  document.body.innerHTML = html;
  document.documentElement.removeAttribute(APPEARANCE_ROOT_ATTR);
}

let root: Root | null = null;

function mount(element: Parameters<typeof createElement>[0], props: Record<string, unknown>): HTMLElement {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root!.render(createElement(element, props));
  });
  return container;
}

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  vi.restoreAllMocks();
  document.body.innerHTML = '';
  document.head.innerHTML = '';
});

describe('站点外观包停用：入口不再注入', () => {
  it('总闸处于关闭位（恢复只需把这一行改回 true）', () => {
    expect(SITE_APPEARANCE_ENABLED).toBe(false);
  });

  it.each(APPEARANCE_HOSTS)('%s 上判定为非激活', (hostname) => {
    expect(isSiteAppearanceActive(hostname)).toBe(false);
  });

  it.each(APPEARANCE_HOSTS)('%s 上即使设置全开也不注入样式与根属性', (hostname) => {
    resetPage();
    const manager = new SiteAppearanceManager(document);

    syncSiteAppearance(manager, hostname, ALL_ON_SETTINGS);

    expect(document.getElementById(APPEARANCE_STYLE_ID), '停用期不得注入外观 <style>').toBeNull();
    expect(document.documentElement.hasAttribute(APPEARANCE_ROOT_ATTR), '停用期不得打外观根属性').toBe(false);
  });

  it('设置更新路径同样不注入（与页面启动共用同一条判定）', () => {
    resetPage();
    const manager = new SiteAppearanceManager(document);

    // 先按启用状态跑一次启动路径，再跑一次设置更新路径：两条都得保持无痕
    syncSiteAppearance(manager, 'javdb.com', ALL_ON_SETTINGS);
    syncSiteAppearance(manager, 'javdb.com', { ...ALL_ON_SETTINGS, enabled: true });

    expect(document.getElementById(APPEARANCE_STYLE_ID)).toBeNull();
    expect(document.documentElement.getAttribute(APPEARANCE_ROOT_ATTR)).toBeNull();
  });

  it('停用期不注册任何观察器，也不会自动展开替换提示', async () => {
    resetPage();
    const observerCtor = vi.spyOn(globalThis, 'MutationObserver');
    const manager = new SiteAppearanceManager(document);
    const clicks: number[] = [];

    syncSiteAppearance(manager, 'javdb.com', ALL_ON_SETTINGS);

    const tip = document.createElement('div');
    tip.className = 'replace_tip';
    tip.innerHTML = '<span class="icon-expand"></span>提示';
    tip.addEventListener('click', () => clicks.push(1));
    document.body.append(tip);
    await new Promise((resolveDone) => setTimeout(resolveDone, 0));

    expect(observerCtor, '停用期不得注册替换提示观察器').not.toHaveBeenCalled();
    expect(clicks, '停用期不得代替用户点开替换提示').toEqual([]);
  });

  it('判定恒等于「总闸 ∧ 域名面」，即停用只由总闸决定（恢复即回到原行为）', () => {
    for (const hostname of [...APPEARANCE_HOSTS, 'www.javdb.com', 'javbus.com', 'missav.ws']) {
      expect(isSiteAppearanceActive(hostname)).toBe(SITE_APPEARANCE_ENABLED && isJavdbAppearanceSupportedHost(hostname));
    }
  });
});

describe('站点外观包停用：界面入口不留死开关', () => {
  it('设置卡内不再出现可点的外观开关，并明确显示已停用', () => {
    resetPage('');
    const form = {
      ...DEFAULT_ENHANCEMENT_SETTINGS_FORM,
      // 用户此前打开过外观包：停用期也不能留下点了没反应的开关
      enableSiteAppearance: true,
    } as EnhancementSettingsFormState;

    const container = mount(OtherTab, {
      form,
      setToggle: () => undefined,
      patchForm: () => undefined,
    });

    expect(container.querySelector('#enableSiteAppearance'), '停用期不得渲染可点的外观总开关').toBeNull();
    expect(container.querySelector('#siteAppearanceSections'), '停用期不得渲染分区子开关').toBeNull();
    expect(container.querySelector('#siteAppearanceAutoExpandReplaceTip'), '停用期不得渲染替换提示开关').toBeNull();
    expect(container.textContent, '卡内必须写明已停用').toContain('已停用');
  });

  it('功能树行不出滑块、按关闭渲染，并把状态显示为已停用', () => {
    resetPage('');
    const node = findFeatureNodeBySlug('site-appearance');
    expect(node, '外观包卡仍在功能树注册表内（停用不等于删卡）').toBeTruthy();
    expect(node!.switchMode, '停用期树行不得再登记可滑 toggle').toBe('disabled');
    expect(node!.masterKey, '停用期树行不得挂可写 form 键').toBeNull();

    const container = mount(EnhancementFeatureTreePanel, {
      form: { ...DEFAULT_ENHANCEMENT_SETTINGS_FORM, enableSiteAppearance: true } as EnhancementSettingsFormState,
      selectedSlug: null,
      onSelect: () => undefined,
      onToggle: () => undefined,
    });
    const otherHead = container.querySelector<HTMLButtonElement>(
      '[data-enh-tree-group="other"] .enh-v4-tree-group-head',
    );
    expect(otherHead, '全局与其他分组头缺失').toBeTruthy();
    act(() => otherHead?.click());
    const row = container.querySelector('[data-enh-tree-slug="site-appearance"]') as HTMLElement;
    expect(row, '树行缺失').toBeTruthy();
    expect(row.querySelector('input[role="switch"]'), '停用卡行内不得渲染可动滑块').toBeNull();
    expect(row.className, '停用卡行内应按关闭渲染').toContain('is-off');
    expect(row.textContent).toContain('已停用');
  });

  it('卡面元数据改为已停用口径（不再是测试中/已启用）', () => {
    const meta = ENHANCEMENT_FEATURE_META['JavDB 页面外观包'];
    expect(meta.status, '停用后卡面状态文案要跟着改').toBe('已停用');
    expect(meta.tone).toBe('neutral');
  });
});

describe('站点外观包停用：依赖面核查', () => {
  /** 递归取 src 下的生产源码文件（跳过外观包自身与用例）。 */
  function listSourceFiles(dir: string): string[] {
    const found: string[] = [];
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) {
        if (name === 'siteAppearance') continue;
        found.push(...listSourceFiles(full));
      } else if (/\.(ts|tsx|css)$/.test(name) && !/\.test\./.test(name)) {
        found.push(full);
      }
    }
    return found;
  }

  it('外观包产出物在 src 内没有其他使用者（停用不会打断别人）', () => {
    const dependents: string[] = [];
    for (const file of listSourceFiles(SRC_ROOT)) {
      const source = readFileSync(file, 'utf8');
      if (
        source.includes(APPEARANCE_STYLE_ID)
        || source.includes(APPEARANCE_ROOT_ATTR)
        || source.includes('replace_tip')
      ) {
        dependents.push(file.replace(SRC_ROOT + '/', ''));
      }
    }
    expect(dependents, `以下文件依赖外观包产出物，停用前需先核查：${dependents.join('、')}`).toEqual([]);
  });

  it('被其它功能复用的域名判定保持原样（停用不等于改口径）', () => {
    expect(isJavdbAppearanceSupportedHost('javdb.com')).toBe(true);
    expect(isJavdbAppearanceSupportedHost('www.javdb.com')).toBe(true);
    // 数字线路仍未纳入：这是既有口径，本次停用不顺手修
    expect(isJavdbAppearanceSupportedHost('javdb570.com')).toBe(false);
    const routerSource = readFileSync(join(SRC_ROOT, 'apps/content/contentMessageRouter.ts'), 'utf8');
    expect(
      routerSource,
      '「实体快捷收藏」复用外观包域名判定，停用后该门不得改写',
    ).toContain("isJavdbAppearanceSupportedHost(window.location.hostname) && window.location.pathname.startsWith('/v/')");
  });

  it('复用了该判定的功能不受停用影响（实体快捷收藏仍能装配）', () => {
    resetPage('<main class="movie-list"><div class="item"><div class="box">影片</div></div></main>');
    const manager = new SiteAppearanceManager(document);

    // 外观包入口跑过之后，实体快捷收藏据以判断的域名面必须还是 true
    syncSiteAppearance(manager, 'javdb.com', ALL_ON_SETTINGS);

    expect(isJavdbAppearanceSupportedHost('javdb.com'), '停用不得把别的功能的域名门一起关掉').toBe(true);
    expect(isSiteAppearanceActive('javdb.com'), '外观包自身仍为非激活').toBe(false);
  });

  it('内容脚本两处入口都走同一条判定（不得绕过总闸直接 apply）', () => {
    for (const relative of ['apps/content/javdbContent.ts', 'apps/content/contentMessageRouter.ts']) {
      const source = readFileSync(join(SRC_ROOT, relative), 'utf8');
      expect(source, `${relative} 应通过 syncSiteAppearance 走总闸`).toContain('syncSiteAppearance(');
      expect(source, `${relative} 不得残留绕过总闸的直接注入`).not.toMatch(/siteAppearanceManager\s*\?\.\s*apply\(/);
    }
  });

  it('停用后仍保留卸载清理，不留悬挂监听', () => {
    const bootstrapSource = readFileSync(join(SRC_ROOT, 'apps/content/javdbContent.ts'), 'utf8');
    expect(
      bootstrapSource,
      '页面卸载时的外观包清理必须保留（停用期 destroy 只清痕迹，不再注册监听）',
    ).toContain('() => siteAppearanceManager?.destroy()');
  });

  it('设置结构与存储字段原样保留（代码与资源留着，以后再说）', () => {
    expect(Object.keys(DEFAULT_SETTINGS.siteAppearance).sort()).toEqual([
      'autoExpandReplaceTip',
      'detailAndRelated',
      'enabled',
      'listCards',
      'magnetList',
      'previewImages',
    ]);
    const featureSource = readFileSync(join(SRC_ROOT, 'features/siteAppearance/index.ts'), 'utf8');
    expect(featureSource, '外观包实现与 CSS 生成器必须留在原位').toContain('buildAppearanceCss');
    expect(featureSource).toContain('class SiteAppearanceManager');
  });
});
