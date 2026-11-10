import { canResolveExactSource } from './exactSourceReference';
/** @file siteMovieLists.ts @description 同一本地清单中的旧影片与未关联来源，无按番号归并 @module features/workMetadata */
import { isLocalMovieList, type SiteMovieRecord } from '../../shared/protocols/siteMovie';
import type { SiteListPage, SiteListQuery } from '../../shared/protocols/siteMovieLists';
import type { ListRecord, VideoRecord } from '../../types';
interface Dependencies {
  projectAutomatic?(rows: SiteMovieRecord[]): Promise<Map<string, import('../../shared/protocols/siteMovie').SiteMovieView>>;
 findSourceLegacy?(refs: import('../../shared/protocols/siteMovie').SiteMovieRef[]): Promise<Map<string, VideoRecord | null>>;
 getList(id: string): Promise<ListRecord | undefined>;
 legacyPage(id: string, offset: number, limit: number): Promise<{ items: VideoRecord[]; hasMore: boolean }>;
 scan(after?: string): Promise<{ records: SiteMovieRecord[]; hasMore: boolean }>;
}
/** 实时分页；不声称跨两个数据库或并发改动下的固定快照。 */
export async function querySiteMovieList(query: SiteListQuery, deps: Dependencies): Promise<SiteListPage> {
 const list = await deps.getList(query.listId);
 if (!list || !isLocalMovieList(list)) throw new Error('本地清单已删除或不可用');
 const page: SiteListPage = { list: { id: list.id, name: list.name }, items: [], nextCursor: null };
 if (query.cursor?.stage !== 'source') {
  const offset = query.cursor?.offset ?? 0;
  const old = await deps.legacyPage(list.id, offset, query.limit);
  page.items.push(...old.items.filter(row => !row.deletedAt).map(row => ({ key: JSON.stringify(['legacy', row.id]), kind: 'legacy' as const, id: row.id, title: row.title || row.id, status: row.status })));
  if (old.hasMore) { page.nextCursor = { listId: list.id, stage: 'legacy', offset: offset + old.items.length }; return page; }
  if (page.items.length >= query.limit) { page.nextCursor = { listId: list.id, stage: 'source' }; return page; }
 }
 const batch = await deps.scan(query.cursor?.stage === 'source' ? query.cursor.after : undefined);
 const refs = batch.records.filter(canResolveExactSource).map(row => row.ref);
 const sources = refs.length && deps.findSourceLegacy ? await deps.findSourceLegacy(refs) : new Map<string, VideoRecord | null>();
 const automatic = deps.projectAutomatic ? await deps.projectAutomatic(batch.records) : new Map();
 let processed = 0;
 for (const row of batch.records) {
  processed++;
  const source = sources.get(row.key);
  const grouped = !row.legacyRecordId && !source ? automatic.get(row.key) : undefined;
  const included = grouped ? grouped.listIds?.includes(list.id) || grouped.group?.conflicts.lists.includes(list.id) : row.listIds?.includes(list.id);
  if (!row.legacyRecordId && !source && (!grouped || grouped.authority.kind === 'local') && included) page.items.push({ key: row.key, kind: 'source', ref: row.ref, title: row.title || row.ref.externalId, status: grouped ? grouped.status : row.status, bindingRevision: grouped?.bindingRevision ?? row.bindingRevision, ...(grouped?.group ? { group: grouped.group } : {}) });
  if (page.items.length >= query.limit) break;
 }
 if (processed && (processed < batch.records.length || batch.hasMore)) page.nextCursor = { listId: list.id, stage: 'source', after: batch.records[processed - 1].key };
 return page;
}
