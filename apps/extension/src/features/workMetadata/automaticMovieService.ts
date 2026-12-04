/** 自动组只读投影与显式操作；旧记录权威和新域选择不相互搬写。 */
import { canonicalSourceStateSnapshot, changeLocalMovieChoice, initialLocalMovie, projectAutomaticMovieState, sourceStateToken } from './automaticMovieState';
import { legacyMovieView } from './legacyMovieView';
import { isLocalMovieList, siteMovieKey, type SiteMovieRecord, type SiteMovieRef, type SiteMovieSingleRequest, type SiteMovieView, type SiteMovieMedia } from '../../shared/protocols/siteMovie';
import type { AutomaticMovieSnapshot } from '../../shared/protocols/automaticMovieState';
import type { ListRecord, VideoRecord } from '../../types';
import type { SourceLegacyMutation } from './localMovieService';
export type AutomaticMovieChange = SiteMovieView | 'relation-validated' | undefined;
interface Dependencies {
  readSnapshots(refs: SiteMovieRef[]): Promise<Map<string, AutomaticMovieSnapshot | null>>;
  writeSnapshot(ref: SiteMovieRef, mutate: (current: AutomaticMovieSnapshot | null) => SiteMovieRecord[]): Promise<AutomaticMovieSnapshot>;
  findLegacy(refs: SiteMovieRef[]): Promise<Map<string, VideoRecord | null>>;
  patchLegacy(ref: SiteMovieRef, id: string, request: SourceLegacyMutation, guardRefs: SiteMovieRef[]): Promise<VideoRecord>;
  getLists(): Promise<ListRecord[]>;
  readMedia(records: VideoRecord[]): Promise<Map<string, SiteMovieMedia>>;
}
type Bridge = { kind: 'none' } | { kind: 'conflict' } | { kind: 'target'; ref: SiteMovieRef; record: VideoRecord };
const changed = () => new Error('作品来源或状态已变化，请刷新后重新选择');
const legacyRefs = (snapshot: AutomaticMovieSnapshot) => snapshot.members.filter(m => m.ref.siteId === 'javdb' && !m.state?.legacyRecordId && (!m.state?.sourceTarget ? !m.state?.bindingRevision : siteMovieKey(m.state.sourceTarget) === siteMovieKey(m.ref))).map(m => m.ref);
function bridge(snapshot: AutomaticMovieSnapshot, matches: Map<string, VideoRecord | null>): Bridge {
  let target: Extract<Bridge, { kind: 'target' }> | undefined;
  for (const ref of legacyRefs(snapshot)) {
    const record = matches.get(siteMovieKey(ref));
    if (record === null || record && target && record.id !== target.record.id) return { kind: 'conflict' };
    if (record) target = { kind: 'target', ref, record };
  }
  return target ?? { kind: 'none' };
}
const tokenInput = (snapshot: AutomaticMovieSnapshot, old: Bridge) => old.kind === 'target'
  ? { snapshot, legacy: { ref: old.ref, id: old.record.id } } : snapshot;
