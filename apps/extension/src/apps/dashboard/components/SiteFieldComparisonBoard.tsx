/**
 * @file SiteFieldComparisonBoard.tsx
 * @description 番号库页底部那块「查一个番号，看各站分别记成什么」的界面：一个输入框、一个查询按钮、一片对照区。
 *              每站一张卡，卡里是这一站记的标题、演员、发行、封面，以及这一站这份记录自己的来路说明。
 *
 *              读取时机只有「点查询」这一处（在输入框里按回车等同于点按钮）：进页面、切回页面、
 *              重渲染都不发这一串消息；同一番号在一次页面会话里只读一串，重复点撞内存缓存。
 *              整段只走两条现成消息，见同目录 `siteFieldComparison.ts`。
 *
 *              这里刻意不用 `ui/primitives` 那套 Tailwind 类，也不引 `ui/styles/globals.css`：
 *              番号库页今天整套样式是 `dashboard/styles/05-pages/records.css` 自己的，往这一页注入
 *              Tailwind preflight 会连动已有节点的计算样式（12-01 那次整块改版事故的同形风险）。
 *              挂载契约（模板给节点、按导出标识挂载、缺节点留可定位告警、切走收起、释放拆掉）
 *              与 `mountSourceDiscoveryBoard.tsx`、`mountSiteListBrowser.tsx` 一致，样式走本页自己的 class。
 * @module apps/dashboard/components
 */
import { useEffect, useRef, useState, type ReactElement } from 'react';
import {
  clearSiteFieldComparison,
  readSiteFieldComparison,
  SITE_ROW_LIMIT,
  type SiteFieldComparison,
} from './siteFieldComparison';

/** 一次查询之后界面停在哪一档。 */
type ComparisonStatus = 'idle' | 'reading' | 'ready' | 'failed';

/** 上一次查到的那一串：切走再回来直接回显，不再发一遍消息；页面释放时清掉。 */
let lastView: { code: string; result: SiteFieldComparison } | undefined;

/** 释放这块时丢掉回显：下次进番号库是干净的待查询状态。 */
export function resetSiteFieldComparisonView(): void { lastView = undefined; }

export interface SiteFieldComparisonBoardProps {
  /**
   * 各站取值的读取入口；缺省用 `readSiteFieldComparison`（只发 `SOURCE_MOVIE:QUERY` 与
   * `SOURCE_MOVIE:PROJECT` 两条现成消息）。用例注入替身来数消息、造失败。
   */
  readSiteFields?: (code: string) => Promise<SiteFieldComparison>;
}

