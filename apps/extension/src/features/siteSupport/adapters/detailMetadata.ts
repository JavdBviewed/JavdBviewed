/** @file detailMetadata.ts @description 详情明确标签字段与来源实体引用，缺失不伪造空集合 @module features/siteSupport */
import type { MovieSnapshot, SiteContext } from '../domain/types';
import { SOURCE_ENTITY_FIELDS, type SourceEntity, type SourceEntityKind } from '../../../shared/protocols/sourceMovie';
import { validCalendarDate, parseDurationMinutes } from '../../../shared/utils/sourceMetadata';
import { safeHttpUrl, sourceText } from './pageValues';
export type EntityRoutes = Partial<Record<SourceEntityKind, string>>;
export interface DetailLabels { releaseDate: RegExp; durationMinutes: RegExp; actors: RegExp; directors: RegExp; makers: RegExp; publishers: RegExp; series: RegExp; genres: RegExp }
export function resolveEntityRoute(url: URL, siteId: string, routes: EntityRoutes): SourceEntity['ref'] | null {
  if (url.search || url.hash || url.username || url.password) return null;
  const segments = url.pathname.split('/').filter(Boolean);
  // 语言前缀可选：AVMOO 实体链接随站点语言带 ja|tw|cn|en 前缀，JavDB/JavBus 无；一律去掉再匹配实体段。
  if (['en', 'ja', 'ko', 'tw', 'cn'].includes(segments[0])) segments.shift();
  if (segments.length !== 2 || !/^[a-z0-9][a-z0-9._-]*$/i.test(segments[1])) return null;
  const kind = (Object.keys(routes) as SourceEntityKind[]).find(kind => routes[kind] === segments[0]);
  return kind ? { siteId, kind, externalId: segments[1] } : null;
}
function entities(nodes: Element[], context: SiteContext, kind: SourceEntityKind, resolve: (url: URL) => SourceEntity['ref'] | null): SourceEntity[] | undefined {
  const result = new Map<string, SourceEntity>();
  for (const node of nodes) {
    const url = safeHttpUrl(node.getAttribute('href'), context.origin);
    const ref = url && url.origin === context.origin ? resolve(url) : null;
    if (!ref || ref.kind !== kind || !url) continue;
    const name = sourceText(node) || node.querySelector('img')?.getAttribute('title')?.trim() || '';
    if (!name || name.length > 1024) return undefined;
    const previous = result.get(ref.externalId); if (previous && previous.name !== name) return undefined;
    result.set(ref.externalId, { ref, name, url: url.href });
  }
  return result.size > 0 && result.size <= 256 ? [...result.values()].sort((a,b) => a.ref.externalId < b.ref.externalId ? -1 : a.ref.externalId > b.ref.externalId ? 1 : 0) : undefined;
}
export function readDetailMetadata(options: {
  context: SiteContext; root: Element; rowSelector: string; labelSelector: string; valueSelector?: string; labels: DetailLabels; routes: EntityRoutes; actorContainers?: Element[]; resolveEntityRef?: (url: URL) => SourceEntity['ref'] | null;
}): Partial<MovieSnapshot> {
  const { context, root, labels, routes } = options;
  const result: Partial<MovieSnapshot> = {};
  const rows = [...root.querySelectorAll(options.rowSelector)];
  const find = (label: RegExp) => {
    const matches = rows.filter(row => label.test(sourceText(row.matches(options.labelSelector) ? row : row.querySelector(options.labelSelector))));
    return matches.length === 1 ? matches[0] : undefined;
  };
  const text = (row: Element | undefined) => {
    if (!row) return '';
    if (options.valueSelector) return sourceText(row.querySelector(options.valueSelector));
    const clone = row.cloneNode(true) as Element; clone.querySelector(options.labelSelector)?.remove(); return sourceText(clone);
  };
  const date = text(find(labels.releaseDate)); if (validCalendarDate(date)) result.releaseDate = { value: date, coverage: 'complete' };
  const minutes = parseDurationMinutes(text(find(labels.durationMinutes))); if (minutes !== undefined) result.durationMinutes = { value: minutes, coverage: 'complete' };
  for (const field of Object.keys(SOURCE_ENTITY_FIELDS) as (keyof typeof SOURCE_ENTITY_FIELDS)[]) {
    const row = find(labels[field]);
    // JavBus 的分类标签本身为 p.header，值只在紧随其后的无标签 p 内。
    const valueRow = row?.matches(options.labelSelector)
      && row.nextElementSibling?.matches('p')
      && !row.nextElementSibling.matches(options.labelSelector)
      && !row.nextElementSibling.querySelector(options.labelSelector)
      ? row.nextElementSibling : row;
    const anchors = field === 'actors' && options.actorContainers?.length
      ? options.actorContainers.flatMap(container => [...container.querySelectorAll('a[href]')])
      : [...(valueRow?.querySelectorAll('a[href]') ?? [])];
    const value = entities(anchors, context, SOURCE_ENTITY_FIELDS[field], options.resolveEntityRef
      ?? (url => resolveEntityRoute(url, context.siteId, routes)));
    // 可见链接是局部来源资料；未抓到完整性证据时不声称完整演员/分类名单。
    if (value) result[field] = { value, coverage: 'partial' };
  }
  return result;
}
