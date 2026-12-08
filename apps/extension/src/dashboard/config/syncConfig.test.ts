import { describe, expect, it } from 'vitest';
import {
  SYNC_OPTIONS,
  getSyncTypeDisplayName,
  isSyncTypeSupported,
  isValidSyncType,
} from './syncConfig';

/**
 * 这张表只剩两列：type（同步类型）与 title（界面显示名）。
 * 以前还锁着 id / description / icon / color / enabled 六列「全字段」，
 * 但这六列在仓里没有任何读者——界面早就不按 SYNC_OPTIONS 画格子了，
 * 锁一群没人读的字段等于替死代码发护身符（12-08 清理）。
 * 现在锁的是真东西：类型词表本身、顺序、以及每个类型的中文名。
 */
describe('数据同步配置：同步类型词表', () => {
  it('同步类型词表与顺序（同步记录/菜单的既有顺序）', () => {
    expect(SYNC_OPTIONS.map((o) => o.type)).toEqual([
      'all',
      'viewed',
      'want',
      'actors',
      'lists',
      'series',
      'labels',
      'makers',
      'directors',
    ]);
  });

  it('每个类型的界面显示名逐条锁定', () => {
    expect(SYNC_OPTIONS.map((o) => [o.type, o.title])).toEqual([
      ['all', '已观看+想看'],
      ['viewed', '已观看'],
      ['want', '想看'],
      ['actors', '演员'],
      ['lists', '清单'],
      ['series', '系列'],
      ['labels', '番号'],
      ['makers', '片商'],
      ['directors', '導演'],
    ]);
  });

  it("'all' 的名字必须同时说出两份名单（12-08 裁决：不能只写「全部」）", () => {
    expect(getSyncTypeDisplayName('all')).toContain('已观看');
    expect(getSyncTypeDisplayName('all')).toContain('想看');
  });

  it('makers/directors 通过类型判定', () => {
    expect(isSyncTypeSupported('makers')).toBe(true);
    expect(isSyncTypeSupported('directors')).toBe(true);
    expect(isValidSyncType('makers')).toBe(true);
    expect(isValidSyncType('directors')).toBe(true);
  });

  it('零消费者的出口不许写回来', async () => {
    const mod = await import('./syncConfig');
    expect(mod).not.toHaveProperty('getSyncOptionByType');
    expect(mod).not.toHaveProperty('getEnabledSyncOptions');
  });
});