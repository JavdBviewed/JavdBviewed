/** 展示已确认来源的字段差异；所有操作均为只读。 */
import { useEffect, useState, type ReactElement } from 'react';
import { Button } from '../../../../ui/primitives/Button/Button';
import { sendRuntimeMessage } from '../../../../platform/browser/runtimeMessages';
import { SOURCE_FIELD_NAMES, sourcePublicUrl, type SourceFieldName } from '../../../../shared/protocols/sourceMovie';
import type { SourceMovieReadResponse } from '../../../../shared/protocols/sourceMovieQuery';
import type { SourceFieldCandidate, SourceMovieProjection } from '../../../../shared/protocols/sourceMovieProjection';
import { SOURCE_FIELD_LABELS } from './sourceFieldLabels';
function Value({ name, candidate }: { name: SourceFieldName; candidate: SourceFieldCandidate }): ReactElement {
  const value = candidate.value;
  return <div className="min-w-0 break-words">
    {name === 'coverUrl' && sourcePublicUrl(value) ? <a href={value} target="_blank" rel="noopener noreferrer" className="text-[var(--color-primary)] underline">查看此封面</a> : Array.isArray(value) ? value.length ? value.map(entity => entity.name).join('、') : '明确为空' : name === 'durationMinutes' ? `${value} 分钟` : String(value)}
    <span className="ml-2 text-xs text-[var(--color-fg-muted)]">{candidate.coverage === 'complete' ? '已保存完整字段' : '部分字段'}</span>
    <ul className="my-1 pl-4 text-xs text-[var(--color-fg-muted)]">{candidate.sources.map(source => <li key={source.key} className="break-all">
      {sourcePublicUrl(source.sourceUrl) ? <a href={source.sourceUrl} target="_blank" rel="noopener noreferrer" className="underline">{source.ref.siteId} · {source.ref.externalId}</a> : source.ref.siteId}
      {` · ${source.localeHint === 'und' ? '页面未标明语言' : `页面语言提示 ${source.localeHint}`} · ${source.coverage === 'complete' ? '完整' : '部分'}`}
    </li>)}</ul>
  </div>;
}
export function SourceProjectionPanel({ sourceKey, refreshKey }: { sourceKey: string; refreshKey: unknown }): ReactElement {
  const [open,setOpen] = useState(false);const [retry,setRetry] = useState(0);
  const [projection,setProjection] = useState<SourceMovieProjection | null>();const [error,setError] = useState(false);
  useEffect(()=>{
    if (!open) return;
    let cancelled = false;setProjection(undefined);setError(false);
    void sendRuntimeMessage<SourceMovieReadResponse>({type:'SOURCE_MOVIE:PROJECT',key:sourceKey}).then(response=>{
      if (!response?.success || !('projection' in response) || response.projection && response.projection.anchorKey !== sourceKey) throw Error('projection');
      if (!cancelled) setProjection(response.projection);
    }).catch(()=>{if (!cancelled) setError(true);});
    return ()=>{cancelled=true;};
  },[open,sourceKey,refreshKey,retry]);
  return <section className="border-t border-[var(--color-border)] pt-3" aria-label="关联来源资料" data-source-projection>
    <div className="flex flex-wrap gap-2"><Button size="sm" variant="secondary" aria-expanded={open} onClick={()=>setOpen(value=>!value)}>{open?'收起资料比较':'比较关联资料'}</Button>
      {open && <Button size="sm" variant="secondary" onClick={()=>setRetry(value=>value+1)}>刷新比较</Button>}
    </div>
    {open && <>
      <p className="text-xs leading-6 text-[var(--color-fg-muted)]">比较同一来源的页面版本、按身份依据识别的来源，或您已关联到同一条记录的来源。这里仅供查看，各站原始资料和影片状态保留。</p>
      {error ? <p role="alert" className="text-xs">关联资料读取失败，可能已变化或超出本次比较范围，请刷新重试。</p> : projection === undefined ? <p role="status" className="text-xs">正在读取关联资料…</p> : projection === null ? <p role="status" className="text-xs">这份来源资料已不存在，请刷新详情。</p> : <>
        {projection.basis === 'explicit-source' && <p className="text-xs">按明确选择的来源作品汇总</p>}
        {projection.basis === 'proven-identity' && <p className="text-xs">按来源身份依据自动识别</p>}
        {projection.conflicts && projection.conflicts.length > 0 && <p className="text-xs">有 {projection.conflicts.length} 个候选来源番号或分类不一致，未自动对应，各自保留。</p>}
        <p className="text-xs">{projection.members.length} 个影片来源 · {projection.sourceCount} 份页面资料</p>
        <p className="text-xs leading-6 text-[var(--color-fg-muted)]">优先展示已保存的完整字段。同等完整度使用固定顺序显示；有差异的值仍可展开查看，显示顺序不代表某个站点更准确。</p>
        <dl className="m-0 grid gap-3 text-sm">{SOURCE_FIELD_NAMES.map(name=>{
          const field=projection.fields[name];if (!field) return null;
          return <div key={name} className="min-w-0 border-t border-[var(--color-border)] pt-2"><dt className="mb-2 font-semibold">{SOURCE_FIELD_LABELS[name]}{field.hasDifferences && <span className="ml-2 text-xs font-normal text-[var(--color-fg-muted)]">来源值不同</span>}</dt>
            <dd className="m-0"><Value name={name} candidate={field.selected}/>
              {field.hasDifferences && <details className="mt-2"><summary className="cursor-pointer text-xs text-[var(--color-primary)]">查看其余 {field.candidates.length-1} 种取值</summary><div className="mt-2 grid gap-2">{field.candidates.slice(1).map((candidate,index)=><Value key={index} name={name} candidate={candidate}/>)}</div></details>}
            </dd></div>;
        })}</dl>
      </>}
    </>}
  </section>;
}
