import { automaticMovieStateNotice } from '../../../../features/workMetadata/automaticMovieStateNotice';
import { sourceWriteExpectation } from '../../../../shared/protocols/siteMovie';
/** @file SourceMovieActions.tsx @description 来源详情复用状态命令和准确旧记录关联 @module apps/dashboard/pages/sources */
import { useEffect, useRef, useState, type FormEvent, type ReactElement } from 'react';
import { Button } from '../../../../ui/primitives/Button/Button';
import { Input } from '../../../../ui/primitives/Input/Input';
import { requestLocalMovie } from '../../../../features/workMetadata/localMovieClient';
import { createMovieListPicker } from '../../../../features/workMetadata/content/movieListPicker';
import { createSharedMovieInfo } from '../../../../features/workMetadata/content/sharedMovieInfo';
import { SITE_MOVIE_STATUSES, type SourceMovieCandidate, type SiteMovieCandidate, type SiteMovieView } from '../../../../shared/protocols/siteMovie';
import type { SourceMovieHead } from '../../../../shared/protocols/sourceMovie';
import type { VideoStatus } from '../../../../types';
const STATUS_LABELS: Record<VideoStatus, string> = { untracked: '未标记', browsed: '已浏览', want: '想看', viewed: '已看' };

function SharedInfo({ view }: { view: SiteMovieView }): ReactElement {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const container = host.current;
    if (!container) return;
    const info = createSharedMovieInfo(document);
    info.render(view); container.append(info.root);
    return () => info.root.remove();
  }, [view]);
  return <div ref={host} className="text-xs [&_dd]:m-0 [&_dl]:grid [&_dl]:gap-2 [&_p]:my-2" />;
}

function LocalLists({ head, view, disabled, onSaved }: { head: SourceMovieHead; view: SiteMovieView; disabled: boolean; onSaved(view: SiteMovieView): void }): ReactElement {
  const host = useRef<HTMLDivElement>(null);const picker = useRef<ReturnType<typeof createMovieListPicker> | undefined>(undefined);const callback = useRef(onSaved);callback.current = onSaved;
  useEffect(() => {
    const control = createMovieListPicker({ ref: head.ref, ...(typeof head.fields.title?.value === 'string' ? { title: head.fields.title.value } : {}), onSaved: next => callback.current(next) });
    picker.current = control;host.current?.append(control.host);return () => { control.dispose();picker.current = undefined; };
  }, [head]);
  useEffect(() => { picker.current?.update(view, disabled); }, [head, view, disabled]);
  return <div ref={host} />;
}

