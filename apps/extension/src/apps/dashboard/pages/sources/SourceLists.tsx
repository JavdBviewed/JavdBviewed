/** @file SourceLists.tsx @description 本地清单统一浏览旧影片与独立来源成员 @module apps/dashboard/pages/sources */
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Button } from '../../../../ui/primitives/Button/Button';
import { Card } from '../../../../ui/primitives/Card/Card';
import { EmptyState } from '../../../../ui/patterns/EmptyState/EmptyState';
import { sendRuntimeMessage } from '../../../../platform/browser/runtimeMessages';
import { requestLocalMovie } from '../../../../features/workMetadata/localMovieClient';
import type { SiteListCursor, SiteListMember, SiteListPage, SiteListResponse } from '../../../../shared/protocols/siteMovieLists';
const labels = { untracked: '未标记', browsed: '已浏览', want: '想看', viewed: '已看' };
type Request = { listId: string; cursor?: SiteListCursor; trail: Array<SiteListCursor | undefined> };
export function SourceLists({ initialListId = '', refreshKey }: { initialListId?: string; refreshKey: unknown }): ReactElement {
 const [lists, setLists] = useState<Array<{ id: string; name: string }>>([]);const [optionsError, setOptionsError] = useState(false);const [reload, setReload] = useState(0);
 const [request, setRequest] = useState<Request>({ listId: initialListId, trail: [] });
 const [loaded, setLoaded] = useState<{ request: Request; page: SiteListPage }>();const [busy, setBusy] = useState(false);const [error, setError] = useState('');
 const generation = useRef(0);const pending = useRef(false);
 useEffect(() => { setRequest({ listId: initialListId, trail: [] }); }, [initialListId]);
 useEffect(() => {
  let cancelled = false;setOptionsError(false);
  void sendRuntimeMessage<SiteListResponse>({ type: 'SITE_LIST:OPTIONS' }).then(response => {
   if (!response?.success || !response.lists) throw new Error('options');
   if (!cancelled) setLists(response.lists);
  }).catch(() => { if (!cancelled) setOptionsError(true); });
  return () => { cancelled = true; };
 }, [reload, refreshKey]);
 useEffect(() => {
  const token = ++generation.current;setError('');pending.current = !!request.listId;setBusy(!!request.listId);
  if (!request.listId) { setLoaded(undefined);return; }
  void sendRuntimeMessage<SiteListResponse>({ type: 'SITE_LIST:QUERY', listId: request.listId, limit: 25, ...(request.cursor ? { cursor: request.cursor } : {}) })
   .then(response => { if (!response?.success || !response.page) throw new Error(response?.success === false ? response.error : '读取失败');if (token === generation.current) setLoaded({ request, page: response.page }); })
   .catch(cause => { if (token === generation.current) { const unavailable = cause instanceof Error && cause.message === '本地清单已删除或不可用';if (unavailable) setLoaded(undefined);setError(unavailable ? cause.message : '清单读取失败，已保留上次结果，请重试。'); } })
   .finally(() => { if (token === generation.current) { pending.current = false;setBusy(false); } });
  return () => { generation.current++; };
 }, [request, reload, refreshKey]);
 async function remove(member: SiteListMember): Promise<void> {
  if (pending.current || !loaded || loaded.request.listId !== request.listId) return;
  const token = generation.current;pending.current = true;setBusy(true);setError('');
  try {
   if (member.kind === 'source') {
    const result = await requestLocalMovie({ type: 'SITE_MOVIE:SET_LIST', ref: member.ref, ...(member.group ? { expectedGroupToken: member.group.token } : {}), listId: request.listId, included: false, expectedBindingRevision: member.bindingRevision });
    if (!Array.isArray(result.movie?.listIds) || result.movie.listIds.includes(request.listId)) throw new Error('unconfirmed');
   } else {
    const result = await sendRuntimeMessage<SiteListResponse>({ type: 'SITE_LIST:REMOVE_LEGACY', listId: request.listId, videoId: member.id });if (!result?.success) throw new Error('remove');
   }
   if (token === generation.current) setRequest({ ...request, cursor: undefined, trail: [] });
  } catch { if (token === generation.current) setError('移出清单未成功，请刷新状态后重试。'); }
  finally { if (token === generation.current) { pending.current = false;setBusy(false); } }
 }
 const current = loaded?.request.listId === request.listId ? loaded : undefined;const items = current?.page.items ?? [];const next = current?.page.nextCursor;
 return <Card flat title="本地清单影片" data-source-lists actions={<Button size="sm" variant="secondary" disabled={busy} onClick={() => setReload(x => x + 1)}>刷新清单</Button>}>
  <p className="mt-0 text-xs leading-6">同一清单中同时查看番号库影片和独立来源影片。移出清单不会删除影片，也不会改变观看状态。</p>
  <label className="flex flex-wrap items-center gap-3 text-xs">选择清单<select aria-label="选择本地清单" className="min-w-0 rounded border border-[var(--color-border)] bg-[var(--color-surface)] p-2" value={request.listId} onChange={e => setRequest({ listId: e.currentTarget.value, trail: [] })}>
   <option value="">请选择</option>{request.listId && !lists.some(list => list.id === request.listId) && <option value={request.listId}>当前清单</option>}{lists.map(list => <option key={list.id} value={list.id}>{list.name}</option>)}
  </select><a href="#tab-lists">打开收藏中心</a></label>
  {optionsError && <p role="alert" className="text-xs">清单选项读取失败，请点击刷新清单。</p>}
  {error && <div role="alert" className="my-3 flex flex-wrap items-center gap-3 text-xs text-[var(--color-danger)]">{error}<Button size="sm" variant="secondary" disabled={busy} onClick={() => setRequest({ ...request })}>重试</Button></div>}
  <p role="status" className="text-xs">{busy ? '正在读取清单…' : current ? `${current.page.list.name} · 本页 ${items.length} 部` : '选择清单后查看成员'}</p>
  {!busy && !error && request.listId && !items.length && <EmptyState title={next ? '这一页没有匹配影片' : '清单暂无影片'} description={next ? '后面还有来源记录，可继续翻页。' : '在新站影片详情或来源资料详情中选择本地清单。'} />}
  <div className="flex flex-col gap-3">{items.map(item => <article key={item.key} className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded border border-[var(--color-border)] p-3">
   <div className="min-w-0 flex-1"><strong className="break-words text-sm">{item.title}</strong><p className="mb-0 mt-1 break-all text-xs">{item.kind === 'legacy' ? `番号库 · ${item.id}` : `${item.ref.siteId} · ${item.ref.externalId}`} · {item.status === null || (item.kind === 'source' && item.group?.conflicts.status) ? '状态有分歧' : labels[item.status]}</p>{item.kind === 'source' && item.group && <p className="mb-0 text-xs">{item.group.count} 个同作品来源 · 移除会应用到这组来源{item.group.conflicts.lists.includes(request.listId) ? ' · 清单选择不一致' : ''}</p>}</div>
   <Button size="sm" variant="secondary" disabled={busy} aria-label={`移出清单 ${item.kind === 'legacy' ? item.id : item.ref.externalId}`} onClick={() => void remove(item)}>移出清单</Button>
  </article>)}</div>
  {current && <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-xs"><span>第 {current.request.trail.length + 1} 页</span><span className="flex gap-2">
   <Button size="sm" variant="secondary" disabled={busy || !current.request.trail.length} onClick={() => { const trail = current.request.trail;setRequest({ ...current.request, cursor: trail[trail.length - 1], trail: trail.slice(0, -1) }); }}>上一页</Button>
   <Button size="sm" variant="secondary" disabled={busy || !next} onClick={() => { if (next) setRequest({ ...current.request, cursor: next, trail: [...current.request.trail, current.request.cursor] }); }}>下一页</Button>
  </span></div>}
 </Card>;
}
