/**
 * @file mediaStateChipResolver.ts
 * @description 「已入库 / 真实已看」两枚牌子的取数口径（12-04 修「默认打开番号库一枚牌都不画」）。
 *
 * 番号库有两条取数路径，牌子必须走同一个判定入口、同一把记录主键（getMediaStateRecordKey）：
 * - 全量滤（用户选了「已入库/真实已看」，或系列/标签等走本地过滤）：行就在整表数据源里，查整表命中映射；
 * - 翻页取数（默认视图，server 模式）：这一页的行不一定在整表数据源里——
 *   首页统计并进来的站点行更是压根不在旧库表内，所以按「当前这一页的行」现算一份命中。
 *
 * 这里只读判定，不做任何「把资料库结论写回 record.status」的事：牌子是资料库判出来的显示，
 * 不是存储态；也不为翻页另造一套键。
 * @module dashboard/records
 */
import type { VideoRecord } from '../../../types';
import { getMediaStateRecordKey, type MediaStateHit } from './mediaStateFilterModel';

/** 命中来源（由媒体库状态运行时提供）：整表映射 + 按一批行现算；索引没就位一律返回 null。 */
export interface MediaStateHitSource {
  /** 整表命中映射（全量滤那条路用）。 */
  getHits: () => ReadonlyMap<string, MediaStateHit> | null;
  /** 按传入的这批行现算命中（翻页取数那条路用），主键与 getHits 同源。 */
  getHitsForRecords: (records: readonly VideoRecord[]) => ReadonlyMap<string, MediaStateHit> | null;
}

export interface CreateMediaStateChipResolverOptions {
  /** 现在走的是不是翻页取数那条路。 */
  isServerModeActive: () => boolean;
  /** 翻页取数当前这一页的行（含并进主表的站点行）。 */
  getPageRecords: () => readonly VideoRecord[];
  /** 命中来源；索引运行时还没建好时返回 null（这一帧一行牌子都不画）。 */
  getSource: () => MediaStateHitSource | null;
}

export interface MediaStateChipResolver {
  /** 这一行该画哪枚牌子：null = 没命中，或还没得判。 */
  getMediaStateHit: (record: VideoRecord) => MediaStateHit | null;
}

export function createMediaStateChipResolver(
  options: CreateMediaStateChipResolverOptions,
): MediaStateChipResolver {
  const getMediaStateHit = (record: VideoRecord): MediaStateHit | null => {
    const source = options.getSource();
    if (!source) return null;
    const key = getMediaStateRecordKey(record);
    if (!key) return null;

    if (!options.isServerModeActive()) {
      const hits = source.getHits();
      return hits ? hits.get(key) ?? null : null;
    }

    const pageHits = source.getHitsForRecords(options.getPageRecords());
    return pageHits ? pageHits.get(key) ?? null : null;
  };

  return { getMediaStateHit };
}