export function SiteFieldComparisonBoard({
  readSiteFields = readSiteFieldComparison,
}: SiteFieldComparisonBoardProps): ReactElement {
  const [code, setCode] = useState(lastView?.code ?? '');
  const [result, setResult] = useState<SiteFieldComparison | undefined>(lastView?.result);
  const [status, setStatus] = useState<ComparisonStatus>(lastView ? 'ready' : 'idle');
  const [notice, setNotice] = useState('');
  const reading = useRef('');
  const generation = useRef(0);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      // 拆掉时作废在途读数：回显下一次进来时不该被上一帧的迟到结果盖一笔。
      generation.current += 1;
      reading.current = '';
    };
  }, []);

  /**
   * @param refresh true=先放行这一号的会话缓存再读（「重新读一次」用）；false=直接走缓存语义。
   */
  async function query(refresh: boolean): Promise<void> {
    const target = code.trim();
    if (!target) {
      // 空输入一条消息都不发，只把该填什么说清楚。
      generation.current += 1;
      setResult(undefined); setStatus('failed'); setNotice('先填一个番号，再点查询。');
      return;
    }
    if (reading.current === target) return;
    if (refresh) clearSiteFieldComparison(target);
    const token = ++generation.current;
    reading.current = target;
    setStatus('reading'); setNotice('');
    try {
      const next = await readSiteFields(target);
      if (!mounted.current || token !== generation.current) return;
      lastView = { code: target, result: next };
      setResult(next); setStatus('ready');
    } catch (error) {
      if (!mounted.current || token !== generation.current) return;
      lastView = undefined;
      setResult(undefined); setStatus('failed');
      // 失败原话照留，不换成一句「加载失败」：用户要看得见是哪一步没成。
      setNotice(error instanceof Error ? error.message : '拓展没有回话，这一串读取没能完成');
    } finally {
      if (reading.current === target) reading.current = '';
    }
  }

  return (
    <div className="site-field-comparison" data-site-field-comparison="" data-state={status}>
      <div className="site-field-comparison-bar">
        <label htmlFor="siteFieldComparisonCode">番号</label>
        <input
          id="siteFieldComparisonCode"
          type="text"
          value={code}
          placeholder="比如 ABC-001"
          autoComplete="off"
          spellCheck={false}
          data-site-field-code=""
          onChange={event => setCode(event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter') void query(false); }}
        />
        <button type="button" className="button-like" data-site-field-query="" disabled={status === 'reading'} onClick={() => void query(false)}>
          {status === 'reading' ? '正在读…' : '查询'}
        </button>
        {status === 'ready' || status === 'failed' ? (
          <button type="button" className="button-like" data-site-field-retry="" onClick={() => void query(true)}>重新读一次</button>
        ) : null}
      </div>

      {status === 'idle' ? <p className="site-field-comparison-hint" role="status">这一栏还没查过。填一个番号点查询，才知道它在各站分别记成了什么。</p> : null}
      {status === 'reading' ? <p className="site-field-comparison-hint" role="status">正在读各站记录…</p> : null}
      {status === 'failed' ? (
        <p className="site-field-comparison-hint" role="alert">
          {notice || '各站对照这次没读出来。'}
          {code.trim() ? <span className="site-field-comparison-code">（查的是 {code.trim()}）</span> : null}
        </p>
      ) : null}

      {status === 'ready' && result ? <ComparisonResult code={code.trim()} result={result} /> : null}
    </div>
  );
}

/**
 * 读到的那一串怎么说：一站、没有站、多站并排、超上限，各给一句人话。
 * 单站读失败只挡住这一张卡，其它站照旧摆出来。
 */
function ComparisonResult({ code, result }: { code: string; result: SiteFieldComparison }): ReactElement {
  const [only] = result.rows;
  return (
    <div className="site-field-comparison-body">
      <p className="site-field-comparison-caption">
        各站记成什么
        <span className="site-field-comparison-code">（查的是 {code}）</span>
      </p>

      {result.rows.length === 0 ? <p role="status">这个番号在各站都还没有存过资料。</p> : null}
      {result.rows.length === 1 ? (
        <p role="status">{only?.error ? `只有 ${only.site} 记过这个番号，但这一站这次没读到。` : `只有 ${only?.site} 记过这个番号；其它站还没有记录。`}</p>
      ) : null}

      {result.rows.length > 0 ? (
        <div className="site-field-comparison-rows">
          {result.rows.map(row => (
            <div className="site-field-comparison-site" data-site={row.siteId} key={row.siteId}>
              <p className="site-field-comparison-name">{row.site}</p>
              {row.error ? (
                <>
                  <p role="alert">这一站的资料没读到：{row.error}</p>
                  <p className="site-field-comparison-hint">其它站的记录不受影响；要再试这一站，点上面的「重新读一次」。</p>
                </>
              ) : (
                <dl>
                  <div><dt>标题</dt><dd>{row.title || '这一站没存标题'}</dd></div>
                  <div><dt>演员</dt><dd>{row.actors || '这一站没存演员'}</dd></div>
                  <div><dt>发行</dt><dd>{row.publisher || '这一站没存发行'}</dd></div>
                  <div>
                    <dt>封面</dt>
                    <dd>
                      {row.cover}
                      {row.coverUrl ? <a href={row.coverUrl} target="_blank" rel="noopener noreferrer">打开这站封面</a> : null}
                    </dd>
                  </div>
                  <div><dt>这一站的记录</dt><dd>{row.record}</dd></div>
                </dl>
              )}
            </div>
          ))}
        </div>
      ) : null}

      {result.omitted > 0 ? (
        <p className="site-field-comparison-hint" role="status">还有 {result.omitted} 个站点的记录没列出来：一次最多并排看 {SITE_ROW_LIMIT} 站。</p>
      ) : null}
    </div>
  );
}