const eligible = (view: SiteMovieView) => view.authority.kind === 'local' || view.authority.via !== undefined;
export function createAutomaticMovieService(deps: Dependencies) {
  async function load(refs: SiteMovieRef[]) {
    const groups = await deps.readSnapshots(refs);
    const candidates = new Map([...groups.values()].flatMap(group => group ? legacyRefs(group).map(ref => [siteMovieKey(ref), ref] as const) : []));
    const matches = candidates.size ? await deps.findLegacy([...candidates.values()]) : new Map<string, VideoRecord | null>();
    return { groups, matches };
  }
  async function oldMedia(records: VideoRecord[]) {
    try { return records.length ? await deps.readMedia(records.filter(record => !record.deletedAt)) : new Map<string, SiteMovieMedia>(); }
    catch { return new Map<string, SiteMovieMedia>(); }
  }
  async function summary(snapshot: AutomaticMovieSnapshot, old: Bridge) {
    const rows = snapshot.members.map(member => member.state ?? initialLocalMovie(member.ref));
    const { conflicts, ...state } = projectAutomaticMovieState(rows);
    return { ...state, updatedAt: Math.max(...rows.map(row => row.updatedAt)), group: {
      token: await sourceStateToken(tokenInput(snapshot, old)), count: snapshot.subjects?.length ?? rows.length, ...(snapshot.subjects?.some(subject => subject.state?.sourceTarget) ? { basis: snapshot.members.length > 1 ? 'proven-identity' as const : 'explicit-source' as const } : {}),
      conflicts: old.kind === 'target' ? { status: false, favorite: false, lists: [] } : conflicts,
    } };
  }
  function view(snapshot: AutomaticMovieSnapshot, ref: SiteMovieRef, old: Bridge, shared: Awaited<ReturnType<typeof summary>>, media: Map<string, SiteMovieMedia>, includeDetails: boolean): SiteMovieView {
    const row = (snapshot.subjects ?? snapshot.members).find(member => siteMovieKey(member.ref) === siteMovieKey(ref))?.state ?? initialLocalMovie(ref);
    const base = { ref, bindingRevision: row.bindingRevision, updatedAt: row.updatedAt };
    if (old.kind === 'target') return { ...legacyMovieView(base, old.record.id, old.record, media.get(old.record.id), includeDetails, 'proven-identity'), group: shared.group };
    return { ...base, ...shared, authority: { kind: 'local' } };
  }
  async function projectViews(values: SiteMovieView[], includeDetails = true): Promise<SiteMovieView[]> {
    const refs = values.filter(eligible).map(value => value.ref);
    if (!refs.length) return values;
    const { groups, matches } = await load(refs);
    const media = await oldMedia([...new Map([...matches.values()].filter((row): row is VideoRecord => !!row).map(row => [row.id, row])).values()]);
    const summaries = new Map<AutomaticMovieSnapshot, ReturnType<typeof summary>>();
    return Promise.all(values.map(async value => {
      const snapshot = groups.get(siteMovieKey(value.ref));
      if (!snapshot || !eligible(value)) return value;
      const current = (snapshot.subjects ?? snapshot.members).find(member => siteMovieKey(member.ref) === siteMovieKey(value.ref));
      if ((current?.state?.bindingRevision ?? 0) !== value.bindingRevision) return value;
      const old = bridge(snapshot, matches);
      if (old.kind === 'conflict') return { ...value, identityConflict: true as const };
      let shared = summaries.get(snapshot);
      if (!shared) { shared = summary(snapshot, old); summaries.set(snapshot, shared); }
      return view(snapshot, value.ref, old, await shared, media, includeDetails);
    }));
  }
  /** 调用方持有关系锁；生产采集/关联/恢复都不能在验证与旧库patch间换组。 */
  async function change(request: SiteMovieSingleRequest, current: SiteMovieRecord, includeDetails = true): Promise<AutomaticMovieChange> {
    if (!('expectedBindingRevision' in request)) return;
    const { groups, matches } = await load([request.ref]);
    const snapshot = groups.get(siteMovieKey(request.ref));
    const old = snapshot ? bridge(snapshot, matches) : { kind: 'none' as const };
    if (!snapshot || old.kind === 'conflict') { if (request.expectedGroupToken) throw changed(); return; }
    // 旧记录桥接写入必须带展示的proof组token核对；纯来源侧写入无token时仍受bindingRevision与写时活组快照核对保护。
    const token = await sourceStateToken(tokenInput(snapshot, old));
    const tokenOk = old.kind === 'target' ? request.expectedGroupToken === token : request.expectedGroupToken === undefined || request.expectedGroupToken === token;
    if (current.bindingRevision !== request.expectedBindingRevision || request.expectedSourceRecordId !== (old.kind === 'target' ? old.record.id : undefined) || !tokenOk) throw changed();
    if (request.type === 'SITE_MOVIE:BIND' || request.type === 'SITE_MOVIE:BIND_SOURCE' || request.type === 'SITE_MOVIE:UNBIND') return 'relation-validated';
    if (old.kind === 'target') {
      if (old.record.deletedAt) throw new Error('关联记录已删除或不存在，请先解除关联');
      const shared = await summary(snapshot, old);
      // 旧库同一写事务核全部准确引用；只对旧记录执行一次patch，不双写新域状态。
      const saved = await deps.patchLegacy(old.ref, old.record.id, request, legacyRefs(snapshot));
      return view(snapshot, request.ref, { ...old, record: saved }, shared, await oldMedia([saved]), includeDetails);
    }
    if (request.type === 'SITE_MOVIE:SET_LIST' && !(await deps.getLists()).some(list => list.id === request.listId && isLocalMovieList(list))) throw new Error('本地清单已删除或不可用');
    // 详情页自动录入带 automatic 标记；用户手点/收藏/清单入口不带，仍按「一次明确选择更新该维所有成员」整组一起改。
    const autoRecord = request.type === 'SITE_MOVIE:SET_STATUS' && request.automatic === true;
    const expected = canonicalSourceStateSnapshot(snapshot); const now = Date.now();
    const saved = await deps.writeSnapshot(request.ref, live => {
      if (!live || canonicalSourceStateSnapshot(live) !== expected) throw changed();
      // 写事务要求 next 与 current.members 等长等键，因此跳过的成员回填原行而不是减行；
      // updatedAt>0 即该成员已有明确选择（含用户手点），自动录入不得改写它。
      return live.members.map(member => {
        const previous = member.state ?? initialLocalMovie(member.ref);
        if (autoRecord && member.state !== null && member.state.updatedAt > 0) return previous;
        return changeLocalMovieChoice(previous, request, now);
      });
    });
    return view(saved, request.ref, old, await summary(saved, old), new Map(), includeDetails);
  }
  return { projectViews, change };
}
