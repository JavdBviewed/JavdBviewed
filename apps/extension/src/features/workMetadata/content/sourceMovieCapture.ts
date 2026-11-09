/** @file sourceMovieCapture.ts @description 将有效页面资料保存到本机，并展示详情保存结果 @module features/workMetadata/content */
import type { MovieSnapshot, SitePage } from '../../siteSupport';
import { sendRuntimeMessage } from '../../../platform/browser/runtimeMessages';
import { SOURCE_MOVIE_BATCH_SIZE, SOURCE_FIELD_NAMES, sourceMovieKey, sourcePublicUrl, type SourceMovieHead, type SourceMovieInput, type SourceMovieResponse } from '../../../shared/protocols/sourceMovie';
import styles from './sourceMovieCapture.css?inline';
const labels = { code: '番号', title: '标题', coverUrl: '封面来源', releaseDate: '发行日期', durationMinutes: '时长', actors: '演员', directors: '导演', makers: '厂商', publishers: '发行商', series: '系列', genres: '分类' };
function fromMovie(movie: MovieSnapshot, page: Exclude<SitePage['snapshot'], { kind: 'unsupported' }>): SourceMovieInput | undefined {
  if (movie.ref.kind !== 'movie') return undefined;
  return { ref: { ...movie.ref, kind: 'movie' }, sourceUrl: movie.url, localeHint: page.context.locale, fields: {
    ...(movie.code ? { code: { value: movie.code.normalized, coverage: page.kind === 'detail' ? 'complete' : 'partial' } as const } : {}),
    ...(movie.title ? { title: movie.title } : {}),
    ...(movie.releaseDate ? { releaseDate: movie.releaseDate } : {}),
    ...(movie.durationMinutes ? { durationMinutes: movie.durationMinutes } : {}),
    ...(movie.actors ? { actors: movie.actors } : {}),
    ...(movie.directors ? { directors: movie.directors } : {}),
    ...(movie.makers ? { makers: movie.makers } : {}),
    ...(movie.publishers ? { publishers: movie.publishers } : {}),
    ...(movie.series ? { series: movie.series } : {}),
    ...(movie.genres ? { genres: movie.genres } : {}),
    ...(movie.coverUrl && sourcePublicUrl(movie.coverUrl.value) ? { coverUrl: movie.coverUrl } : {}),
  } };
}
function signature(input: SourceMovieInput): string { return JSON.stringify([input.sourceUrl, input.localeHint, ...SOURCE_FIELD_NAMES.map(name => [name, input.fields[name]])]); }
export function createSourceMovieCaptureController() {
  let generation = 0;
  let url = '';
  let page: SitePage | undefined;
  let running = false;
  let pending: SourceMovieInput[][] = [];
  const queued = new Map<string, string>();
  const outcomes = new Map<string, { head: SourceMovieHead | null; error?: string }>();
  let panel: { host: HTMLElement; anchor: Element; key: string; feedback: HTMLElement; values: HTMLElement; retry: HTMLButtonElement; head?: SourceMovieHead } | undefined;
  const valid = (token: number) => token === generation && location.href === url;
  function clear(): void { generation += 1; panel?.host.remove(); panel = undefined; page = undefined; url = ''; running = false; pending = []; queued.clear(); outcomes.clear(); }
  function render(head?: SourceMovieHead | null, error?: string): void {
    if (!panel?.host.isConnected) return;
    if (head) panel.head = head;
    panel.feedback.textContent = error ?? (panel.head ? '来源资料已保存到本机' : '暂未提取到可保存的来源资料');
    panel.retry.hidden = !error;
    panel.values.replaceChildren();
    if (!panel.head) return;
    for (const name of SOURCE_FIELD_NAMES) {
      const field = panel.head.fields[name]; if (!field) continue;
      const row = document.createElement('div'); const term = document.createElement('dt'); const value = document.createElement('dd');
      term.textContent = labels[name];
      // 只展示资源域名，避免额外图片请求；完整公开URL仍随来源资料保存。
      value.textContent = Array.isArray(field.value) ? field.value.map(entity => entity.name).join('、')
        : name === 'coverUrl' ? new URL(String(field.value)).hostname
        : name === 'durationMinutes' ? `${field.value} 分钟` : String(field.value);
      row.append(term, value); panel.values.append(row);
    }
  }
  function mount(next: SitePage): void {
    if (next.snapshot.kind !== 'detail') { panel?.host.remove(); panel = undefined; return; }
    const input = fromMovie(next.snapshot.movies[0], next.snapshot); const binding = next.bindings.movies[0]; const anchor = binding?.badgeHost ?? binding?.root;
    if (!input || !anchor?.isConnected) { panel?.host.remove(); panel = undefined; return; }
    const key = sourceMovieKey(input);
    if (panel?.key === key && panel.anchor === anchor && panel.host.isConnected) return;
    panel?.host.remove();
    const host = document.createElement('div'); host.dataset.siteMovieSource = ''; host.dataset.javdbExtensionOwned = '';
    const shadow = host.attachShadow({mode:'open'}); const style=document.createElement('style');style.textContent=styles;
    const section=document.createElement('details'); const summary=document.createElement('summary');summary.textContent='来源资料';
    const feedback=document.createElement('p');feedback.setAttribute('role','status');feedback.textContent='正在保存来源资料…';
    const values=document.createElement('dl'); const retry=document.createElement('button');retry.type='button';retry.textContent='重试保存资料';retry.hidden=true;
    retry.addEventListener('click',()=>{ if (page) { queued.clear(); update(page); } });
    const note=document.createElement('p');note.className='note';note.textContent='列表资料不会覆盖完整详情；作品关联需另外核对，观看状态保持独立。';
    section.append(summary,feedback,values,retry,note);shadow.append(style,section);anchor.after(host);
    panel={host,anchor,key,feedback,values,retry};
    const saved = outcomes.get(key); if (saved) render(saved.head, saved.error);
  }
  async function flush(): Promise<void> {
    if (running || !url || location.href !== url) return;
    const token=generation; running=true;
    try {
      while (valid(token) && pending.length) {
        const batch=pending.shift();if (!batch) break;
        try {
          const response=await sendRuntimeMessage<SourceMovieResponse>({type:'SOURCE_MOVIE:CAPTURE',movies:batch});
          if (!valid(token)) return;
          if (!response?.success) throw new Error(response && !response.success ? response.error : '来源资料保存失败，请重试');
          if (response.heads.length !== batch.length || response.heads.some((head,i)=>head && sourceMovieKey(head)!==sourceMovieKey(batch[i]))) throw new Error('来源资料保存结果无效，请重试');
          response.heads.forEach((head,i)=>outcomes.set(sourceMovieKey(batch[i]),{head}));
          const index=batch.findIndex(input=>sourceMovieKey(input)===panel?.key);
          if(index>=0) render(response.heads[index]);
        } catch (error) {
          if(!valid(token)) return;
          // 保留此前成功资料；失败批不在后台盲重放，当前详情可明确重试。
          const message = error instanceof Error ? error.message : '来源资料保存失败，请重试';
          for (const input of batch) { const key=sourceMovieKey(input); outcomes.set(key,{head:outcomes.get(key)?.head??null,error:message}); }
          if(batch.some(input=>sourceMovieKey(input)===panel?.key)) render(undefined,message);
        }
      }
    } finally {if(token===generation) running=false;}
  }
  function update(next: SitePage): void {
    if(next.snapshot.kind==='unsupported') {clear();return;}
    if(url!==location.href) {clear();url=location.href;}
    page=next; mount(next);
    const inputs=new Map<string,SourceMovieInput>();const conflicting=new Set<string>();
    for(const movie of next.snapshot.movies) {
      const input=fromMovie(movie,next.snapshot);if(!input) continue;
      const key=sourceMovieKey(input);const previous=inputs.get(key);
      if(previous && signature(previous)!==signature(input)) conflicting.add(key);
      else inputs.set(key,input);
    }
    // 同一页同身份的矛盾卡片不以DOM顺序伪造先后；正常详情仍可另行采集。
    const changed=[...inputs].flatMap(([key,input])=>{
      if(conflicting.has(key) || queued.get(key)===signature(input)) return [];
      queued.set(key,signature(input));return [input];
    });
    for(let i=0;i<changed.length;i+=SOURCE_MOVIE_BATCH_SIZE) pending.push(changed.slice(i,i+SOURCE_MOVIE_BATCH_SIZE));
    queueMicrotask(()=>{void flush();});
  }
  return {update,dispose:clear};
}
