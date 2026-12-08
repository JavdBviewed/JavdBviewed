/**
 * @file MediaStateDiagPanel.tsx
 * @description 媒体库页上的「这条为什么没算已看」：填番号 → 一步出结论 → 整段可复制
 * @module apps/dashboard/pages/media
 *
 * 界面是主入口，控制台是兜底。
 * 同一条取证链原先只能在控制台里敲 `await window.__JAVDB_MEDIA_STATE_DIAG__('START-637')` 才问得出来
 * （那份入口保留不动，已钉在用例里：见 dashboard/mediaStateDiagEntry.ts 与 apps/dashboard/bootstrap.ts 的装载）。
 * 12-07 用户问「这是哪儿的功能？我怎么验证？」——要用户开控制台输命令这件事本身就是流程失败，
 * 所以把同一套读数搬到数据所在的这一页来。
 *
 * 判定一句都不在这里重写：读数来自现成导出 `runMediaStateDiag`，这一层只做输入、展示、复制；
 * 界面文案的人话化集中在 mediaStateDiagWords.ts，拼装集中在 mediaStateDiagReadout.ts。
 * 取证内核仍旧动态装载（与控制台入口同一手法），不给媒体库首屏加那棵判定子树。
 *
 * 只读：不写存储、不发请求、不排定时器、不新增消息类型与开关。
 * 落点与同源关系由 tests/regression/mediaStateDiagPanelMount.test.ts 钉住
 * （立约原因：12-01 改版删掉宿主节点，「媒体影片资料同步」面板整块静默消失且一声不吭，
 * 判例见 tests/regression/mediaMetadataBatchesSyncMount.test.ts）。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '../../../../ui/primitives/Button/Button';
import { Input } from '../../../../ui/primitives/Input/Input';
import {
  buildMediaStateDiagReadout,
  MEDIA_STATE_DIAG_PANEL_ID,
  type MediaStateDiagReadout,
} from './mediaStateDiagReadout';

/** 输入框、两个按钮与结果区各自的节点标识；用例与界面都按这些键找，别在别处抄字面量。 */
export const MEDIA_STATE_DIAG_CONTROL_IDS = {
  code: 'media-state-diag-code',
  run: 'media-state-diag-run',
  result: 'media-state-diag-result',
  copy: 'media-state-diag-copy',
  copyState: 'media-state-diag-copy-state',
} as const;

/** 界面上的两枚按钮文案（一处定义，用例按这两个字符串断言）。 */
export const MEDIA_STATE_DIAG_RUN_LABEL = '查这条为什么没算已看';
export const MEDIA_STATE_DIAG_COPY_LABEL = '复制这段';

type PanelState = 'idle' | 'running' | 'done' | 'failed';

export type MediaStateDiagPanelProps = {
  /** 媒体库这一页在不在用户眼前：不在就收起这块，别在后台留着一条随时可点的取证入口。 */
  isActive?: boolean;
  /** 取证内核的装载口；默认动态 import 现成入口，用例里注入假读数。 */
  loadDiag?: () => Promise<(code: string) => Promise<unknown>>;
};

/** 只读地把文本送进剪贴板：优先剪贴板接口，不行退到临时文本框（与仓里其它复制入口同一口径）。 */
async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 落到下面的退路
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', 'true');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

