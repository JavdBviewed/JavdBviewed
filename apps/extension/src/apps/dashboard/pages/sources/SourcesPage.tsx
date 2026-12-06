/** @file SourcesPage.tsx @description 多站点来源资料检索及详情入口 @module apps/dashboard/pages/sources */
import { useEffect, useState, type FormEvent, type ReactElement } from 'react';
import { Button } from '../../../../ui/primitives/Button/Button';
import { Card } from '../../../../ui/primitives/Card/Card';
import { EmptyState } from '../../../../ui/patterns/EmptyState/EmptyState';
import { Input } from '../../../../ui/primitives/Input/Input';
import { PageHeader } from '../../../../ui/patterns/PageHeader/PageHeader';
import { sendRuntimeMessage } from '../../../../platform/browser/runtimeMessages';
import { VIDEO_SITE_IDS } from '../../../../features/siteSupport/domain/dataKinds';
import type { SourceMovieCursor, SourceMoviePage, SourceMovieReadResponse } from '../../../../shared/protocols/sourceMovieQuery';
import { SourceLists } from './SourceLists';
import { parseSourceListHash } from '../../../../shared/utils/siteListNavigation';
import { SourceFavorites } from './SourceFavorites';
import { SourceBackup } from './SourceBackup';
import { SourceDetail } from './SourceDetail';
import { SourceSubscriptions } from '../../components/SourceSubscriptions';

type PageRequest = { query: string; siteId: string; cursor?: SourceMovieCursor; trail: Array<SourceMovieCursor | undefined> };
const FIRST_PAGE: PageRequest = { query: '', siteId: '', trail: [] };

