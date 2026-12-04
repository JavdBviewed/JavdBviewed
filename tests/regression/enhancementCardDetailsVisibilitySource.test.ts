/**
 * @file enhancementCardDetailsVisibilitySource.test.ts
 * @description 锁住一件事：功能增强卡子设置的「无障碍可读」判据必须跟着「实际可见」判据走，两边不许各自演化。
 *   成因（12-04 定级为可访问性回归）：V4 用 CSS 让选中卡的子设置常驻展开，却没回写 React 的 hover 状态，
 *   卡片仍按 hover 态打 aria-hidden ⇒ 每张被选中却没被聚焦过的卡，肉眼整块可点、在无障碍树里整块不存在。
 *   这里从源码侧收三种跑偏：
 *   1. 舞台显隐的 CSS 判据被改动（上屏不再等于可见）；
 *   2. 卡片把 aria-hidden 退回只看 hover，或一刀切全设成可读；
 *   3. 选中卡卡名不由页面提供（提供点散落，判据就会各说各话）。
 *   真值断言见 tests/dom/enhancementCardDetailsA11y.test.tsx。
 * @module tests/regression
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = path.resolve(__dirname, '..', '..');
const dir = 'apps/extension/src/apps/dashboard/pages/settings/enhancement';
const STYLE_FILE = path.join(repoRoot, dir, 'enhancementSettingsPage.css');
const CARD_FILE = path.join(repoRoot, dir, 'EnhancementFeatureCard.tsx');
const PAGE_FILE = path.join(repoRoot, dir, 'EnhancementSettingsPage.tsx');

describe('上屏判据与可读性判据同源', () => {
  it('CSS 仍然只让上屏那张卡可见（否则 aria-hidden 按卡名判就成了谎话）', () => {
    const css = readFileSync(STYLE_FILE, 'utf8');
    expect(css).toMatch(/\.enh-v4-tabpanel-active section\[data-enhancement-feature\]\s*\{[^}]*display:\s*none/);
    expect(css).toMatch(/\.enh-v4-tabpanel-active section\[data-enhancement-feature\]\.enh-v4-stage-active\s*\{[^}]*display:\s*block/);
    expect(css).toMatch(/section\.enh-v4-stage-active \.enhancement-feature-card__details\s*\{[^}]*visibility:\s*visible/);
  });

  it('卡片的 aria-hidden 判据是「实际可见」（hover 态 + 是否上屏），不是只看 hover', () => {
    const card = readFileSync(CARD_FILE, 'utf8');
    expect(card).toContain('ENHANCEMENT_STAGE_CARD_CONTEXT');
    expect(card).toMatch(/const detailsVisible = expanded \|\| \(stageCardTitle !== null && stageCardTitle === title\);/);
    expect(card).toContain('aria-hidden={!detailsVisible}');
    // 卡头 hover 态仍单独由 expanded 表示，两个概念不许混用
    expect(card).toContain('data-expanded={expanded ? \'1\' : \'0\'}');
  });

  it('页面把选中的卡名交给卡片（提供侧只有一处，判据不会各页自说自话）', () => {
    const page = readFileSync(PAGE_FILE, 'utf8');
    expect(page).toContain('ENHANCEMENT_STAGE_CARD_CONTEXT.Provider');
    expect(page).toContain('value={selectedNode.title}');
  });
});
