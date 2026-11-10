/** @file SourceFavorites.tsx @description 不依赖来源采集结果的拓展收藏视图 @module apps/dashboard/pages/sources */
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Button } from '../../../../ui/primitives/Button/Button';
import { Card } from '../../../../ui/primitives/Card/Card';
import { EmptyState } from '../../../../ui/patterns/EmptyState/EmptyState';
import { sendRuntimeMessage } from '../../../../platform/browser/runtimeMessages';
import { requestLocalMovie } from '../../../../features/workMetadata/localMovieClient';
import type { SiteFavoriteItem, SiteFavoritePage, SiteFavoriteResponse } from '../../../../shared/protocols/siteMovieFavorites';
const statusLabels = { untracked: '未标记', browsed: '已浏览', want: '想看', viewed: '已看' };
type PageRequest = { after?: string; trail: Array<string | undefined> };
const FIRST: PageRequest = { trail: [] };
export function SourceFavorites({ refreshKey }: { refreshKey: unknown }): ReactElement {
  const [request, setRequest] = useState<PageRequest>(FIRST);
  const [loaded, setLoaded] = useState<{ request: PageRequest; page: SiteFavoritePage }>();
  const [busy, setBusy] = useState(true); const [error, setError] = useState('');
  const generation = useRef(0); const pending = useRef(false);
  useEffect(() => {
    const token = ++generation.current; pending.current = true; setBusy(true); setError('');
    void sendRuntimeMessage<SiteFavoriteResponse>({ type: 'SITE_MOVIE:QUERY_FAVORITES', limit: 25, ...(request.after ? { after: request.after } : {}) })
      .then(response => { if (!response?.success) throw new Error('read'); if (token === generation.current) setLoaded({ request, page: response.page }); })
      .catch(() => { if (token === generation.current) setError('收藏读取失败，当前列表已保留，请重试。'); })
      .finally(() => { if (token === generation.current) { pending.current = false; setBusy(false); } });
    return () => { generation.current++; };
  }, [request, refreshKey]);
  async function remove(item: SiteFavoriteItem): Promise<void> {
    if (pending.current) return;
    const token = generation.current; pending.current = true; setBusy(true); setError('');
    try {
      const result = await requestLocalMovie({ type: 'SITE_MOVIE:SET_FAVORITE', ref: item.ref, isFavorite: false, ...(item.group ? { expectedGroupToken: item.group.token } : {}), ...(item.expectedSourceRecordId ? { expectedSourceRecordId: item.expectedSourceRecordId } : {}), expectedBindingRevision: item.bindingRevision });
      if (token !== generation.current) return;
      if (!result.movie || result.movie.isFavorite !== false) throw new Error('unconfirmed');
      setRequest({ ...request });
    } catch { if (token === generation.current) setError('取消收藏未成功，请刷新状态后重试。'); }
    finally { if (token === generation.current) { pending.current = false; setBusy(false); } }
  }
  const items = loaded?.page.items ?? []; const next = loaded?.page.nextCursor;
  return <Card flat title="收藏影片" className="min-w-0" data-source-favorites
    actions={<Button size="sm" variant="secondary" disabled={busy} onClick={() => setRequest({ ...FIRST })}>刷新收藏</Button>}>
    <p className="mt-0 text-xs leading-6">在支持的新站页面收藏的影片会保留在这里。准确关联已有记录后，共用该记录的收藏；网站自身的收藏继续独立管理。</p>
    <p className="text-xs" role="status">{busy ? '正在读取收藏…' : `本页 ${items.length} 条`}</p>
    {error && <div role="alert" className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--color-danger)]">{error}<Button size="sm" variant="secondary" disabled={busy} onClick={() => setRequest({ ...request })}>重试</Button></div>}
    {!busy && !error && !items.length && <EmptyState title={next ? '这一页没有收藏' : '还没有收藏影片'} description={next ? '还有记录可继续查找。' : '在影片详情、列表卡片或来源资料详情中点击拓展收藏。'} />}
    <div className="flex flex-col gap-3">{items.map(item => <article key={item.key} className="flex min-w-0 flex-col items-start gap-3 rounded-[var(--radius-2)] border border-[var(--color-border)] p-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0 flex-1"><strong className="block break-words text-sm">{item.title || item.ref.externalId}</strong>
        <p className="mb-0 mt-1 break-all text-xs">{item.ref.siteId} · {item.ref.externalId} · {item.group?.conflicts.status || item.status === null ? '状态有分歧' : statusLabels[item.status]}{item.authority === 'legacy' ? ' · 已关联记录' : ''}</p>{item.group && <p className="mb-0 text-xs">{item.group.count} 个同作品来源 · 取消会应用到这组来源{item.group.conflicts.favorite ? ' · 收藏选择不一致' : ''}</p>}</div>
      <Button size="sm" variant="secondary" disabled={busy} onClick={() => void remove(item)} aria-label={`取消收藏 ${item.ref.externalId}`}>取消收藏</Button>
    </article>)}</div>
    <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-xs"><span>第 {(loaded?.request.trail.length ?? 0) + 1} 页</span><span className="flex gap-2">
      <Button size="sm" variant="secondary" disabled={busy || !loaded?.request.trail.length} onClick={() => {
        if (!loaded) return; const trail = loaded.request.trail; setRequest({ after: trail[trail.length - 1], trail: trail.slice(0, -1) });
      }}>上一页</Button>
      <Button size="sm" variant="secondary" disabled={busy || !next} onClick={() => { if (loaded && next) setRequest({ after: next, trail: [...loaded.request.trail, loaded.request.after] }); }}>下一页</Button>
    </span></div>
  </Card>;
}