export function SourcesPage({ isActive = true }: { isActive?: boolean }): ReactElement {
  const [mode, setMode] = useState<'sources' | 'favorites' | 'lists' | 'subscriptions' | 'discoveries'>(location.hash === '#tab-sources/subscriptions' ? 'subscriptions' : location.hash === '#tab-sources/discoveries' ? 'discoveries' : parseSourceListHash(location.hash) ? 'lists' : 'sources');
  const [listRoute, setListRoute] = useState(parseSourceListHash(location.hash));
  useEffect(() => {
    const change = () => { const route = parseSourceListHash(location.hash);setListRoute(route);if (route) setMode('lists');else if (location.hash === '#tab-sources/subscriptions') setMode('subscriptions');else if (location.hash === '#tab-sources/discoveries') setMode('discoveries'); };
    window.addEventListener('hashchange', change);return () => window.removeEventListener('hashchange', change);
  }, []);
  const [query, setQuery] = useState('');
  const [siteId, setSiteId] = useState('');
  const [attempt, setAttempt] = useState<PageRequest>(FIRST_PAGE);
  const [loaded, setLoaded] = useState<{ request: PageRequest; page: SourceMoviePage }>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);

  useEffect(() => {
    if (!isActive) return;
    let cancelled = false;
    setBusy(true); setError(false);
    void (async () => {
      try {
        const response = await sendRuntimeMessage<SourceMovieReadResponse>({
          type: 'SOURCE_MOVIE:QUERY', query: attempt.query, siteId: attempt.siteId, limit: 25,
          ...(attempt.cursor ? { cursor: attempt.cursor } : {}),
        });
        if (cancelled) return;
        if (!response?.success || !('page' in response)) throw new Error('read failed');
        // 页码、结果和筛选一次提交；失败保留上一页，重试沿原请求。
        setLoaded({ request: attempt, page: response.page });
        setSelectedKey(null);
      } catch { if (!cancelled) setError(true); }
      finally { if (!cancelled) setBusy(false); }
    })();
    return () => { cancelled = true; };
  }, [isActive, attempt]);

  function search(event: FormEvent): void {
    event.preventDefault();
    setAttempt({ query: query.trim().toLowerCase(), siteId: siteId.trim().toLowerCase(), trail: [] });
  }
  const items = loaded?.page.items ?? [];
  const nextCursor = loaded?.page.nextCursor;
  const sites = [...new Set([...VIDEO_SITE_IDS, ...items.map(item => item.ref.siteId)])];
  return (
    <div className="mx-auto flex w-full min-w-0 max-w-[1440px] flex-col gap-5 p-5" data-source-library-page>
      <PageHeader title="来源资料" description="查看浏览时保存的各站影片资料，保留各自的标题、演员和发行信息。" />
      {isActive && <SourceBackup onImported={() => setAttempt({ ...FIRST_PAGE })} />}
      <div className="flex flex-wrap gap-2" aria-label="来源资料视图">
        <Button variant={mode === 'sources' ? 'primary' : 'secondary'} aria-pressed={mode === 'sources'} onClick={() => setMode('sources')}>已保存资料</Button>
        <Button variant={mode === 'favorites' ? 'primary' : 'secondary'} aria-pressed={mode === 'favorites'} onClick={() => setMode('favorites')}>扩展收藏</Button>
        <Button variant={mode === 'lists' ? 'primary' : 'secondary'} aria-pressed={mode === 'lists'} onClick={() => setMode('lists')}>本地清单</Button>
        <Button variant={mode === 'subscriptions' ? 'primary' : 'secondary'} aria-pressed={mode === 'subscriptions'} onClick={() => setMode('subscriptions')}>演员订阅</Button>
        <Button variant={mode === 'discoveries' ? 'primary' : 'secondary'} aria-pressed={mode === 'discoveries'} onClick={() => setMode('discoveries')}>新发现</Button>
      </div>
      {mode === 'subscriptions' || mode === 'discoveries' ? isActive && <SourceSubscriptions key={mode} mode={mode} refreshKey={attempt} /> : mode === 'lists' ? isActive && <SourceLists initialListId={listRoute?.listId} refreshKey={attempt} /> : mode === 'favorites' ? isActive && <SourceFavorites refreshKey={attempt} /> : <>
      <Card flat className="min-w-0" title="查找来源资料">
        <form className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[minmax(0,1fr)_160px_auto_auto]" onSubmit={search}>
          <label className="min-w-0 flex-1 text-xs font-semibold">番号或标题
            <Input aria-label="搜索来源资料" type="search" value={query} onChange={e => setQuery(e.currentTarget.value)} maxLength={256} />
          </label>
          <label className="min-w-0 text-xs font-semibold">站点
            <Input aria-label="筛选站点" list="source-site-options" value={siteId} onChange={e => setSiteId(e.currentTarget.value)} placeholder="全部站点" maxLength={64} />
            <datalist id="source-site-options">{sites.map(site => <option key={site} value={site} />)}</datalist>
          </label>
          <Button type="submit" disabled={busy}>搜索</Button>
          <Button variant="secondary" disabled={busy} onClick={() => setAttempt({ ...attempt })}>刷新</Button>
        </form>
      </Card>
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(320px,0.85fr)]">
        <Card flat className="min-w-0" title="已保存来源">
          <p className="m-0 mb-3 text-xs" role="status">{busy ? '读取中…' : `本页 ${items.length} 条`}</p>
          {error && <div className="mb-3 flex items-center justify-between gap-3 text-[var(--color-danger)]" role="alert">
            <span>来源资料读取失败，请重新搜索或重试</span>
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => setAttempt({ ...attempt })}>重试</Button>
          </div>}
          {!busy && !error && items.length === 0 && <EmptyState
            title={nextCursor ? '这一页没有匹配资料' : loaded?.request.query || loaded?.request.siteId ? '没有匹配的来源资料' : '还没有保存的来源资料'}
            description={nextCursor ? '仍有资料可继续查找。' : '可调整搜索条件，或打开支持的影片详情页保存资料。'} />}
          <div className="flex flex-col gap-2">{items.map(item => {
            const label = `${item.code || '未识别番号'} · ${item.title || item.ref.externalId}`;
            return <button key={item.key} type="button" aria-label={label} aria-pressed={selectedKey === item.key}
              className={`!flex !h-auto min-w-0 !flex-col !items-start gap-1 !whitespace-normal rounded-[var(--radius-2)] border p-3 text-left text-[var(--color-fg)] ${selectedKey === item.key ? 'border-[var(--color-primary)] bg-[var(--color-bg-hover)]' : 'border-[var(--color-border)] bg-[var(--color-surface)]'}`}
              onClick={() => setSelectedKey(item.key)}>
              <strong className="block break-words text-sm">{label}</strong>
              <span className="mt-1 block break-all text-xs text-[var(--color-fg-muted)]">{item.ref.siteId} · {item.ref.externalId} · {item.localeHint === 'und' ? '未标明语言' : item.localeHint}</span>
            </button>;
          })}</div>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-xs">
            <span>第 {(loaded?.request.trail.length ?? 0) + 1} 页</span>
            <span className="flex gap-2">
              <Button size="sm" variant="secondary" disabled={busy || !loaded?.request.trail.length} onClick={() => {
                if (!loaded) return;
                const trail = loaded.request.trail;
                setAttempt({ ...loaded.request, cursor: trail[trail.length - 1], trail: trail.slice(0, -1) });
              }}>上一页</Button>
              <Button size="sm" variant="secondary" disabled={busy || !nextCursor} onClick={() => {
                if (loaded && nextCursor) setAttempt({ ...loaded.request, cursor: nextCursor, trail: [...loaded.request.trail, loaded.request.cursor] });
              }}>下一页</Button>
            </span>
          </div>
        </Card>
        <Card flat className="min-w-0" title="资料详情">
          {isActive && selectedKey ? <SourceDetail key={selectedKey} sourceKey={selectedKey} />
            : <EmptyState title="选择一条来源资料" description="查看保存的字段，或管理这条来源的拓展状态与已有记录关联。" />}
        </Card>
      </div>
      </>}
    </div>
  );
}
