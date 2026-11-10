import type { SourceIdentityResolution } from '../../../../shared/protocols/sourceIdentity';
import { SourceIdentitySummary } from './SourceIdentitySummary';
/** @file SourceDetail.tsx @description 准确来源详情读取及安全链接展示 @module apps/dashboard/pages/sources */
import { useEffect, useState, type ReactElement } from 'react';
import { Button } from '../../../../ui/primitives/Button/Button';
import { MediaCover } from '../../../../ui/primitives/MediaCover/MediaCover';
import { sendRuntimeMessage } from '../../../../platform/browser/runtimeMessages';
import { SOURCE_FIELD_NAMES, sourcePublicUrl, type SourceMovieHead } from '../../../../shared/protocols/sourceMovie';
import type { SourceMovieReadResponse } from '../../../../shared/protocols/sourceMovieQuery';
import { SourceMovieActions } from './SourceMovieActions';
import { SOURCE_FIELD_LABELS } from './sourceFieldLabels';
import { SourceProjectionPanel } from './SourceProjectionPanel';
export function SourceDetail({ sourceKey }: { sourceKey: string }): ReactElement {
  const [identity, setIdentity] = useState<SourceIdentityResolution>();
  const [head, setHead] = useState<SourceMovieHead | null>();
  const [error, setError] = useState(false);
  const [bindingRefresh,setBindingRefresh] = useState(0);
  const [retry, setRetry] = useState(0);
  const [coverVisible, setCoverVisible] = useState(false);
  useEffect(() => {
    let cancelled = false;
    setError(false); setHead(undefined); setIdentity(undefined);
    void (async () => {
      try {
        const response = await sendRuntimeMessage<SourceMovieReadResponse>({ type: 'SOURCE_MOVIE:GET', key: sourceKey });
        if (!response?.success || !('head' in response) || response.head && response.head.key !== sourceKey) throw new Error('read failed');
        if (!cancelled) { setHead(response.head); setIdentity(response.identity); }
      } catch { if (!cancelled) setError(true); }
    })();
    return () => { cancelled = true; };
  }, [sourceKey, retry]);
  if (error) return <div role="alert">来源资料读取失败 <Button size="sm" onClick={() => setRetry(n => n + 1)}>重试详情</Button></div>;
  if (head === undefined) return <p role="status">正在读取资料…</p>;
  if (head === null) return <p role="status">这份资料已不存在，请刷新列表。</p>;
  const cover = head.fields.coverUrl?.value;
  return <div className="flex flex-col gap-4">
    <p className="m-0 break-all text-xs">{head.ref.siteId} · {head.ref.externalId} · {head.localeHint === 'und' ? '页面未标明语言' : `页面语言：${head.localeHint}`}</p>
    {sourcePublicUrl(head.sourceUrl) && <a className="text-[var(--color-primary)] underline" href={head.sourceUrl} target="_blank" rel="noopener noreferrer">打开来源页面</a>}
    {sourcePublicUrl(cover) && (coverVisible
      ? <MediaCover imageUrl={cover} showPlayHint={false} hoverZoom={false} alt="来源封面" />
      : <Button size="sm" variant="secondary" onClick={() => setCoverVisible(true)}>显示封面</Button>)}
    <dl className="m-0 grid gap-2 text-sm">{SOURCE_FIELD_NAMES.map(name => {
      const field = head.fields[name]; if (!field || name === 'coverUrl') return null;
      const value = Array.isArray(field.value) ? field.value.map(entity => entity.name).join('、')
        : name === 'durationMinutes' ? `${field.value} 分钟` : String(field.value);
      return <div key={name} className="grid grid-cols-[80px_minmax(0,1fr)] gap-3 border-t border-[var(--color-border)] pt-2">
        <dt>{SOURCE_FIELD_LABELS[name]}</dt><dd className="m-0 break-words text-[var(--color-fg)]">{value}
          <span className="ml-2 text-xs text-[var(--color-fg-subtle)]">{field.coverage === 'partial' ? '部分资料' : '完整资料'}</span>
        </dd>
      </div>;
    })}</dl>
    <p className="m-0 text-xs">最后保存：{new Date(head.observedAt).toLocaleString()}</p>
    {identity && <SourceIdentitySummary identity={identity} />}
    <SourceMovieActions key={head.key} head={head} onBindingChanged={()=>setBindingRefresh(value=>value+1)} />
    <SourceProjectionPanel key={`projection-${head.key}`} sourceKey={head.key} refreshKey={bindingRefresh}/>
  </div>;
}
