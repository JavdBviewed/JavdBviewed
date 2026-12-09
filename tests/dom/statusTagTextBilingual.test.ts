// @vitest-environment jsdom
/**
 * @file statusTagTextBilingual.test.ts
 * @description issue #60：站点状态标签的简繁双语判定
 * @module tests/dom
 *
 * 起因：JavDB 加了简体中文之后，「我看過這部影片」变成「我看过这部电影」一类写法；
 * 此前按繁体字面量与整串正则匹配，简体下全部不命中——用户点「看过」后扩展这边仍是「已浏览」，也没有提示。
 */
import { describe, expect, it } from 'vitest';
import {
  isViewedStatusText,
  isWantStatusText,
  matchStatusTagText,
} from '../../apps/extension/src/features/videoDetail/statusTagText';
import { detectPageUserStatus } from '../../apps/extension/src/features/videoDetail/sourcePageStatus';

describe('状态标签文字判定（简繁双语）', () => {
  it('繁体写法认得出', () => {
    expect(matchStatusTagText('我看過這部影片')).toBe('viewed');
    expect(matchStatusTagText('我想看這部影片')).toBe('want');
  });

  it('简体写法同样认得出（这是 issue #60 的现场）', () => {
    expect(matchStatusTagText('我看过这部电影')).toBe('viewed');
    expect(matchStatusTagText('我想看这部电影')).toBe('want');
  });

  it('站点换措辞也认得出：加"了"、换"此影片"、带空格标点', () => {
    expect(isViewedStatusText('我看过了')).toBe(true);
    expect(isViewedStatusText('我看过此影片')).toBe(true);
    expect(isViewedStatusText(' 我看过 这部电影 ')).toBe(true);
    expect(isViewedStatusText('已看过')).toBe(true);
    expect(isWantStatusText('我想看这部影片')).toBe(true);
  });

  it('不相干的文字不会被当成状态', () => {
    for (const t of ['观看人数 1234', '', '想看人数 87', '下載', '收藏']) {
      expect(matchStatusTagText(t)).toBeNull();
    }
    expect(isViewedStatusText('想看人数 87')).toBe(false);
  });
});

describe('页面状态识别：简体页也能认出已看', () => {
  function mountPanel(tagHtml: string): void {
    document.body.innerHTML = `<div class="movie-panel-info"><div class="review-title">${tagHtml}</div></div>`;
  }

  it('简体标签 → viewed', () => {
    mountPanel('<span class="tag">我看过这部电影</span>');
    expect(detectPageUserStatus(document)).toBe('viewed');
  });

  it('简体标签 → want', () => {
    mountPanel('<span class="tag">我想看这部电影</span>');
    expect(detectPageUserStatus(document)).toBe('want');
  });

  it('繁体标签仍然照旧', () => {
    mountPanel('<span class="tag">我看過這部影片</span>');
    expect(detectPageUserStatus(document)).toBe('viewed');
  });
});
