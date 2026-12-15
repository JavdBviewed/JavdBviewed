/**
 * @file InlinePlayerPanel.tsx
 * @description 页内播放包装层：解析 → 装 DNR → 挂现有 ui/patterns/MediaPlayer；
 *              失败态给「换下一个源 / 重试 / 复制直链」三种出口。
 *              不改 MediaPlayer 现有用法，只在其外做状态与源/规则管理。
 * @module features/inlinePlayer
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { MediaPlayer } from '../../../ui/patterns/MediaPlayer/MediaPlayer';
import { inlineCacheKey, inlinePlayCache } from '../domain/cache';
import type { InlinePlayResolveResult, InlineSourceId } from '../domain/types';
import { resolveInlinePlay } from '../application/resolve';
import { clearInlinePlayerDnr, installInlinePlayerDnr } from '../content/dnrClient';
import { clearHlsSigner, installHlsSigner } from '../content/hlsSigner';
import { INLINE_SOURCE_ORDER } from '../domain/types';

export interface InlinePlayerPanelProps {
  code: string;
  title: string;
  onClose: () => void;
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

export function InlinePlayerPanel({ code, title, onClose }: InlinePlayerPanelProps) {
  const [busy, setBusy] = useState(true);
  const [result, setResult] = useState<InlinePlayResolveResult | null>(null);
  const [readyUrl, setReadyUrl] = useState('');
  const [copyHint, setCopyHint] = useState('');
  const skipRef = useRef<InlineSourceId[]>([]);
  const lastUrlRef = useRef('');
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearHlsSigner();
      void clearInlinePlayerDnr();
    };
  }, []);

  const run = useCallback(async (force = false) => {
    setBusy(true);
    setReadyUrl('');
    setCopyHint('');
    const next = await resolveInlinePlay({ code, title, skipSourceIds: skipRef.current, force });
    if (!mountedRef.current) return;
    setResult(next);
    if (next.status === 'ok') {
      lastUrlRef.current = next.url;
      await installInlinePlayerDnr(next.url, next.referer);
      if (!mountedRef.current) return;
      installHlsSigner(next.url);
      setReadyUrl(next.url);
    }
    setBusy(false);
  }, [code, title]);

  useEffect(() => {
    void run();
    // 只在换片时重解析；换源/重试由按钮显式触发
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code, title]);

  const handleNextSource = () => {
    const attempted = result?.attempts.map((a) => a.sourceId) ?? [];
    const merged = Array.from(new Set<InlineSourceId>([...skipRef.current, ...attempted]));
    // 三个源都试过仍失败 → 回到全量重来（避免永久“无源可换”的死路）
    skipRef.current = merged.length >= INLINE_SOURCE_ORDER.length ? [] : merged;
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

  if (readyUrl) {
    return (
      <MediaPlayer
        title={code}
        subtitle={`来源 ${result?.status === 'ok' ? result.sourceId : ''}`}
        src={readyUrl}
        streamType="m3u8"
        crossOrigin="anonymous"
        onClose={onClose}
      />
    );
  }

  return (
    <div className="jdb-ip-state" data-jdb-inline-state={busy ? 'loading' : 'failed'}>
      {busy ? (
        <>
          <div className="jdb-ip-state__title">正在查找可播源…</div>
          <div className="jdb-ip-state__diag">{`按番号 ${code} 在 MISSAV / JPTT / JavRate 查找`}</div>
        </>
      ) : (
        <>
          <div className="jdb-ip-state__title">没找到可播资源</div>
          <div className="jdb-ip-state__diag">{result && result.status === 'fail' ? result.diag : ''}</div>
          {copyHint ? <div className="jdb-ip-state__diag">{copyHint}</div> : null}
          <div className="jdb-ip-actions">
            <button type="button" className="jdb-ip-btn jdb-ip-btn-next" onClick={handleNextSource}>
              换下一个源
            </button>
            <button type="button" className="jdb-ip-btn jdb-ip-btn-retry" onClick={handleRetry}>
              重试
            </button>
            <button
              type="button"
              className="jdb-ip-btn jdb-ip-btn-copy"
              onClick={() => void handleCopy()}
              disabled={!lastUrlRef.current}
            >
              复制直链
            </button>
          </div>
        </>
      )}
    </div>
  );
}