export function MediaStateDiagPanel({
  isActive = true,
  loadDiag,
}: MediaStateDiagPanelProps) {
  const [code, setCode] = useState('');
  const [state, setState] = useState<PanelState>('idle');
  const [readout, setReadout] = useState<MediaStateDiagReadout | null>(null);
  const [failure, setFailure] = useState('');
  const [copyHint, setCopyHint] = useState('');
  /** 本次读数的序号：切走或改了输入之后，迟到的结果不再写进界面。 */
  const runTokenRef = useRef(0);

  // 切走收起：清掉上一次的结果与提示，回到这一页时重新问。
  useEffect(() => {
    if (isActive) return;
    runTokenRef.current += 1;
    setState('idle');
    setReadout(null);
    setFailure('');
    setCopyHint('');
  }, [isActive]);

  const runDiag = useCallback(async () => {
    const given = code.trim();
    if (!given) {
      setState('failed');
      setReadout(null);
      setFailure('先填一个番号，比如 START-637。');
      setCopyHint('');
      return;
    }
    const token = ++runTokenRef.current;
    setState('running');
    setReadout(null);
    setFailure('');
    setCopyHint('');
    try {
      const load = loadDiag ?? (async () => {
        const module = await import('../../../../dashboard/mediaStateDiagEntry');
        return (value: string) => module.runMediaStateDiag(value);
      });
      const run = await load();
      const result = await run(given);
      if (token !== runTokenRef.current) return;
      setReadout(buildMediaStateDiagReadout(
        result as Parameters<typeof buildMediaStateDiagReadout>[0],
      ));
      setState('done');
    } catch (error: unknown) {
      if (token !== runTokenRef.current) return;
      const message = error instanceof Error ? error.message : String(error);
      setFailure(`这次没问出来：${message || '取证模块没载进来'}`);
      setState('failed');
    }
  }, [code, loadDiag]);

  const copyReadout = useCallback(async () => {
    const text = readout?.text ?? '';
    if (!text) {
      setCopyHint('还没有可以复制的内容。');
      return;
    }
    const ok = await copyTextToClipboard(text);
    setCopyHint(ok ? '已复制，整段发出来就行。' : '复制没成，请在下面选中这段文字再手动复制。');
  }, [readout]);

  if (!isActive) return null;

  const readoutLines = readout?.detailLines ?? [];
  const leftover = readout?.leftoverWords ?? [];

  return (
    <section
      className="ml-state-diag"
      id={MEDIA_STATE_DIAG_PANEL_ID}
      data-media-state-diag="1"
      aria-label={MEDIA_STATE_DIAG_RUN_LABEL}
    >
      <div className="ml-state-diag-head">
        <h3>{MEDIA_STATE_DIAG_RUN_LABEL}</h3>
        <p>
          填一个番号，这里只看本机已经存下的资料库名单和设置，
          说清这一条走到哪一步停住了、下一步能做什么。不改任何数据，也不发请求。
        </p>
      </div>

      <div className="ml-state-diag-form">
        <Input
          type="search"
          className="ml-state-diag-input"
          id={MEDIA_STATE_DIAG_CONTROL_IDS.code}
          data-media-state-diag-code="1"
          value={code}
          placeholder="番号，比如 START-637"
          aria-label="要查的番号"
          onChange={(event) => setCode(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              void runDiag();
            }
          }}
        />
        <Button
          variant="secondary"
          disabled={state === 'running'}
          id={MEDIA_STATE_DIAG_CONTROL_IDS.run}
          data-media-state-diag-run="1"
          onClick={() => { void runDiag(); }}
        >
          {state === 'running' ? '正在看…' : MEDIA_STATE_DIAG_RUN_LABEL}
        </Button>
      </div>

      <div
        className="ml-state-diag-result"
        id={MEDIA_STATE_DIAG_CONTROL_IDS.result}
        data-media-state-diag-result="1"
        data-state={state}
        role="status"
        aria-live="polite"
      >
        {state === 'idle' ? <p className="ml-state-diag-hint">还没查过。填个番号点上面那枚按钮。</p> : null}
        {state === 'running' ? <p className="ml-state-diag-hint">正在读本机名单和设置…</p> : null}
        {state === 'failed' ? <p className="ml-state-diag-error">{failure}</p> : null}
        {state === 'done' && readout ? (
          <>
            <p className="ml-state-diag-headline">{readout.headline}</p>
            <ul className="ml-state-diag-lines">
              {readoutLines.map((line, index) => <li key={`diag-line-${index}`}>{line}</li>)}
            </ul>
            {leftover.length > 0 ? (
              <p className="ml-state-diag-error">
                这段里还有没换掉的内部说法（{leftover.join('、')}），发出来之前先告诉我们。
              </p>
            ) : null}
          </>
        ) : null}
      </div>

      <div className="ml-state-diag-footer">
        <Button
          variant="ghost"
          size="sm"
          disabled={state !== 'done'}
          id={MEDIA_STATE_DIAG_CONTROL_IDS.copy}
          data-media-state-diag-copy="1"
          onClick={() => { void copyReadout(); }}
        >
          {MEDIA_STATE_DIAG_COPY_LABEL}
        </Button>
        <span
          className="ml-state-diag-copystate"
          id={MEDIA_STATE_DIAG_CONTROL_IDS.copyState}
          data-media-state-diag-copy-state="1"
        >
          {copyHint}
        </span>
      </div>
    </section>
  );
}
