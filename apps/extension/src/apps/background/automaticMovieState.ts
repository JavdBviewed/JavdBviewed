/** 本机共享状态装配；身份事务内不等待网络、设置读取或WebCrypto。 */
import { readAutomaticMovieSnapshots, writeAutomaticMovieSnapshot } from '../../platform/storage/automaticMovieStateStore';
import { readProvenSourceMembers } from '../../features/workMetadata/provenSourceMembers';
import { canonicalSourceStateSnapshot, changeLocalMovieChoice, initialLocalMovie, projectAutomaticMovieState, sourceStateToken } from '../../features/workMetadata/automaticMovieState';
import { createSourceIdentityProfile } from '../shared/sourceIdentityProfile';
import { createContentSiteRegistry } from '../shared/siteRegistry';
import { getSettings } from '../../utils/storage';
import { findSourceLegacy } from './exactSourceLegacy';
import { listsGetAll } from '../../platform/storage/indexedDb';
import { isLocalMovieList, siteMovieKey, type SiteMovieRecord, type SiteMovieSingleRequest, type SiteMovieView } from '../../shared/protocols/siteMovie';
import type { AutomaticMovieSnapshot } from '../../shared/protocols/automaticMovieState';
const changed = () => new Error('作品来源或状态已变化，请刷新后重新选择');
async function resolver() {
  const profile = createSourceIdentityProfile(createContentSiteRegistry(await getSettings()));
  return (head: Parameters<typeof readProvenSourceMembers>[0], reader: Parameters<typeof readProvenSourceMembers>[1]) => readProvenSourceMembers(head, reader, profile);
}
async function excludeLegacy(groups: Map<string, AutomaticMovieSnapshot | null>): Promise<void> {
  const refs = new Map([...groups.values()].flatMap(group => group?.members.filter(m => m.ref.siteId === 'javdb').map(m => [siteMovieKey(m.ref), m.ref] as const) ?? []));
  if (!refs.size) return;
  const matches = await findSourceLegacy([...refs.values()]);
  for (const [key, group] of groups) if (group?.members.some(m => matches.has(siteMovieKey(m.ref)))) groups.set(key, null);
}
async function summary(snapshot: AutomaticMovieSnapshot) {
  const rows = snapshot.members.map(member => member.state ?? initialLocalMovie(member.ref));
  const { conflicts, ...state } = projectAutomaticMovieState(rows);
  return { ...state, updatedAt: Math.max(...rows.map(member => member.updatedAt)), group: { token: await sourceStateToken(snapshot), count: rows.length, conflicts } };
}
async function view(snapshot: AutomaticMovieSnapshot, ref: SiteMovieView['ref'], shared = summary(snapshot)): Promise<SiteMovieView> {
  const row = snapshot.members.find(member => siteMovieKey(member.ref) === siteMovieKey(ref))?.state ?? initialLocalMovie(ref);
  return { ref, bindingRevision: row.bindingRevision, ...await shared, authority: { kind: 'local' } };
}
export async function projectAutomaticMovieViews(views: SiteMovieView[]): Promise<SiteMovieView[]> {
  const eligible = views.filter(value => value.authority.kind === 'local' && value.bindingRevision === 0);
  if (!eligible.length) return views;
  const groups = await readAutomaticMovieSnapshots(eligible.map(value => value.ref), await resolver()); await excludeLegacy(groups);
  const summaries = new Map<AutomaticMovieSnapshot, ReturnType<typeof summary>>();
  return Promise.all(views.map(value => {
    const group = groups.get(siteMovieKey(value.ref));
    if (!group || value.authority.kind !== 'local') return value;
    let shared = summaries.get(group);
    if (!shared) { shared = summary(group); summaries.set(group, shared); }
    return view(group, value.ref, shared);
  }));
}
/** 调用方已持有跨页面关系锁，单来源回退与采集/恢复不能交叉扩张组。 */
export async function changeAutomaticMovie(request: SiteMovieSingleRequest, current: SiteMovieRecord): Promise<SiteMovieView | undefined> {
  if (!('expectedBindingRevision' in request)) return;
  const resolve = await resolver();
  const groups = await readAutomaticMovieSnapshots([request.ref], resolve); await excludeLegacy(groups);
  const snapshot = groups.get(siteMovieKey(request.ref));
  if (!snapshot) { if (request.expectedGroupToken) throw changed(); return; }
  if (current.bindingRevision !== request.expectedBindingRevision || request.expectedSourceRecordId || await sourceStateToken(snapshot) !== request.expectedGroupToken) throw changed();
  if (request.type === 'SITE_MOVIE:BIND' || request.type === 'SITE_MOVIE:UNBIND') return;
  if (request.type === 'SITE_MOVIE:SET_LIST' && !(await listsGetAll()).some(list => list.id === request.listId && isLocalMovieList(list))) throw new Error('本地清单已删除或不可用');
  const expected = canonicalSourceStateSnapshot(snapshot); const now = Date.now();
  const saved = await writeAutomaticMovieSnapshot(request.ref, resolve, live => {
    if (!live || canonicalSourceStateSnapshot(live) !== expected) throw changed();
    return live.members.map(member => changeLocalMovieChoice(member.state ?? initialLocalMovie(member.ref), request, now));
  });
  return view(saved, request.ref);
}

/** 在收藏/清单筛选之前读取共享选择，不能先按某个来源的旧值删掉候选。 */
export async function projectAutomaticMovieRecords(rows: SiteMovieRecord[]): Promise<Map<string, SiteMovieView>> {
  const views = await projectAutomaticMovieViews(rows.filter(row => !row.legacyRecordId).map(row => ({ ref: row.ref, status: row.status, updatedAt: row.updatedAt, bindingRevision: row.bindingRevision, authority: { kind: 'local' } })));
  return new Map(views.filter(value => value.group).map(value => [siteMovieKey(value.ref), value]));
}
