/**
 * @file localMovieService.ts
 * @description 来源本地状态与用户明确关联的旧记录服务
 * @module features/workMetadata
 */
import { siteMovieKey, type SiteMovieRecord, type SiteMovieRef, type SiteMovieRequest, type SiteMovieSingleRequest, type SiteMovieResult, type SiteMovieView } from '../../shared/protocols/siteMovie';
import type { VideoRecord, VideoStatus } from '../../types';
interface Dependencies {
  readMany(refs: SiteMovieRef[]): Promise<(SiteMovieRecord | undefined)[]>;
  getLegacyMany(ids: string[]): Promise<(VideoRecord | undefined)[]>;
  read(ref: SiteMovieRef): Promise<SiteMovieRecord | undefined>;
  update(ref: SiteMovieRef, mutate: (previous: SiteMovieRecord | undefined) => SiteMovieRecord): Promise<SiteMovieRecord>;
  getLegacy(id: string): Promise<VideoRecord | undefined>;
  searchLegacy(query: string): Promise<VideoRecord[]>;
  setLegacyStatus(id: string, status: VideoStatus): Promise<VideoRecord>;
}
export function createLocalMovieService(deps: Dependencies) {
  // 同一来源的关联/取消/状态命令串行，避免跨库操作读到中途变化的关联。
  const pending = new Map<string, Promise<unknown>>();
  const initial = (ref: SiteMovieRef): SiteMovieRecord => ({ key: siteMovieKey(ref), schemaVersion: 1, ref, status: 'untracked', updatedAt: 0, bindingRevision: 0 });
  function assertBinding(record: SiteMovieRecord, revision: number): void {
    if (record.bindingRevision !== revision) throw new Error('关联已变化，请重新读取后操作');
  }
  async function view(record: SiteMovieRecord, known?: Map<string, VideoRecord | undefined>): Promise<SiteMovieView> {
    if (!record.legacyRecordId) return { ref: record.ref, status: record.status, bindingRevision: record.bindingRevision, updatedAt: record.updatedAt, authority: { kind: 'local' } };
    const old = known ? known.get(record.legacyRecordId) : await deps.getLegacy(record.legacyRecordId);
    return { ref: record.ref, status: old && !old.deletedAt ? old.status : null, updatedAt: old?.updatedAt ?? record.updatedAt, bindingRevision: record.bindingRevision,
      authority: { kind: old && !old.deletedAt ? 'legacy' : 'unavailable', legacyRecordId: record.legacyRecordId, title: old?.title } };
  }
  async function executeOne(request: SiteMovieSingleRequest): Promise<SiteMovieResult> {
    if (request.type === 'SITE_MOVIE:SEARCH') {
      const matches = await deps.searchLegacy(request.query);
      return { candidates: matches.filter(x => !x.deletedAt).slice(0, 20).map(x => ({ id: x.id, title: x.title, status: x.status, ...(x.videoCode ? { videoCode: x.videoCode } : {}) })) };
    }
    const current = (await deps.read(request.ref)) ?? initial(request.ref);
    if (request.type === 'SITE_MOVIE:GET') return { movie: await view(current) };
    assertBinding(current, request.expectedBindingRevision);
    if (request.type === 'SITE_MOVIE:SET_STATUS' && current.legacyRecordId) {
      const old = await deps.getLegacy(current.legacyRecordId);
      if (!old || old.deletedAt) throw new Error('关联记录已删除或不存在，请先解除关联');
      const saved = await deps.setLegacyStatus(current.legacyRecordId, request.status);
      return { movie: { ref: request.ref, status: saved.status, updatedAt: saved.updatedAt, bindingRevision: current.bindingRevision,
        authority: { kind: 'legacy', legacyRecordId: saved.id, title: saved.title } } };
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
      } else {
        if (next.bindingRevision >= Number.MAX_SAFE_INTEGER) throw new Error('关联版本超出范围');
        next.bindingRevision += 1;
        if (request.type === 'SITE_MOVIE:BIND') next.legacyRecordId = request.legacyRecordId;
        else delete next.legacyRecordId;
      }
      next.updatedAt = Date.now(); return next;
    });
    return { movie: await view(saved) };
  }
  async function readMany(refs: SiteMovieRef[]): Promise<SiteMovieResult> {
    const records = (await deps.readMany(refs)).map((record, i) => record ?? initial(refs[i]));
    const ids = [...new Set(records.flatMap(record => record.legacyRecordId ? [record.legacyRecordId] : []))];
    const legacy = ids.length ? await deps.getLegacyMany(ids) : [];
    const known = new Map(ids.map((id, i) => [id, legacy[i]]));
    return { movies: await Promise.all(records.map(record => view(record, known))) };
  }
  return {
    execute(request: SiteMovieRequest): Promise<SiteMovieResult> {
      const refs = request.type === 'SITE_MOVIE:GET_MANY'
        ? [...new Map(request.refs.map(ref => [siteMovieKey(ref), ref])).values()] : [request.ref];
      const keys = refs.map(siteMovieKey);
      // 批读与同一来源的已有/后续写入顺序一致；两个数据库不宣称跨库原子快照。
      const work = Promise.all(keys.map(key => pending.get(key)?.catch(() => {})))
        .then(() => request.type === 'SITE_MOVIE:GET_MANY' ? readMany(refs) : executeOne(request));
      for (const key of keys) pending.set(key, work);
      void work.finally(() => { for (const key of keys) if (pending.get(key) === work) pending.delete(key); }).catch(() => {});
      return work;
    },
  };
}
