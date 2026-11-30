import { describe, expect, it } from 'vitest';
import { buildActorStatsHtml } from './statsViewModel';

describe('actors stats view model', () => {
  it('renders actor stats cards with fallback counts', () => {
    const html = buildActorStatsHtml({
      total: 9,
      byGender: { female: 6 },
      byCategory: { censored: 4 },
      blacklisted: 2,
      recentlyAdded: 1,
    });

    expect(html).toContain('data-filter="javdb"');
    expect(html).toContain('<div class="stat-value">9</div>');
    expect(html).toContain('女演员');
    expect(html).toContain('<div class="stat-value">0</div>');
    expect(html).toContain('本周新增');
  });

  // 两个数分开显示：一个数字里混两种含义，用户就会按其中一种去读
  it('JavDB 演员与直播平台主播是两张卡、两个数', () => {
    const html = buildActorStatsHtml({
      total: 12,
      javdbTotal: 10,
      streamerTotal: 2,
      byGender: { female: 6 },
      byCategory: { censored: 4 },
      blacklisted: 2,
      recentlyAdded: 1,
    });

    expect(html).toContain('JavDB 演员');
    expect(html).toContain('直播平台主播');
    expect(html).toContain('data-filter="streamer"');
    // JavDB 演员在前，且显示的是 10 而不是合计 12
    expect(html.indexOf('data-filter="javdb"')).toBeLessThan(html.indexOf('data-filter="streamer"'));
    expect(html).toMatch(/data-filter="javdb"[\s\S]*?<div class="stat-value">10<\/div>/);
    expect(html).toMatch(/data-filter="streamer"[\s\S]*?<div class="stat-value">2<\/div>/);
    expect(html).not.toContain('总演员数');
  });

  it('老口径没有两个数时：演员数回落总数，主播数为 0', () => {
    const html = buildActorStatsHtml({
      total: 7,
      byGender: {},
      byCategory: {},
      blacklisted: 0,
      recentlyAdded: 0,
    });

    expect(html).toMatch(/data-filter="javdb"[\s\S]*?<div class="stat-value">7<\/div>/);
    expect(html).toMatch(/data-filter="streamer"[\s\S]*?<div class="stat-value">0<\/div>/);
  });
});
