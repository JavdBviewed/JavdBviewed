/** 新站演员订阅和发现列表，共用分页与显式操作反馈。 */
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Button } from '../../../../ui/primitives/Button/Button';
import { Card } from '../../../../ui/primitives/Card/Card';
import { EmptyState } from '../../../../ui/patterns/EmptyState/EmptyState';
import { sendRuntimeMessage } from '../../../../platform/browser/runtimeMessages';
import type { SourceSubscription, SourceSubscriptionRequest, SourceSubscriptionResponse } from '../../../../shared/protocols/sourceSubscription';
type PageRequest = { after?: string; trail: Array<string | undefined> };
export function SourceSubscriptions({ mode, refreshKey }: { mode: 'subscriptions' | 'discoveries'; refreshKey: unknown }): ReactElement {
  const [request, setRequest] = useState<PageRequest>({ trail: [] });
  const [filter, setFilter] = useState<'all' | 'unread' | 'hidden'>('unread');
  const [loaded, setLoaded] = useState<{ request: PageRequest; data: Extract<SourceSubscriptionResponse, { success: true }> }>();
  const [loading, setLoading] = useState(true);const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState<SourceSubscription>();
  const [message, setMessage] = useState('');const [error, setError] = useState('');const [loadError, setLoadError] = useState('');
  const mounted = useRef(true);const pending = useRef(false);
  useEffect(() => { mounted.current = true;return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    let cancelled = false;setLoading(true);setLoadError('');
    void sendRuntimeMessage<SourceSubscriptionResponse>({ type: mode === 'subscriptions' ? 'SOURCE_SUBSCRIPTION:LIST' : 'SOURCE_SUBSCRIPTION:WORKS', ...(mode === 'discoveries' ? { filter } : {}), ...(request.after ? { after: request.after } : {}) })
      .then(response => { if (!response?.success) throw new Error('read');if (!cancelled) setLoaded({ request, data: response }); })
      .catch(() => { if (!cancelled) setLoadError('列表读取失败，已有结果保留，请刷新重试。'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [mode, request, filter, refreshKey]);
  async function action(input: SourceSubscriptionRequest, subscription?: SourceSubscription) {
    if (pending.current && input.type !== 'SOURCE_SUBSCRIPTION:STOP') return;
    const stopping = input.type === 'SOURCE_SUBSCRIPTION:STOP';
    if (!stopping) { pending.current = true;setBusy(true); }
    if (input.type === 'SOURCE_SUBSCRIPTION:SCAN') { setScanning(subscription);setMessage('正在检查演员页面，完成后会保存新发现和进度。'); }
    setError('');
    try {
      const response = await sendRuntimeMessage<SourceSubscriptionResponse>(input);
      if (!mounted.current) return;
      if (!response?.success) { setMessage('');setRequest(value => ({ ...value }));setError(response && !response.success ? response.error : '操作失败，请刷新后重试。');return; }
      setMessage(response.notice ?? '已保存');setRequest(value => ({ ...value }));
    } catch { if (mounted.current) { setMessage('');setRequest(value => ({ ...value }));setError('操作未完成，已保存的进度保留。刷新后可继续检查。'); } }
    finally { if (!stopping) { pending.current = false;if (mounted.current) { setBusy(false);setScanning(undefined); } } }
  }
  function change(item: SourceSubscription, enabled: boolean, removed: boolean) {
    void action({ type: 'SOURCE_SUBSCRIPTION:SET', ref: item.ref, name: item.name, url: item.url, enabled, removed, expectedRevision: item.revision });
  }
  const disabled = busy || loading;const next = loaded?.data.next;
  const items = mode === 'subscriptions' ? loaded?.data.subscriptions : loaded?.data.works;
  return <Card flat title={mode === 'subscriptions' ? '演员订阅' : '新发现'} data-source-subscriptions={mode}>
    <p className="mt-0 text-xs leading-6 text-[var(--color-fg-muted)]">{mode === 'subscriptions' ? '在支持的演员页订阅后，可在这里检查作品。每次最多检查10页，进度自动保存。暂停或取消会保留已有发现。JavDB 原有订阅仍在新作品中心管理。' : '同一站点的影片保留所有订阅来源。已读和隐藏不会因再次发现而重置；不同站点的作品暂时分别展示。'}</p>
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <Button size="sm" variant="secondary" disabled={loading} onClick={() => setRequest(value => ({ ...value }))}>刷新列表</Button>
      {mode === 'discoveries' && <label className="text-xs">显示 <select aria-label="发现筛选" value={filter} disabled={disabled} className="rounded border border-[var(--color-border)] bg-[var(--color-bg-elevated)] p-2 text-[var(--color-fg)]" onChange={e => { setFilter(e.target.value as typeof filter);setRequest({ trail: [] }); }}><option value="unread">未读</option><option value="all">全部可见</option><option value="hidden">已隐藏</option></select></label>}
      {scanning && <Button size="sm" variant="secondary" onClick={() => void action({ type: 'SOURCE_SUBSCRIPTION:STOP', ref: scanning.ref, expectedRevision: scanning.revision })}>停止本次检查</Button>}
    </div>
    {loading && <p role="status" className="text-xs">正在读取…</p>}
    {message && <p role="status" className="text-xs leading-6">{message}</p>}
    {(error || loadError) && <p role="alert" className="text-xs leading-6">{error || loadError}</p>}
    {!loading && !error && !loadError && !items?.length && <EmptyState title={next ? '本页没有符合条件的记录' : mode === 'subscriptions' ? '还没有新站演员订阅' : '暂时没有符合条件的发现'} description={next ? '可以继续查看下一页。' : mode === 'subscriptions' ? '打开 JavBus 演员页，点击“订阅演员”。' : '检查订阅后在这里查看作品，也可以切换筛选。'} />}
    <div className="flex flex-col gap-3">
      {mode === 'subscriptions' ? loaded?.data.subscriptions?.map(item => <article key={item.key} className="min-w-0 rounded-[var(--radius-2)] border border-[var(--color-border)] p-3">
        <a className="break-words text-sm font-semibold" href={item.url} target="_blank" rel="noopener noreferrer">{item.name}</a>
        <p className="my-2 break-all text-xs text-[var(--color-fg-muted)]">{item.ref.siteId} · {item.enabled ? '已订阅' : '已暂停'} · {item.scan ? `已检查 ${item.scan.pages} 页${item.scan.status === 'partial' ? '，可继续' : '，本轮完成'}` : '尚未检查'}</p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={disabled || !item.enabled} onClick={() => void action({ type: 'SOURCE_SUBSCRIPTION:SCAN', ref: item.ref, expectedRevision: item.revision, restart: false }, item)}>{item.scan?.status === 'partial' ? '继续检查' : '检查作品'}</Button>
          {item.scan && <Button size="sm" variant="secondary" disabled={disabled || !item.enabled} onClick={() => void action({ type: 'SOURCE_SUBSCRIPTION:SCAN', ref: item.ref, expectedRevision: item.revision, restart: true }, item)}>从第一页重新检查</Button>}
          <Button size="sm" variant="secondary" disabled={disabled} onClick={() => change(item, !item.enabled, false)}>{item.enabled ? '暂停订阅' : '恢复订阅'}</Button>
          <Button size="sm" variant="secondary" disabled={disabled} onClick={() => change(item, false, true)}>取消订阅</Button>
        </div>
      </article>) : loaded?.data.works?.map(item => <article key={item.key} className="min-w-0 rounded-[var(--radius-2)] border border-[var(--color-border)] p-3">
        <a className="block break-words text-sm font-semibold" href={item.movie.sourceUrl} target="_blank" rel="noopener noreferrer">{typeof item.movie.fields.title?.value === 'string' ? item.movie.fields.title.value : item.movie.ref.externalId}</a>
        <p className="my-2 break-words text-xs text-[var(--color-fg-muted)]">{item.movie.ref.siteId} · {typeof item.movie.fields.code?.value === 'string' ? item.movie.fields.code.value : item.movie.ref.externalId} · {item.isRead ? '已读' : '未读'} · 来源：{item.sources.map(source => source.name).join('、')}</p>
        <div className="flex flex-wrap gap-2">{(['isRead', 'isHidden'] as const).map(field => <Button key={field} size="sm" variant="secondary" disabled={disabled} onClick={() => void action({ type: 'SOURCE_SUBSCRIPTION:STATE', key: item.key, field, value: !item[field], expectedRevision: item.stateRevision })}>{field === 'isRead' ? item.isRead ? '标为未读' : '标为已读' : item.isHidden ? '恢复显示' : '隐藏'}</Button>)}</div>
      </article>)}
    </div>
    <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-xs"><span>第 {(loaded?.request.trail.length ?? 0) + 1} 页</span><span className="flex gap-2">
      <Button size="sm" variant="secondary" disabled={disabled || !loaded?.request.trail.length} onClick={() => { if (loaded) { const trail = loaded.request.trail;setRequest({ after: trail.at(-1), trail: trail.slice(0, -1) }); } }}>上一页</Button>
      <Button size="sm" variant="secondary" disabled={disabled || !next} onClick={() => { if (loaded && next) setRequest({ after: next, trail: [...loaded.request.trail, loaded.request.after] }); }}>下一页</Button>
    </span></div>
  </Card>;
}