export function SourceMovieActions({ head, onBindingChanged }: { head: SourceMovieHead; onBindingChanged?(): void }): ReactElement {
  const [view, setView] = useState<SiteMovieView>();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [needsRead, setNeedsRead] = useState(false);
  const [query, setQuery] = useState(typeof head.fields.code?.value === 'string' ? head.fields.code.value : '');
  const [candidates, setCandidates] = useState<SiteMovieCandidate[]>([]);
  const [chosen, setChosen] = useState<SiteMovieCandidate>();
  const [searched, setSearched] = useState(false);
  const [sourceCandidates, setSourceCandidates] = useState<SourceMovieCandidate[]>([]);
  const [chosenSource, setChosenSource] = useState<SourceMovieCandidate>();
  const [sourceSearched, setSourceSearched] = useState(false);
  const [sourceQuery, setSourceQuery] = useState(typeof head.fields.code?.value === 'string' ? head.fields.code.value : '');
  const generation = useRef(0);
  const pending = useRef(false);

  async function run(request: Parameters<typeof requestLocalMovie>[0]): Promise<void> {
    if (pending.current) return;
    const token = generation.current;
    pending.current = true; setBusy(true); setError(null);
    try {
      const result = await requestLocalMovie(request);
      if (token !== generation.current) return;
      if (request.type === 'SITE_MOVIE:SEARCH') {
        if (!result.candidates) throw new Error('结果无效');
        setCandidates(result.candidates); setSearched(true); setChosen(undefined);
      } else if (request.type === 'SITE_MOVIE:SEARCH_SOURCES') {
        if (!result.sourceCandidates) throw new Error('结果无效');
        setSourceCandidates(result.sourceCandidates); setSourceSearched(true); setChosenSource(undefined);
      } else {
        setSourceCandidates([]); setChosenSource(undefined); setSourceSearched(false);
        if (!result.movie) throw new Error('结果无效');
        setView(result.movie);if (request.type === 'SITE_MOVIE:BIND' || request.type === 'SITE_MOVIE:BIND_SOURCE' || request.type === 'SITE_MOVIE:UNBIND') onBindingChanged?.(); setNeedsRead(false); setChosen(undefined); setCandidates([]); setSearched(false);
      }
    } catch (cause) {
      if (token !== generation.current) return;
      setError(cause instanceof Error ? cause.message : '操作失败，请重新读取状态');
      if (request.type !== 'SITE_MOVIE:SEARCH' && request.type !== 'SITE_MOVIE:SEARCH_SOURCES') setNeedsRead(true);
    } finally {
      if (token === generation.current) { pending.current = false; setBusy(false); }
    }
  }
  useEffect(() => {
    generation.current += 1; pending.current = false;
    setView(undefined); setSourceCandidates([]); setChosenSource(undefined); setSourceSearched(false); setChosen(undefined); setCandidates([]); setSearched(false);
    void run({ type: 'SITE_MOVIE:GET', ref: head.ref });
    return () => { generation.current += 1; pending.current = false; };
  }, [head]);

  function search(event: FormEvent): void {
    event.preventDefault();
    if (view && query.trim()) void run({ type: 'SITE_MOVIE:SEARCH', ref: head.ref, query: query.trim() });
  }
  const disabled = busy || needsRead || !view;
  const title = head.fields.title?.value;
  return <section className="border-t border-[var(--color-border)] pt-3" aria-label="拓展影片状态">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="m-0 text-sm font-semibold">拓展状态与关联</h3>
      <Button size="sm" variant="secondary" disabled={busy} onClick={() => void run({ type: 'SITE_MOVIE:GET', ref: head.ref })}>重新读取状态</Button>
    </div>
    {error && <p role="alert" className="break-words text-xs text-[var(--color-danger)]">{error}</p>}
    {!view ? <p role="status" className="text-xs">{busy ? '正在读取拓展状态…' : '读取状态后可操作'}</p> : <>
      <p className="break-words text-xs">{view.authority.kind === 'legacy'
        ? `${view.authority.via === 'proven-identity' ? '已按作品依据共用记录' : view.authority.via === 'same-source' ? '已按原站页面对应' : '已关联'}：${view.authority.title || view.authority.legacyRecordId}`
        : view.authority.kind === 'unavailable' ? '原关联记录已删除或不存在，请先解除关联' : view.group ? automaticMovieStateNotice(view) : view.identityConflict ? '作品来源对应多条已有记录，请确认应关联的记录；当前使用独立状态。' : '这条来源使用独立的拓展状态'}</p>
      {view.group && view.authority.kind !== 'local' && <p className="break-words text-xs">{automaticMovieStateNotice(view)}</p>}
      <div className="flex flex-wrap gap-2">{SITE_MOVIE_STATUSES.map(status => <Button key={status} size="sm"
        variant={view.status === status ? 'primary' : 'secondary'} disabled={disabled || view.authority.kind === 'unavailable'} aria-pressed={view.status === status}
        onClick={() => void run({ type: 'SITE_MOVIE:SET_STATUS', ref: head.ref, status, ...sourceWriteExpectation(view), expectedBindingRevision: view.bindingRevision,
          ...(typeof title === 'string' && title.trim() ? { title } : {}) })}>{STATUS_LABELS[status]}</Button>)}</div>
      <Button size="sm" variant="secondary" className="mt-2" disabled={disabled || view.authority.kind === 'unavailable'} aria-label="拓展收藏" aria-pressed={view.isFavorite === true}
        onClick={() => void run({ type: 'SITE_MOVIE:SET_FAVORITE', ref: head.ref, isFavorite: view.isFavorite !== true, ...sourceWriteExpectation(view), expectedBindingRevision: view.bindingRevision,
          ...(typeof title === 'string' && title.trim() ? { title } : {}) })}>{view.isFavorite ? '取消拓展收藏' : '收藏到拓展'}</Button>
      <LocalLists head={head} view={view} disabled={disabled} onSaved={setView} />
      <SharedInfo view={view} />
      {view.group && <Button size="sm" variant="secondary" disabled={disabled} onClick={() => void run({ type: 'SITE_MOVIE:UNBIND', ref: head.ref, ...sourceWriteExpectation(view), expectedBindingRevision: view.bindingRevision })}>不再自动关联此来源</Button>}
      {view.authority.kind !== 'local' ? view.group ? null : <Button size="sm" variant="secondary" disabled={disabled}
        onClick={() => void run({ type: 'SITE_MOVIE:UNBIND', ref: head.ref, ...sourceWriteExpectation(view), expectedBindingRevision: view.bindingRevision })}>解除关联</Button> : <>
        <p className="text-xs">选择同一影片的已有记录后，共用它的状态；关联不会覆盖原有状态。</p>
        <form className="my-3 flex flex-wrap gap-2" onSubmit={search}>
          <Input aria-label="查找已有记录" disabled={disabled} value={query} onChange={e => { setQuery(e.currentTarget.value); setChosen(undefined); setCandidates([]); setSearched(false); }} maxLength={256} />
          <Button size="sm" type="submit" disabled={disabled || !query.trim()}>查找已有记录</Button>
        </form>
        {searched && !candidates.length && <p role="status" className="text-xs">没有匹配的已有记录</p>}
        <div className="flex flex-col items-start gap-2">{candidates.map(candidate => <Button key={candidate.id} size="sm" variant="secondary" disabled={disabled}
          onClick={() => setChosen(candidate)}>{candidate.videoCode || candidate.id} · {candidate.title}</Button>)}</div>
        {chosen && <div className="mt-3 rounded border border-[var(--color-border)] p-3" role="group" aria-label="确认记录关联">
          <p className="break-words">{chosen.title} · {chosen.id}</p>
          <p className="text-xs">确认是同一影片后，将共用这条已有记录的状态和资料。</p>
          <div className="flex gap-2"><Button size="sm" disabled={disabled} onClick={() => void run({ type: 'SITE_MOVIE:BIND', ref: head.ref, legacyRecordId: chosen.id, ...sourceWriteExpectation(view), expectedBindingRevision: view.bindingRevision })}>确认关联</Button>
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => setChosen(undefined)}>取消</Button></div>
        </div>}
      </>}
      <details className="mt-3" data-source-binding-picker>
        <summary>关联到已保存的来源作品</summary>
        <p className="text-xs">共用所选作品的状态；解除后可回到当前来源原来的状态。请先确认是同一作品。</p>
        <form className="my-3 flex flex-wrap gap-2" onSubmit={event => { event.preventDefault(); if (sourceQuery.trim()) void run({ type: 'SITE_MOVIE:SEARCH_SOURCES', ref: head.ref, query: sourceQuery.trim() }); }}>
          <Input aria-label="查找来源作品" value={sourceQuery} disabled={disabled} maxLength={256} onChange={event => { setSourceQuery(event.currentTarget.value); setSourceCandidates([]); setChosenSource(undefined); setSourceSearched(false); }} />
          <Button type="submit" size="sm" disabled={disabled || !sourceQuery.trim()}>查找已保存来源</Button>
        </form>
        {sourceSearched && !sourceCandidates.length && <p role="status" className="text-xs">没有可关联的独立来源作品</p>}
        <div className="flex flex-col items-start gap-2">{sourceCandidates.map(candidate => <Button key={JSON.stringify(candidate.ref)} size="sm" variant="secondary" disabled={disabled} onClick={() => setChosenSource(candidate)}>{candidate.ref.siteId} · {candidate.ref.externalId} · {candidate.title}</Button>)}</div>
        {chosenSource && <div className="mt-3 rounded border border-[var(--color-border)] p-3" role="group" aria-label="确认来源作品关联">
          <p className="break-words">{chosenSource.ref.siteId} · {chosenSource.ref.externalId} · {chosenSource.title}</p>
          <Button size="sm" disabled={disabled} onClick={() => void run({ type: 'SITE_MOVIE:BIND_SOURCE', ref: head.ref, targetRef: chosenSource.ref, expectedTargetBindingRevision: chosenSource.bindingRevision, expectedBindingRevision: view.bindingRevision, ...sourceWriteExpectation(view) })}>确认共用作品</Button>
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => setChosenSource(undefined)}>取消选择</Button>
        </div>}
      </details>
    </>}
  </section>;
}
