/**
 * @file InlinePlayerPanel.tsx
 * @description 页内播放弹层（javbuddy 融合定稿）：标题行 + 画面 + 可播源列表 + 加载中/选源中/播放失败三态
 * @module features/inlinePlayer
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { MediaPlayer } from '../../../ui/patterns/MediaPlayer/MediaPlayer';
import { inlineCacheKey, inlinePlayCache } from '../domain/cache';
import type { InlinePlayResolveResult, InlineSourceAttempt, InlineSourceId, InlineSourceSuccess } from '../domain/types';
import { resolveInlinePlay, resolveSingleInlineSource } from '../application/resolve';
import { clearInlinePlayerDnr, installInlinePlayerDnr } from '../content/dnrClient';
import { clearHlsSigner, installHlsSigner, INLINE_PLAYER_PLAYBACK_ERROR_EVENT } from '../content/hlsSigner';
import { launchPotPlayer } from '../content/potplayer';
import { INLINE_SOURCE_ORDER } from '../domain/types';
import {
  playbackFailurePresentation,
  resolutionFailureHeadline,
  RESOLUTION_FAILURE_HINT,
} from '../domain/failureMessage';

export interface InlinePlayerPanelProps {
  code: string;
  title: string;
  onClose: () => void;
}

type Phase = 'loading' | 'selecting' | 'playing' | 'failed' | 'playback-failed';

const PLAYBACK_START_TIMEOUT_MS = 20_000;

interface SourceState {
  state: 'pending' | 'probing' | 'ok' | 'fail';
  attempt?: InlineSourceAttempt;
}

const SOURCE_LABELS: Record<InlineSourceId, string> = {
  MISSAV: 'MISSAV',
  JPTT: 'JPTT',
  JavRate: 'JavRate',
};

function initialSourceStates(): Record<InlineSourceId, SourceState> {
  return {
    MISSAV: { state: 'pending' },
    JPTT: { state: 'pending' },
    JavRate: { state: 'pending' },
  };
}

function copyToClipboard(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text).then(() => true).catch(() => copyWithTextarea(text));
  }
  return Promise.resolve(copyWithTextarea(text));
}

function copyWithTextarea(text: string): boolean {
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', 'readonly');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

function sourceSubtitle(attempt: InlineSourceAttempt | undefined, active: boolean): string {
  if (!attempt) return '';
  if (!attempt.ok) return attempt.reason;
  return `${attempt.hasSub ? '中字 · ' : ''}直连${active ? ' · 已起播' : ''}`;
}

function sourcePillText(state: SourceState, active: boolean): string {
  if (active) return '已选';
  if (state.state === 'ok') return '可播';
  if (state.state === 'fail') return '不可用';
  return state.state === 'probing' ? '试播中' : '探测中';
}

export function InlinePlayerPanel({ code, title, onClose }: InlinePlayerPanelProps) {
  const [phase, setPhase] = useState<Phase>('loading');
  const [result, setResult] = useState<InlinePlayResolveResult | null>(null);
  const [sourceStates, setSourceStates] = useState<Record<InlineSourceId, SourceState>>(initialSourceStates);
  const [activeId, setActiveId] = useState<InlineSourceId | null>(null);
  const [activeAttempt, setActiveAttempt] = useState<InlineSourceAttempt | null>(null);
  const [readyUrl, setReadyUrl] = useState('');
  const [copyHint, setCopyHint] = useState('');
  const [potHint, setPotHint] = useState('');
  const [playbackError, setPlaybackError] = useState('');
  const skipRef = useRef<InlineSourceId[]>([]);
  const lastUrlRef = useRef('');
  const mountedRef = useRef(true);
  const runTokenRef = useRef(0);
  const playerWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearHlsSigner();
      void clearInlinePlayerDnr();
    };
  }, []);

  const applyAttempts = useCallback((attempts: readonly InlineSourceAttempt[]) => {
    setSourceStates((prev) => {
      const next: Record<InlineSourceId, SourceState> = { ...prev };
      attempts.forEach((attempt) => {
        next[attempt.sourceId] = { state: attempt.ok ? 'ok' : 'fail', attempt };
      });
      return next;
    });
  }, []);

  const activateAttempt = useCallback(async (attempt: InlineSourceAttempt) => {
    if (!attempt.ok) return;
    await installInlinePlayerDnr(attempt.url, attempt.referer);
    if (!mountedRef.current) return;
    installHlsSigner(attempt.url, attempt.signSourceUrl ? { originalUrl: attempt.signSourceUrl } : undefined);
    setPlaybackError('');
    lastUrlRef.current = attempt.url;
    setActiveId(attempt.sourceId);
    setActiveAttempt(attempt);
    setReadyUrl(attempt.url);
    setPhase('playing');
    setPotHint('');
  }, []);

  const run = useCallback(async (force = false) => {
    const token = ++runTokenRef.current;
    setPhase('loading');
    setReadyUrl('');
    setActiveId(null);
    setActiveAttempt(null);
    setSourceStates(initialSourceStates());
    setCopyHint('');
    setPotHint('');
    setPlaybackError('');
    setResult(null);
    lastUrlRef.current = '';
    clearHlsSigner();
    void clearInlinePlayerDnr();

    // 短延迟后切到「选源中」，让加载中的播放器准备态可见
    const selectingTimer = window.setTimeout(() => {
      if (mountedRef.current && runTokenRef.current === token) {
        setPhase((current) => (current === 'loading' ? 'selecting' : current));
      }
    }, 400);

    const next = await resolveInlinePlay({
      code,
      title,
      skipSourceIds: skipRef.current,
      force,
      onAttempt: (attempt) => {
        if (!mountedRef.current || runTokenRef.current !== token) return;
        applyAttempts([attempt]);
        setPhase((current) => (current === 'loading' || current === 'selecting' ? 'selecting' : current));
      },
    });
    window.clearTimeout(selectingTimer);
    if (!mountedRef.current || runTokenRef.current !== token) return;
    setResult(next);
    if (next.status === 'ok') {
      const winner: InlineSourceAttempt = next.attempts.find((a) => a.ok && a.sourceId === next.sourceId) || {
        ok: true,
        sourceId: next.sourceId,
        url: next.url,
        hasSub: next.hasSub,
        referer: next.referer,
      };
      applyAttempts(next.attempts.length > 0 ? next.attempts : [winner]);
      await activateAttempt(winner);
      return;
    }
    applyAttempts(next.attempts);
    setPhase('failed');
  }, [code, title, applyAttempts, activateAttempt]);

  // 播放阶段才判定 403/黑屏：解析阶段无源不再误报“被防盗链拦下”
  useEffect(() => {
    if (phase !== 'playing' || !readyUrl) return undefined;
    let done = false;
    const failPlayback = (reason: string) => {
      if (done || !mountedRef.current) return;
      done = true;
      clearHlsSigner();
      setPlaybackError(reason);
      setPhase('playback-failed');
    };
    const onHlsError = (event: Event) => {
      const detail = (event as CustomEvent<{ status?: number; url?: string }>).detail;
      const status = Number(detail?.status) || 0;
      if (status === 401 || status === 403) failPlayback(`HTTP ${status}`);
    };
    window.addEventListener(INLINE_PLAYER_PLAYBACK_ERROR_EVENT, onHlsError as EventListener);
    const wrap = playerWrapRef.current;
    let observer: MutationObserver | null = null;
    if (wrap) {
      const checkBanner = () => {
        if (wrap.querySelector('.ui-media-player__error-banner')) failPlayback('媒体加载失败');
      };
      observer = new MutationObserver(checkBanner);
      observer.observe(wrap, { childList: true, subtree: true });
      checkBanner();
    }
    const startTimer = window.setTimeout(() => {
      const video = wrap?.querySelector('video');
      if (!video) {
        failPlayback('播放器未就绪');
        return;
      }
      if (video.readyState >= 1 || video.currentTime > 0) return;
      failPlayback('403/黑屏拦截（长时间无法起播）');
    }, PLAYBACK_START_TIMEOUT_MS);
    return () => {
      window.removeEventListener(INLINE_PLAYER_PLAYBACK_ERROR_EVENT, onHlsError as EventListener);
      observer?.disconnect();
      window.clearTimeout(startTimer);
    };
  }, [phase, readyUrl, activeId]);

  useEffect(() => {
    skipRef.current = [];
    void run();
    return () => {
      runTokenRef.current += 1;
    };
    // 只在换片时重解析；换源/重试由按钮显式触发
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code, title]);

  const handleSelectSource = useCallback(async (sourceId: InlineSourceId) => {
    const current = sourceStates[sourceId];
    if (current.state === 'ok' && current.attempt?.ok) {
      await activateAttempt(current.attempt);
      return;
    }
    setSourceStates((prev) => ({ ...prev, [sourceId]: { state: 'probing', attempt: prev[sourceId].attempt } }));
    setPotHint('');
    const attempt = await resolveSingleInlineSource(sourceId, code);
    if (!mountedRef.current) return;
    setSourceStates((prev) => ({ ...prev, [sourceId]: { state: attempt.ok ? 'ok' : 'fail', attempt } }));
    if (attempt.ok) await activateAttempt(attempt);
  }, [sourceStates, activateAttempt, code]);

  const handleNextSource = () => {
    const base = new Set<InlineSourceId>(skipRef.current);
    if (phase === 'playback-failed') {
      // 播放阶段失败：明确跳过当前起播源，换到下一个源
      if (activeId) base.add(activeId);
      if (result?.status === 'ok') base.add(result.sourceId);
      if (base.size >= INLINE_SOURCE_ORDER.length) {
        base.clear();
        if (activeId) base.add(activeId);
      }
    } else {
      const attempted = result?.attempts.map((a) => a.sourceId) ?? [];
      for (const id of attempted) base.add(id);
      // 三个源都试过仍失败 → 回到全量重来（避免永久“无源可换”的死路）
      if (base.size >= INLINE_SOURCE_ORDER.length) base.clear();
    }
    skipRef.current = Array.from(base);
    void run(true);
  };

  const handleRetry = () => {
    skipRef.current = [];
    inlinePlayCache.delete(inlineCacheKey(code, title));
    void run(true);
  };

  const handleCopy = async () => {
    const url = lastUrlRef.current || (result?.status === 'ok' ? result.url : '');
    if (!url) return;
    const ok = await copyToClipboard(url);
    setCopyHint(ok ? '已复制直链' : '复制失败，请手动复制');
  };

  const handlePotPlayer = async () => {
    const okAttempts = INLINE_SOURCE_ORDER
      .map((id) => sourceStates[id].attempt)
      .filter((attempt): attempt is InlineSourceSuccess => Boolean(attempt && attempt.ok));
    const preferred = okAttempts.find((attempt) => attempt.sourceId === 'JPTT') || okAttempts[0] || null;
    if (!preferred) {
      setPotHint('还没有可交给 PotPlayer 的播放源');
      return;
    }
    const launched = await launchPotPlayer(preferred.url, preferred.referer, title);
    setPotHint(launched ? '已尝试唤起 PotPlayer（需本机已注册协议）' : 'PotPlayer 唤起失败，请检查本机协议处理程序');
  };

  const okCount = INLINE_SOURCE_ORDER.filter((id) => sourceStates[id].state === 'ok').length;
  const isPlaybackFailure = phase === 'playback-failed';
  const failurePresentation = isPlaybackFailure
    ? playbackFailurePresentation(playbackError)
    : { title: resolutionFailureHeadline(result), hint: RESOLUTION_FAILURE_HINT };
  const headerSubtitle = activeAttempt && activeAttempt.ok
    ? [activeAttempt.hasSub ? '中文字幕' : '', '直连', SOURCE_LABELS[activeAttempt.sourceId]].filter(Boolean).join(' · ')
    : isPlaybackFailure
      ? '播放被拦截'
      : phase === 'failed'
        ? resolutionFailureHeadline(result)
        : '中文字幕优先 · 多源试播';

  const sourceRows = (
    <div className="jdb-ip-sources">
      <div className="jdb-ip-sources-head">
        <span className="jdb-ip-sources-title">{`可播源 ${okCount} 个`}</span>
        <span className="jdb-ip-sources-hint">页内优先中字源；PotPlayer 优先不校验 Referer 的源</span>
      </div>
      {INLINE_SOURCE_ORDER.map((sourceId) => {
        const state = sourceStates[sourceId];
        const active = activeId === sourceId;
        const pill = sourcePillText(state, active);
        const actionText = active ? '当前' : state.state === 'fail' ? '重试' : '选择';
        return (
          <div
            key={sourceId}
            className={`jdb-ip-source${active ? ' is-active' : ''}${state.state === 'ok' ? ' is-ok' : ''}`}
            role="button"
            tabIndex={0}
            onClick={() => { void handleSelectSource(sourceId); }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                void handleSelectSource(sourceId);
              }
            }}
          >
            <span className="jdb-ip-source-dot" aria-hidden="true" />
            <span className="jdb-ip-source-badge" aria-hidden="true">▶</span>
            <span className="jdb-ip-source-name">{SOURCE_LABELS[sourceId]}</span>
            <span className="jdb-ip-source-sub">{sourceSubtitle(state.attempt, active) || (state.state === 'probing' ? '试播中' : '探测中')}</span>
            <span className="jdb-ip-source-spacer" />
            <span className={`jdb-ip-source-status jdb-ip-source-status--${active ? 'active' : state.state}`}>{pill}</span>
            <button
              type="button"
              className="jdb-ip-source-select"
              onClick={(event) => {
                event.stopPropagation();
                void handleSelectSource(sourceId);
              }}
            >
              {actionText}
            </button>
          </div>
        );
      })}
      <div className="jdb-ip-sources-note">点任意一行可手动切源（自动选源失败时用）；右侧按钮与整行同效。</div>
    </div>
  );

  return (
    <div className="jdb-ip-shell">
      <div className="jdb-ip-header">
        <div className="jdb-ip-header-left">
          <span className="jdb-ip-code">{code}</span>
          <span className="jdb-ip-title">{headerSubtitle}</span>
        </div>
        <div className="jdb-ip-header-right">
          <button type="button" className="jdb-ip-pot" onClick={() => { void handlePotPlayer(); }}>用 PotPlayer 打开</button>
          <button type="button" className="jdb-ip-close" aria-label="关闭页内播放" onClick={onClose}>✕</button>
        </div>
      </div>

      {potHint ? <div className="jdb-ip-toast">{potHint}</div> : null}

      {phase === 'playing' && readyUrl ? (
        <div className="jdb-ip-body jdb-ip-body--playing">
          <div className="jdb-ip-player-wrap" ref={playerWrapRef}>
            <MediaPlayer
              key={`${activeId || 'source'}:${readyUrl}`}
              title={code}
              subtitle={headerSubtitle}
              src={readyUrl}
              streamType="m3u8"
              crossOrigin="anonymous"
            />
          </div>
          {sourceRows}
        </div>
      ) : phase === 'failed' || phase === 'playback-failed' ? (
        <div className="jdb-ip-state" data-jdb-inline-state={isPlaybackFailure ? 'playback-failed' : 'failed'}>
          <div className="jdb-ip-state-title">{failurePresentation.title}</div>
          <div className="jdb-ip-state-diag">
            {isPlaybackFailure ? playbackError : (result && result.status === 'fail' ? result.diag : '')}
          </div>
          <div className="jdb-ip-state-hint">{failurePresentation.hint}</div>
          {copyHint ? <div className="jdb-ip-state-diag">{copyHint}</div> : null}
          <div className="jdb-ip-actions">
            <button type="button" className="jdb-ip-btn jdb-ip-btn-next" onClick={handleNextSource}>换下一个源</button>
            <button type="button" className="jdb-ip-btn jdb-ip-btn-retry" onClick={handleRetry}>重试</button>
            <button type="button" className="jdb-ip-btn jdb-ip-btn-copy" onClick={() => { void handleCopy(); }} disabled={!lastUrlRef.current}>
              复制直链
            </button>
            <button type="button" className="jdb-ip-btn jdb-ip-btn-pot" onClick={() => { void handlePotPlayer(); }}>用 PotPlayer 打开</button>
          </div>
        </div>
      ) : phase === 'loading' ? (
        <div className="jdb-ip-state" data-jdb-inline-state="loading">
          <div className="jdb-ip-state-title">加载中</div>
          <div className="jdb-ip-state-diag">正在准备播放器，hls.js 先就位。</div>
          <div className="jdb-ip-progress"><span /></div>
          <div className="jdb-ip-actions">
            <button type="button" className="jdb-ip-btn" onClick={onClose}>取消</button>
          </div>
        </div>
      ) : (
        <div className="jdb-ip-state" data-jdb-inline-state="selecting">
          <div className="jdb-ip-state-title">选源中</div>
          <div className="jdb-ip-state-diag">按中字优先逐个试播，可用源会自动起播。</div>
          <div className="jdb-ip-pills">
            {INLINE_SOURCE_ORDER.map((sourceId) => {
              const state = sourceStates[sourceId];
              const text = state.state === 'ok'
                ? `${SOURCE_LABELS[sourceId]} 可播`
                : state.state === 'fail'
                  ? `${SOURCE_LABELS[sourceId]} 不可用`
                  : `${SOURCE_LABELS[sourceId]} 试播中`;
              return (
                <span key={sourceId} className={`jdb-ip-pill jdb-ip-pill--${state.state}`}>{text}</span>
              );
            })}
          </div>
          <div className="jdb-ip-actions">
            <button type="button" className="jdb-ip-btn jdb-ip-btn-pot" onClick={() => { void handlePotPlayer(); }}>用 PotPlayer 打开</button>
            <button type="button" className="jdb-ip-btn" onClick={onClose}>取消</button>
          </div>
        </div>
      )}
    </div>
  );
}
