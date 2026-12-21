/**
 * @vitest-environment jsdom
 * @vitest-environment-options {"url":"https://javdb.com/v/SSIS-001"}
 *
 * @file inlinePlayerEntries.test.ts
 * @description 页内播放入口注入：开关关不注入、开关开注入详情页胶囊、再关立即撤掉
 * @module tests/dom
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { inlinePlayerEntryController } from '../../apps/extension/src/features/inlinePlayer/content/entries';

function setupDetailDom(): void {
  document.body.innerHTML = `
    <h2 class="title is-4"><strong>SSIS-001 テスト作品</strong></h2>
    <div class="enhanced-cover-container"></div>
  `;
}

describe('页内播放入口注入', () => {
  beforeEach(() => {
    setupDetailDom();
    inlinePlayerEntryController.dispose();
  });

  afterEach(() => {
    inlinePlayerEntryController.dispose();
    document.body.innerHTML = '';
  });

  it('开关关（默认）：详情页不注入入口', () => {
    inlinePlayerEntryController.sync({ videoEnhancement: { enabled: true } });
    expect(document.querySelector('.jdb-ip-entry')).toBeNull();
    expect(document.querySelector('[data-jdb-inline-entry]')).toBeNull();
  });

  it('开关显式 false：即使主开关开也不注入', () => {
    inlinePlayerEntryController.sync({ videoEnhancement: { enabled: true, enableInlinePlayer: false } });
    expect(document.querySelector('.jdb-ip-entry')).toBeNull();
  });

  it('开关开：详情页封面容器出现 148×44 胶囊，带识别出的番号', () => {
    inlinePlayerEntryController.sync({ videoEnhancement: { enabled: true, enableInlinePlayer: true } });
    const entry = document.querySelector('.jdb-ip-entry--detail');
    expect(entry).toBeTruthy();
    expect(entry?.getAttribute('data-code')).toBe('SSIS-001');
    expect(entry?.querySelector('.jdb-ip-entry__label')?.textContent).toBe('播放');
  });

  it('详情入口「3 个源可播」徽标使用独立横向胶囊类，不被弹层源列表 22px 徽标规则压成竖向', () => {
    inlinePlayerEntryController.sync({ videoEnhancement: { enabled: true, enableInlinePlayer: true } });
    const badge = document.querySelector('.jdb-ip-detail-actions .jdb-ip-entry-badge');
    expect(badge?.textContent).toBe('3 个源可播');
    // 弹层专用的窄徽标类不出现在详情入口
    expect(document.querySelector('.jdb-ip-detail-actions .jdb-ip-source-badge')).toBeNull();
    const styleText = document.getElementById('jdb-inline-player-style')?.textContent || '';
    const entryRule = styleText.match(/\.jdb-ip-entry-badge\s*\{[^}]*\}/)?.[0] || '';
    expect(entryRule).toContain('white-space: nowrap');
    expect(entryRule).not.toMatch(/width:\s*22px/);
    // 弹层源列表徽标规则仍在，互不覆盖
    expect(styleText).toMatch(/\.jdb-ip-source-badge\s*\{[^}]*width:\s*22px/);
  });

  it('关掉后立即撤掉入口与样式', () => {
    inlinePlayerEntryController.sync({ videoEnhancement: { enabled: true, enableInlinePlayer: true } });
    expect(document.querySelectorAll('.jdb-ip-entry').length).toBe(1);
    inlinePlayerEntryController.sync({ videoEnhancement: { enabled: true, enableInlinePlayer: false } });
    expect(document.querySelectorAll('.jdb-ip-entry').length).toBe(0);
  });

  it('重复 sync 幂等：不重复注入入口', () => {
    const on = { videoEnhancement: { enabled: true, enableInlinePlayer: true } };
    inlinePlayerEntryController.sync(on);
    inlinePlayerEntryController.sync(on);
    expect(document.querySelectorAll('.jdb-ip-entry').length).toBe(1);
  });
});
