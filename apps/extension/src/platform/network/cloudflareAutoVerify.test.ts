/**
 * @file cloudflareAutoVerify.test.ts
 * @description 静默过验：开窗 → 轮询 → 关窗，以及 host 记账（通过豁免 / 失败冷却 / 串行）测试
 * @module platform/network
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  autoVerifyCloudflare,
  ensureCloudflarePassed,
  type CloudflareAutoVerifyDeps,
  type CloudflareProbeResult,
} from './cloudflareAutoVerify';

const CHALLENGE_HTML = '<html><head><title>Just a moment...</title></head><body><div class="cf-turnstile"></div></body></html>';
const REAL_HTML = '<html><body><div class="video-meta">真实内容</div></body></html>';

function probeResult(text: string, status = 200): CloudflareProbeResult {
  return { status, text, contentType: 'text/html; charset=utf-8' };
}

/** 假依赖：时钟由 sleep 推进，标签页开合记账 */
function makeDeps(options: {
  probes: Array<CloudflareProbeResult | null>;
  tabId?: number | null;
  tabLoaded?: boolean;
}) {
  let clock = 1_000;
  let activeTabs = 0;
  let maxActiveTabs = 0;
  const openedTabs: string[] = [];
  const closedTabs: number[] = [];
  const probeMock = vi.fn(async () => {
    const next = options.probes.length > 1 ? options.probes.shift() : options.probes[0];
    return next ?? null;
  });

  const deps: Partial<CloudflareAutoVerifyDeps> = {
    createTab: async (url: string) => {
      openedTabs.push(url);
      const tabId = options.tabId === undefined ? 1 : options.tabId;
      if (tabId !== null) {
        activeTabs += 1;
        maxActiveTabs = Math.max(maxActiveTabs, activeTabs);
      }
      return tabId;
    },
    waitForTabComplete: async () => options.tabLoaded !== false,
    closeTab: async (tabId: number) => {
      closedTabs.push(tabId);
      activeTabs -= 1;
    },
    probe: probeMock,
    now: () => clock,
    sleep: async (ms: number) => {
      clock += ms;
    },
  };

  return {
    deps,
    openedTabs,
    closedTabs,
    probeMock,
    getMaxActiveTabs: () => maxActiveTabs,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('autoVerifyCloudflare', () => {
  it('轮询到正文不再是挑战页即通过，并关闭验证标签页', async () => {
    const harness = makeDeps({ probes: [probeResult(CHALLENGE_HTML, 403), probeResult(REAL_HTML)] });

    const outcome = await autoVerifyCloudflare('https://verify-ok.example.com/v/abc', {
      timeoutMs: 5000,
      pollIntervalMs: 1000,
      deps: harness.deps,
    });

    expect(outcome).toEqual({ verified: true, reason: 'verified' });
    expect(harness.openedTabs).toEqual(['https://verify-ok.example.com/']);
    expect(harness.closedTabs).toEqual([1]);
    expect(harness.probeMock).toHaveBeenCalledTimes(2);
  });

  it('同 host 通过后一段时间内直接放行、不再开窗', async () => {
    const first = makeDeps({ probes: [probeResult(REAL_HTML)] });
    await autoVerifyCloudflare('https://verify-ttl.example.com/v/a', {
      timeoutMs: 5000,
      pollIntervalMs: 1000,
      deps: first.deps,
    });

    const second = makeDeps({ probes: [probeResult(CHALLENGE_HTML, 403)] });
    const outcome = await autoVerifyCloudflare('https://verify-ttl.example.com/v/b', {
      timeoutMs: 5000,
      pollIntervalMs: 1000,
      deps: second.deps,
    });

    expect(outcome).toEqual({ verified: true, reason: 'skipped-recently-verified' });
    expect(second.openedTabs).toEqual([]);
  });

  it('真人 turnstile 不自动点：超时按失败处理、关窗，并进入 host 冷却', async () => {
    const first = makeDeps({ probes: [probeResult(CHALLENGE_HTML, 403)] });
    const outcome = await autoVerifyCloudflare('https://verify-human.example.com/v/a', {
      timeoutMs: 3000,
      pollIntervalMs: 1000,
      deps: first.deps,
    });

    expect(outcome).toEqual({ verified: false, reason: 'timeout' });
    expect(first.closedTabs).toEqual([1]);
    expect(first.probeMock.mock.calls.length).toBeGreaterThanOrEqual(2);

    const second = makeDeps({ probes: [probeResult(REAL_HTML)] });
    const cooled = await autoVerifyCloudflare('https://verify-human.example.com/v/b', {
      timeoutMs: 3000,
      pollIntervalMs: 1000,
      deps: second.deps,
    });

    expect(cooled).toEqual({ verified: false, reason: 'skipped-recently-failed' });
    expect(second.openedTabs).toEqual([]);
  });

  it('开窗失败直接判失败，不探测', async () => {
    const harness = makeDeps({ probes: [probeResult(REAL_HTML)], tabId: null });

    const outcome = await autoVerifyCloudflare('https://verify-open-fail.example.com/v/a', {
      timeoutMs: 3000,
      pollIntervalMs: 1000,
      deps: harness.deps,
    });

    expect(outcome).toEqual({ verified: false, reason: 'tab-open-failed' });
    expect(harness.probeMock).not.toHaveBeenCalled();
    expect(harness.closedTabs).toEqual([]);
  });

  it('标签页加载超时按失败处理，仍会关窗', async () => {
    const harness = makeDeps({ probes: [probeResult(REAL_HTML)], tabLoaded: false });

    const outcome = await autoVerifyCloudflare('https://verify-load-fail.example.com/v/a', {
      timeoutMs: 3000,
      pollIntervalMs: 1000,
      deps: harness.deps,
    });

    expect(outcome).toEqual({ verified: false, reason: 'tab-load-failed' });
    expect(harness.closedTabs).toEqual([1]);
  });

  it('不同 host 并发时不叠加标签页（全局串行）', async () => {
    const first = makeDeps({ probes: [probeResult(CHALLENGE_HTML, 403), probeResult(REAL_HTML)] });
    const second = makeDeps({ probes: [probeResult(REAL_HTML)] });

    const outcomes = await Promise.all([
      autoVerifyCloudflare('https://verify-serial-a.example.com/v/a', { timeoutMs: 5000, pollIntervalMs: 1000, deps: first.deps }),
      autoVerifyCloudflare('https://verify-serial-b.example.com/v/a', { timeoutMs: 5000, pollIntervalMs: 1000, deps: second.deps }),
    ]);

    expect(outcomes.map(item => item.verified)).toEqual([true, true]);
    expect(first.getMaxActiveTabs()).toBe(1);
    expect(second.getMaxActiveTabs()).toBe(1);
  });

  it('非 http(s) 地址不处理', async () => {
    const outcome = await autoVerifyCloudflare('chrome-extension://abc/dashboard.html');
    expect(outcome).toEqual({ verified: false, reason: 'unsupported-url' });
  });
});

describe('ensureCloudflarePassed', () => {
  it('没有 tabs 权限的上下文走 background 消息，并把 verified 透传回来', async () => {
    const sendMessage = vi.fn((message: { type: string }, cb: (resp: unknown) => void) => {
      expect(message.type).toBe('CF:autoVerify');
      cb({ success: true, verified: true, reason: 'verified' });
    });
    vi.stubGlobal('chrome', { runtime: { lastError: null, sendMessage } });

    await expect(ensureCloudflarePassed('https://verify-msg.example.com/v/a')).resolves.toBe(true);
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it('background 未受理或抛错时按未通过处理', async () => {
    vi.stubGlobal('chrome', {
      runtime: {
        lastError: null,
        sendMessage: (_message: unknown, cb: (resp: unknown) => void) => cb({ success: false, verified: false }),
      },
    });

    await expect(ensureCloudflarePassed('https://verify-msg-fail.example.com/v/a')).resolves.toBe(false);
  });

  it('非 http(s) 地址不发起过验', async () => {
    const sendMessage = vi.fn();
    vi.stubGlobal('chrome', { runtime: { lastError: null, sendMessage } });

    await expect(ensureCloudflarePassed('file:///tmp/x.html')).resolves.toBe(false);
    expect(sendMessage).not.toHaveBeenCalled();
  });
});