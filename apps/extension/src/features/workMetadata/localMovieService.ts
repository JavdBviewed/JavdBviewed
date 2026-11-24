import { changeLocalMovieChoice } from './automaticMovieState';
import { canResolveExactSource } from './exactSourceReference';
/**
 * @file localMovieService.ts
 * @description 来源本地状态与用户明确关联的旧记录服务
 * @module features/workMetadata
 */
import { isLocalMovieList, siteMovieKey, type SiteMovieRecord, type SiteMovieRef, type SiteMovieRequest, type SiteMovieSingleRequest, type SiteMovieResult, type SiteMovieView, type SiteMovieMedia, type SourceMovieCandidate } from '../../shared/protocols/siteMovie';
import { legacyMovieView } from './legacyMovieView';
import type { AutomaticMovieChange } from './automaticMovieService';
import type { ListRecord, VideoRecord, VideoStatus } from '../../types';
export type SourceLegacyMutation = Extract<SiteMovieSingleRequest, { type: 'SITE_MOVIE:SET_STATUS' | 'SITE_MOVIE:SET_FAVORITE' | 'SITE_MOVIE:SET_LIST' }>;
interface Dependencies {
  searchSourceTargets?(query: string, anchor: SiteMovieRef): Promise<SourceMovieCandidate[]>;
  sourceExists?(ref: SiteMovieRef): Promise<boolean>;
  projectAutomatic?(views: SiteMovieView[], includeDetails: boolean): Promise<SiteMovieView[]>;
  changeAutomatic?(request: SiteMovieSingleRequest, current: SiteMovieRecord, includeDetails: boolean): Promise<AutomaticMovieChange>;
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
  /** 记录页行内删除（SITE_MOVIE:DELETE）：物理删行；上行墓碑由存储层默认分支负责。可选以兼容既有仅读/写替身 */
  remove?(ref: SiteMovieRef): Promise<boolean>;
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
    const result: SiteMovieView[] = effective.map((record, index) => {
      const derived = !records[index].legacyRecordId && !!record.legacyRecordId;
      const base = { ref: record.ref, bindingRevision: record.bindingRevision, updatedAt: record.updatedAt, ...(sources.get(record.key) === null && canResolveExactSource(records[index]) ? { identityConflict: true as const } : {}) };
      if (!record.legacyRecordId) return { ...base, status: record.status, listIds: record.listIds ?? [], isFavorite: record.isFavorite === true, ...(record.categories && record.categories.length ? { categories: [...record.categories] } : {}), authority: { kind: 'local' } };
      const old = known.get(record.legacyRecordId);
      return legacyMovieView(base, record.legacyRecordId, old, media.get(record.legacyRecordId), includeDetails, derived ? 'same-source' : undefined);
    });
    return deps.projectAutomatic ? deps.projectAutomatic(result, includeDetails) : result;
  }
  async function view(record: SiteMovieRecord, saved?: VideoRecord, includeDetails = true, resolved?: Map<string, VideoRecord | null>): Promise<SiteMovieView> {
    return (await views([record], includeDetails, saved, resolved))[0];
  }
  async function executeOne(request: SiteMovieSingleRequest, includeDetails: boolean): Promise<SiteMovieResult> {
    if (request.type === 'SITE_MOVIE:SEARCH_SOURCES') return { sourceCandidates: await deps.searchSourceTargets?.(request.query, request.ref) ?? [] };
    if (request.type === 'SITE_MOVIE:SEARCH') {
      const matches = await deps.searchLegacy(request.query);
      return { candidates: matches.filter(x => !x.deletedAt).slice(0, 20).map(x => ({ id: x.id, title: x.title, status: x.status, ...(x.videoCode ? { videoCode: x.videoCode } : {}) })) };
    }
    // 原站写与日志由路由在后台单独处理，不进入本地状态写路径。
    if (request.type === 'SITE_MOVIE:WRITE_NATIVE_FAVORITE' || request.type === 'SITE_MOVIE:READ_NATIVE_JOURNAL') return {};
    // 删除只作用于站点行本身，必须在绑定断言之前返回（DELETE 不带 expectedBindingRevision，落到下面会被误拒）。
    if (request.type === 'SITE_MOVIE:DELETE') {
      if (!deps.remove) throw new Error('站点记录删除暂不可用');
      await deps.remove(request.ref);
      return {};
    }
    const current = (await deps.read(request.ref)) ?? initial(request.ref);
    if (request.type === 'SITE_MOVIE:GET_LISTS') return { movie: await view(current, undefined, includeDetails), lists: (await deps.getLists()).filter(isLocalMovieList).map(({ id, name }) => ({ id, name })) };
    if (request.type === 'SITE_MOVIE:GET') return { movie: await view(current, undefined, includeDetails) };
    assertBinding(current, request.expectedBindingRevision);
    const automatic = await deps.changeAutomatic?.(request, current, includeDetails);
    if (automatic && automatic !== 'relation-validated') return { movie: automatic };
    const sources = await resolveSources([current]);
    const match = canResolveExactSource(current) ? sources.get(current.key) : undefined;
    const source = match || undefined;
    if (automatic !== 'relation-validated' && (source?.id ?? undefined) !== request.expectedSourceRecordId) throw new Error('原站对应记录已变化，请重新读取后操作');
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
    if (request.type === 'SITE_MOVIE:BIND_SOURCE') {
      const target = await deps.read(request.targetRef);
      if (!target && !await deps.sourceExists?.(request.targetRef)) throw new Error('目标来源不存在，请重新选择');
      if ((target?.bindingRevision ?? 0) !== request.expectedTargetBindingRevision || siteMovieKey(request.ref) !== siteMovieKey(request.targetRef) && (target?.legacyRecordId || target?.sourceTarget && siteMovieKey(target.sourceTarget) !== siteMovieKey(request.targetRef))) throw new Error('目标来源关联已变化，请重新选择');
    }
    const saved = await deps.update(request.ref, previous => {
      const next = { ...(previous ?? initial(request.ref)) };
      assertBinding(next, request.expectedBindingRevision);
      if (request.type === 'SITE_MOVIE:SET_STATUS' || request.type === 'SITE_MOVIE:SET_FAVORITE' || request.type === 'SITE_MOVIE:SET_LIST') {
        return changeLocalMovieChoice(next, request, Date.now());
      } else {
        if (next.bindingRevision >= Number.MAX_SAFE_INTEGER) throw new Error('关联版本超出范围');
        next.bindingRevision += 1;
        delete next.sourceTarget; delete next.legacyRecordId;
        if (request.type === 'SITE_MOVIE:BIND') next.legacyRecordId = request.legacyRecordId;
        if (request.type === 'SITE_MOVIE:BIND_SOURCE') next.sourceTarget = structuredClone(request.targetRef);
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
