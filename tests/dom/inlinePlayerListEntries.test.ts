/**
 * @vitest-environment jsdom
 * @vitest-environment-options {"url":"https://javdb.com/"}
 *
 * @file inlinePlayerListEntries.test.ts
 * @description 列表卡「在线播放」入口：注入到封面左下、带番号；识别不出番号的卡片显示不可播
 * @module tests/dom
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { inlinePlayerEntryController } from '../../apps/extension/src/features/inlinePlayer/content/entries';

const ON = { videoEnhancement: { enabled: true, enableInlinePlayer: true } };

function setupListDom(): void {
  document.body.innerHTML = `
    <nav class="navbar"><a class="navbar-item" href="/">JavDB</a></nav>
    <div class="movie-list">
      <div class="item" id="card-a">
        <a href="/v/SSIS-001" class="box">
          <div class="cover"><img src="https://c0.jdbstatic.com/covers/ss/SSIS001.jpg" alt=""></div>
          <div class="video-title"><strong>SSIS-001</strong> テスト作品</div>
        </a>
      </div>
      <div class="item" id="card-b">
        <a href="/v/unknown" class="box">
          <div class="cover"><img src="https://c0.jdbstatic.com/covers/xx/unknown.jpg" alt=""></div>
          <div class="video-title"><strong>无番号标题 作品</strong></div>
        </a>
      </div>
    </div>
  `;
}

describe('列表卡页内播放入口', () => {
  beforeEach(() => {
    setupListDom();
    inlinePlayerEntryController.dispose();
  });

  afterEach(() => {
    inlinePlayerEntryController.dispose();
    document.body.innerHTML = '';
  });

  it('开关开：每张卡片封面内注入 56×25 胶囊，带识别出的番号', () => {
    inlinePlayerEntryController.sync(ON);
    const cardA = document.querySelector('#card-a');
    const entry = cardA?.querySelector('.cover .jdb-ip-entry--list');
    expect(entry).toBeTruthy();
    expect(entry?.getAttribute('data-code')).toBe('SSIS-001');
    expect(entry?.querySelector('.jdb-ip-entry__label')?.textContent).toBe('在线播放');
    expect(document.querySelectorAll('.jdb-ip-entry--list').length).toBe(2);
  });

  it('识别不出番号的卡片显示灰色「暂不可播」，不可点击', () => {
    inlinePlayerEntryController.sync(ON);
    const cardB = document.querySelector('#card-b');
    const entry = cardB?.querySelector('.jdb-ip-entry--list');
    expect(entry?.classList.contains('jdb-ip-entry--disabled')).toBe(true);
    expect(entry?.querySelector('.jdb-ip-entry__label')?.textContent).toBe('暂不可播');
    expect((entry as HTMLButtonElement).disabled).toBe(true);
  });

  it('开关关：列表卡不注入入口', () => {
    inlinePlayerEntryController.sync({ videoEnhancement: { enabled: true, enableInlinePlayer: false } });
    expect(document.querySelectorAll('.jdb-ip-entry').length).toBe(0);
  });
});
