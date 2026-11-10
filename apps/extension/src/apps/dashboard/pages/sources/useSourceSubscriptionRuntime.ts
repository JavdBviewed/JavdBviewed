/** 只读轮询本机检查状态；页面打开/刷新本身不授权或启动扫描。 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { sendRuntimeMessage } from '../../../../platform/browser/runtimeMessages';
import type { SourceSubscriptionResponse } from '../../../../shared/protocols/sourceSubscription';
import { parseSourceSchedulingState, type SourceSchedulingState } from '../../../../shared/protocols/sourceSubscriptionScheduling';
export function useSourceSubscriptionRuntime(onFinished: () => void) {
  const [runtime, setRuntime] = useState<SourceSchedulingState>();
  const [runtimeError, setRuntimeError] = useState('');
  const generation = useRef(0);const active = useRef(false);const lastResult = useRef<string | undefined>(undefined);const finished = useRef(onFinished);
  finished.current = onFinished;
  const refreshRuntime = useCallback(async () => {
    const current = ++generation.current;
    try {
      const response = await sendRuntimeMessage<SourceSubscriptionResponse>({ type: 'SOURCE_SUBSCRIPTION:RUNTIME' });
      if (!response?.success || !response.runtime) throw new Error('runtime');
      const next = parseSourceSchedulingState(response.runtime);
      if (current !== generation.current) return;
      setRuntime(next);setRuntimeError('');
      const lastKey = JSON.stringify(next.last ?? null);
      if ((active.current && !next.active) || (lastResult.current !== undefined && lastResult.current !== lastKey)) finished.current();
      lastResult.current = lastKey;
      active.current = Boolean(next.active);
    } catch { if (current === generation.current) setRuntimeError('检查状态暂时无法读取，请刷新重试。'); }
  }, []);
  useEffect(() => {
    let disposed = false;let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      if (!document.hidden) await refreshRuntime();
      if (!disposed) timer = setTimeout(() => void poll(), 2000);
    };
    void refreshRuntime().then(() => { if (!disposed) timer = setTimeout(() => void poll(), 2000); });
    return () => { disposed = true;generation.current++;clearTimeout(timer); };
  }, [refreshRuntime]);
  return { runtime, runtimeError, refreshRuntime };
}
