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

  it('详情信息栏的真实嵌套结构：下載/釘住操作块嵌在 .review-buttons 内时，入口行仍作为信息栏直接子节点插在 .review-buttons 之后', () => {
    document.body.innerHTML = `
      <h2 class="title is-4"><strong>SSIS-001 テスト作品</strong></h2>
      <nav class="panel movie-panel-info">
        <div class="panel-block first-block"><strong>番號:</strong> SSIS-001</div>
        <div class="review-buttons">
          <div class="panel-block"><button type="button" class="button">想看</button></div>
          <div class="panel-block" id="download-block"><a class="button" href="#">下載</a><a class="button" href="#">訂正</a></div>
        </div>
        <div class="panel-block" id="tail">尾部占位（不参与入库统计）</div>
      </nav>`;
    inlinePlayerEntryController.sync({ videoEnhancement: { enabled: true, enableInlinePlayer: true } });
    const row = document.querySelector('.jdb-ip-detail-actions');
    const wrap = document.querySelector('.movie-panel-info > .review-buttons');
    expect(row?.parentElement?.classList.contains('movie-panel-info')).toBe(true);
    expect(wrap?.nextElementSibling).toBe(row);
    expect(document.querySelectorAll('.jdb-ip-detail-actions').length).toBe(1);
    expect(Array.from(row?.querySelectorAll('button') || []).map((b) => b.textContent?.trim()))
      .toEqual(['播放', '用 PotPlayer 打开']);
  });

  it('入口行被站点重排摘掉后自动补回；关闭弹层事件立即补扫（不等观察器节流）', async () => {
    inlinePlayerEntryController.sync({ videoEnhancement: { enabled: true, enableInlinePlayer: true } });
    expect(document.querySelectorAll('.jdb-ip-detail-actions').length).toBe(1);

    document.querySelector('.jdb-ip-detail-actions')?.remove();
    await new Promise((resolve) => setTimeout(resolve, 260));
    expect(document.querySelectorAll('.jdb-ip-detail-actions').length).toBe(1);

    document.querySelector('.jdb-ip-detail-actions')?.remove();
    document.dispatchEvent(new Event('jdb-inline-player-closed'));
    expect(document.querySelectorAll('.jdb-ip-detail-actions').length).toBe(1);
    expect(document.querySelectorAll('.jdb-ip-detail-actions .jdb-ip-entry--detail').length).toBe(1);
    expect(document.querySelectorAll('.jdb-ip-detail-actions .jdb-ip-pot-btn').length).toBe(1);
  });
});
