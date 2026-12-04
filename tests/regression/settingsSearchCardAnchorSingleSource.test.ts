/**
 * @file settingsSearchCardAnchorSingleSource.test.ts
 * @description 设置搜索跳「功能增强设置」某张卡，这条链上有三个消费点（搜索侧派发、页面侧监听、页面侧写地址栏）。
 *   本锁只管一件事：**同一份标识只许定义一次**。
 *   - 卡地址（#enh-<slug>）的字面量只许出现在功能树注册表里，页面与搜索侧一律调同一套编解码函数；
 *   - 切位事件名的字面量只许出现在事件契约模块里，派发方与监听方一律 import；
 *   - 搜索侧不得抄任何卡 slug（那等于把功能树名册手抄第二份，改卡名时会静默失灵）。
 *   形成本锁的缺陷（12-04 复核）：搜索命中嵌套设置时只报分组，页面按分组落第一卡，
 *   命中的那条设置所在的卡根本没上屏。
 * @module tests/regression
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  ENHANCEMENT_FEATURE_TREE,
  FEATURE_HASH_PREFIX,
  ORCH_ANCHOR_HASH,
  encodeFeatureHash,
  parseEnhancementHash,
  toDashboardHash,
} from '../../apps/extension/src/apps/dashboard/pages/settings/enhancement/enhancementFeatureTree';
import { ENHANCEMENT_ACTIVATE_SUBTAB_EVENT } from '../../apps/extension/src/features/settingsSearch/domain/enhancementActivation';

const repoRoot = path.resolve(__dirname, '..', '..');
const srcRoot = path.join(repoRoot, 'apps', 'extension', 'src');

/** 收集生产源码（跳过用例与样式，用例里出现字面量是允许的）。 */
function collectSources(dir: string, out: string[]): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    const full = path.join(dir, name);
    if (name === 'node_modules' || name === 'dist' || name === 'dist-zip') continue;
    if (statSync(full).isDirectory()) {
      collectSources(full, out);
      continue;
    }
    if (!/\.(ts|tsx)$/.test(name)) continue;
    if (/\.(test|spec)\.(ts|tsx)$/.test(name)) continue;
    out.push(full);
  }
  return out;
}

const productionSources = collectSources(srcRoot, []).map((file) => ({
  rel: path.relative(repoRoot, file),
  text: readFileSync(file, 'utf8'),
}));

function filesContaining(literal: string): string[] {
  return productionSources.filter((entry) => entry.text.includes(literal)).map((entry) => entry.rel);
}

const TREE_FILE = 'apps/extension/src/apps/dashboard/pages/settings/enhancement/enhancementFeatureTree.ts';
const CONTRACT_FILE = 'apps/extension/src/features/settingsSearch/domain/enhancementActivation.ts';
const HIGHLIGHT_FILE = 'apps/extension/src/features/settingsSearch/ui/settingsSearchHighlight.ts';
const PAGE_FILE = 'apps/extension/src/apps/dashboard/pages/settings/enhancement/EnhancementSettingsPage.tsx';

function sourceOf(rel: string): string {
  const found = productionSources.find((entry) => entry.rel === rel);
  if (!found) {
    throw new Error(`源码清单里没有 ${rel}`);
  }
  return found.text;
}

describe('卡地址与切位事件只有一处定义', () => {
  it('#enh- 前缀字面量全仓只出现在功能树注册表里', () => {
    expect(FEATURE_HASH_PREFIX).toBe('#enh-');
    expect(filesContaining(FEATURE_HASH_PREFIX)).toEqual([TREE_FILE]);
  });

  it('调度中心锚点字面量同样只在注册表里', () => {
    expect(ORCH_ANCHOR_HASH).toBe('#orchestrator');
    expect(filesContaining(`'#orchestrator'`)).toEqual([TREE_FILE]);
  });

  it('切位事件名字面量只在事件契约模块里，派发方与监听方都走 import', () => {
    expect(ENHANCEMENT_ACTIVATE_SUBTAB_EVENT).toBe('jdb:enhancement:activate-subtab');
    expect(filesContaining(`'${ENHANCEMENT_ACTIVATE_SUBTAB_EVENT}'`)).toEqual([CONTRACT_FILE]);
    // 消费点必须真的引用契约（标识符），而不是各自再抄一份事件名
    expect(sourceOf(HIGHLIGHT_FILE)).toContain('ENHANCEMENT_ACTIVATE_SUBTAB_EVENT');
    expect(sourceOf(PAGE_FILE)).toContain('ENHANCEMENT_ACTIVATE_SUBTAB_EVENT');
  });

  it('搜索侧不抄功能树名册：47 个卡 slug 一个都不许出现在设置搜索源码里', () => {
    const searchDir = path.join(srcRoot, 'features', 'settingsSearch');
    const files = collectSources(searchDir, []);
    const offenders: string[] = [];
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      for (const node of ENHANCEMENT_FEATURE_TREE) {
        if (text.includes(node.slug)) {
          offenders.push(`${path.relative(repoRoot, file)} → ${node.slug}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('页面写地址栏与读地址栏用的是同一套编解码（不是自己拼字符串）', () => {
    const page = sourceOf(PAGE_FILE);
    expect(page).toContain('encodeFeatureHash(');
    expect(page).toContain('parseEnhancementHash(');
    expect(page).toContain('toDashboardHash(');
    expect(page).not.toContain(FEATURE_HASH_PREFIX);
  });
});

describe('卡锚点编解码自洽（写出去就能读回来）', () => {
  it('每张卡的锚点经 dashboard 前缀落页后仍解析回同一张卡', () => {
    for (const node of ENHANCEMENT_FEATURE_TREE) {
      const anchor = encodeFeatureHash(node.slug);
      expect(anchor).toBe(`${FEATURE_HASH_PREFIX}${node.slug}`);
      const landing = toDashboardHash(anchor);
      expect(landing.startsWith('#tab-settings/enhancement-settings/'), node.slug).toBe(true);
      expect(parseEnhancementHash(landing), node.slug).toEqual({ view: 'cards', slug: node.slug });
    }
  });

  it('卡名 → 节点的换算只用功能树（页面与搜索侧共用同一份）', () => {
    const titles = new Set(ENHANCEMENT_FEATURE_TREE.map((node) => node.title));
    expect(titles.size).toBe(ENHANCEMENT_FEATURE_TREE.length);
    expect(sourceOf(PAGE_FILE)).toContain('findFeatureNodeByTitle(');
    // 揭示侧只上报卡片自带的卡名，不认识 slug 也不认识锚点
    const highlight = sourceOf(HIGHLIGHT_FILE);
    expect(highlight).toContain('data-enhancement-feature');
    expect(highlight).toContain('enhancementFeature');
    expect(highlight).not.toContain(FEATURE_HASH_PREFIX);
  });
});
