import { canResolveExactSource } from './exactSourceReference';
/**
 * @file localMovieService.ts
 * @description 来源本地状态与用户明确关联的旧记录服务
 * @module features/workMetadata
 */
import { isLocalMovieList, validateSiteMovieListIds, siteMovieKey, type SiteMovieRecord, type SiteMovieRef, type SiteMovieRequest, type SiteMovieSingleRequest, type SiteMovieResult, type SiteMovieView, type SiteMovieMedia, type SiteMovieSharedInfo } from '../../shared/protocols/siteMovie';
import { normalizeMediaStateOverrides } from '../media';
import type { ListRecord, VideoRecord, VideoStatus } from '../../types';
export type SourceLegacyMutation = Extract<SiteMovieSingleRequest, { type: 'SITE_MOVIE:SET_STATUS' | 'SITE_MOVIE:SET_FAVORITE' | 'SITE_MOVIE:SET_LIST' }>;
interface Dependencies {
  withRelationWrite?<T>(work: () => Promise<T>): Promise<T>;
  findSourceLegacy?(refs: SiteMovieRef[]): Promise<Map<string, VideoRecord | null>>;
  patchSourceLegacy?(ref: SiteMovieRef, id: string, request: SourceLegacyMutation): Promise<VideoRecord>;
  getLists(): Promise<ListRecord[]>;
  setLegacyList(id: string, listId: string, included: boolean): Promise<VideoRecord>;
  readMedia(records: VideoRecord[]): Promise<Map<string, SiteMovieMedia>>;
  readMany(refs: SiteMovieRef[]): Promise<(SiteMovieRecord | undefined)[]>;
  getLegacyMany(ids: string[]): Promise<(VideoRecord | undefined)[]>;
  read(ref: SiteMovieRef): Promise<SiteMovieRecord | undefined>;
  update(ref: SiteMovieRef, mutate: (previous: SiteMovieRecord | undefined) => SiteMovieRecord): Promise<SiteMovieRecord>;
  getLegacy(id: string): Promise<VideoRecord | undefined>;
  searchLegacy(query: string): Promise<VideoRecord[]>;
  setLegacyFavorite(id: string, isFavorite: boolean): Promise<VideoRecord>;
  setLegacyStatus(id: string, status: VideoStatus): Promise<VideoRecord>;
}
export function createLocalMovieService(deps: Dependencies) {
  // 同一来源的关联/取消/状态命令串行，避免跨库操作读到中途变化的关联。
  const pending = new Map<string, Promise<unknown>>();
  const initial = (ref: SiteMovieRef): SiteMovieRecord => ({ key: siteMovieKey(ref), schemaVersion: 1, ref, status: 'untracked', updatedAt: 0, bindingRevision: 0 });
  function assertBinding(record: SiteMovieRecord, revision: number): void {
    if (record.bindingRevision !== revision) throw new Error('关联已变化，请重新读取后操作');
  }
  function sharedInfo(record: VideoRecord): SiteMovieSharedInfo {
    const strings = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && !!item.trim()) : [];
    return { isFavorite: record.isFavorite === true, tags: strings(record.tags), userTags: strings(record.userTags),
      ...(typeof record.notes === 'string' && record.notes ? { notes: record.notes } : {}),
      ...(typeof record.userNotes === 'string' && record.userNotes ? { userNotes: record.userNotes } : {}),
      ...(typeof record.userRating === 'number' && Number.isFinite(record.userRating) ? { userRating: record.userRating } : {}),
    };
  }
  async function resolveSources(records: SiteMovieRecord[]): Promise<Map<string, VideoRecord | null>> {
    const refs = records.filter(canResolveExactSource).map(record => record.ref);
    return refs.length && deps.findSourceLegacy ? deps.findSourceLegacy(refs) : new Map();
  }
  async function views(records: SiteMovieRecord[], includeDetails: boolean, saved?: VideoRecord, resolved?: Map<string, VideoRecord | null>): Promise<SiteMovieView[]> {
    const sources = resolved ?? await resolveSources(records);
    const effective = records.map(record => {
      const source = canResolveExactSource(record) ? sources.get(record.key) : undefined;
      return source ? { ...record, legacyRecordId: source.id } : record;
    });

    const ids = [...new Set(records.flatMap(record => record.legacyRecordId ? [record.legacyRecordId] : []))];
    const existing = ids.length ? await deps.getLegacyMany(ids) : [];
    const known = new Map(existing.filter((record): record is VideoRecord => !!record).map(record => [record.id, record]));
    for (const source of sources.values()) if (source) known.set(source.id, source);
    if (saved) known.set(saved.id, saved);
    const active = [...known.values()].filter(record => !record.deletedAt);
    let media = new Map<string, SiteMovieMedia>();
    if (active.length) {
      try { media = await deps.readMedia(active); } catch { /* 附加读取失败不能否定已经成功的状态保存。 */ }
    }
    return effective.map((record, index) => {
      const derived = !records[index].legacyRecordId && !!record.legacyRecordId;
      const base = { ref: record.ref, bindingRevision: record.bindingRevision, updatedAt: record.updatedAt, ...(sources.get(record.key) === null && canResolveExactSource(records[index]) ? { identityConflict: true as const } : {}) };
      if (!record.legacyRecordId) return { ...base, status: record.status, listIds: record.listIds ?? [], isFavorite: record.isFavorite === true, authority: { kind: 'local' } };
      const old = known.get(record.legacyRecordId);
      if (!old || old.deletedAt) return { ...base, status: null, isFavorite: null, listIds: null, authority: { kind: 'unavailable', legacyRecordId: record.legacyRecordId, ...(derived ? { via: 'same-source' as const } : {}) } };
      const pinned = normalizeMediaStateOverrides(old.mediaStateOverrides);
      const fallback: SiteMovieMedia = { state: 'unavailable', ...(pinned ? { pinned } : {}) };
      return { ...base, status: old.status, listIds: old.listIds ?? [], isFavorite: old.isFavorite === true, updatedAt: old.updatedAt,
        authority: { kind: 'legacy', legacyRecordId: old.id, title: old.title, ...(derived ? { via: 'same-source' as const } : {}) },
        media: media.get(old.id) ?? fallback,
        ...(includeDetails ? { shared: sharedInfo(old) } : {}),
      };
    });
  }
  async function view(record: SiteMovieRecord, saved?: VideoRecord, includeDetails = true, resolved?: Map<string, VideoRecord | null>): Promise<SiteMovieView> {
    return (await views([record], includeDetails, saved, resolved))[0];
  }
  async function executeOne(request: SiteMovieSingleRequest, includeDetails: boolean): Promise<SiteMovieResult> {
    if (request.type === 'SITE_MOVIE:SEARCH') {
      const matches = await deps.searchLegacy(request.query);
      return { candidates: matches.filter(x => !x.deletedAt).slice(0, 20).map(x => ({ id: x.id, title: x.title, status: x.status, ...(x.videoCode ? { videoCode: x.videoCode } : {}) })) };
    }
    const current = (await deps.read(request.ref)) ?? initial(request.ref);
    if (request.type === 'SITE_MOVIE:GET_LISTS') return { movie: await view(current, undefined, includeDetails), lists: (await deps.getLists()).filter(isLocalMovieList).map(({ id, name }) => ({ id, name })) };
    if (request.type === 'SITE_MOVIE:GET') return { movie: await view(current, undefined, includeDetails) };
    assertBinding(current, request.expectedBindingRevision);
    const sources = await resolveSources([current]);
    const match = canResolveExactSource(current) ? sources.get(current.key) : undefined;
    const source = match || undefined;
    if ((source?.id ?? undefined) !== request.expectedSourceRecordId) throw new Error('原站对应记录已变化，请重新读取后操作');
    if (source && (request.type === 'SITE_MOVIE:SET_STATUS' || request.type === 'SITE_MOVIE:SET_FAVORITE' || request.type === 'SITE_MOVIE:SET_LIST')) {
      if (source.deletedAt) throw new Error('原站对应记录已删除，请先解除关联');
      if (!deps.patchSourceLegacy) throw new Error('原站对应记录暂不可修改');
      const saved = await deps.patchSourceLegacy(request.ref, source.id, request);
      return { movie: await view(current, saved, includeDetails, sources) };
    }
    if (request.type === 'SITE_MOVIE:SET_LIST' && !(await deps.getLists()).some(list => list.id === request.listId && isLocalMovieList(list))) throw new Error('本地清单已删除或不可用');
    if ((request.type === 'SITE_MOVIE:SET_STATUS' || request.type === 'SITE_MOVIE:SET_FAVORITE' || request.type === 'SITE_MOVIE:SET_LIST') && current.legacyRecordId) {
      const old = await deps.getLegacy(current.legacyRecordId);
      if (!old || old.deletedAt) throw new Error('关联记录已删除或不存在，请先解除关联');
      const saved = request.type === 'SITE_MOVIE:SET_STATUS'
        ? await deps.setLegacyStatus(current.legacyRecordId, request.status)
        : request.type === 'SITE_MOVIE:SET_FAVORITE' ? await deps.setLegacyFavorite(current.legacyRecordId, request.isFavorite)
        : await deps.setLegacyList(current.legacyRecordId, request.listId, request.included);
      return { movie: await view(current, saved, includeDetails) };
    }
    if (request.type === 'SITE_MOVIE:BIND') {
      const old = await deps.getLegacy(request.legacyRecordId);
      if (!old || old.deletedAt) throw new Error('关联记录已删除或不存在');
    }
    const saved = await deps.update(request.ref, previous => {
      const next = { ...(previous ?? initial(request.ref)) };
      assertBinding(next, request.expectedBindingRevision);
      if (request.type === 'SITE_MOVIE:SET_STATUS') {
        next.status = request.status;
        if (request.title) next.title = request.title;
      } else if (request.type === 'SITE_MOVIE:SET_LIST') {
        const ids = new Set(next.listIds ?? []);
        if (request.included) ids.add(request.listId); else ids.delete(request.listId);
        next.listIds = [...ids]; validateSiteMovieListIds(next.listIds);
        if (request.title) next.title = request.title;
      } else if (request.type === 'SITE_MOVIE:SET_FAVORITE') {
        if (next.isFavorite !== request.isFavorite) {
          next.isFavorite = request.isFavorite;
          if (request.isFavorite) next.favoritedAt = Date.now();
        }
        if (request.title) next.title = request.title;
      } else {
        if (next.bindingRevision >= Number.MAX_SAFE_INTEGER) throw new Error('关联版本超出范围');
        next.bindingRevision += 1;
        if (request.type === 'SITE_MOVIE:BIND') next.legacyRecordId = request.legacyRecordId;
        else delete next.legacyRecordId;
      }
      next.updatedAt = Date.now(); return next;
    });
    return { movie: await view(saved, undefined, includeDetails) };
  }
  async function readMany(refs: SiteMovieRef[]): Promise<SiteMovieResult> {
    const records = (await deps.readMany(refs)).map((record, i) => record ?? initial(refs[i]));
    return { movies: await views(records, false) };
  }
  return {
    execute(request: SiteMovieRequest, options: { includeShared?: boolean } = {}): Promise<SiteMovieResult> {
      const refs = request.type === 'SITE_MOVIE:GET_MANY'
        ? [...new Map(request.refs.map(ref => [siteMovieKey(ref), ref])).values()] : [request.ref];
      const keys = refs.map(siteMovieKey);
      // 批读与同一来源的已有/后续写入顺序一致；两个数据库不宣称跨库原子快照。
      const work = Promise.all(keys.map(key => pending.get(key)?.catch(() => {})))
        .then(() => {
          const run = () => request.type === 'SITE_MOVIE:GET_MANY' ? readMany(refs) : executeOne(request, options.includeShared !== false);
          // 生产装配的跨页面锁覆盖关联读取到写入完成，也与备份新增关联互斥。
          return 'expectedBindingRevision' in request && deps.withRelationWrite ? deps.withRelationWrite(run) : run();
        });
      for (const key of keys) pending.set(key, work);
      void work.finally(() => { for (const key of keys) if (pending.get(key) === work) pending.delete(key); }).catch(() => {});
      return work;
    },
  };
}
