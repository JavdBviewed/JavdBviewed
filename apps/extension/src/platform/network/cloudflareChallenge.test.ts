/**
 * @file cloudflareChallenge.test.ts
 * @description Cloudflare 挑战识别与过验编排的判定口径测试
 * @module platform/network
 */
import { describe, expect, it, vi } from 'vitest';
import {
  CF_CHALLENGE_STATUSES,
  isCloudflareChallengeResponse,
  isCloudflareChallengeStatus,
  isCloudflareChallengeText,
} from './cloudflareChallenge';
import { retryOnCloudflareChallenge } from './cloudflareGuard';

describe('Cloudflare 挑战识别', () => {
  it('强标记命中即挑战，不看状态码与正常骨架', () => {
    const html = '<html><body><script>window._cf_chl_opt={}</script><main>占位</main></body></html>';
    expect(isCloudflareChallengeText(html, 200)).toBe(true);
    expect(isCloudflareChallengeText('<div id="challenge-platform"></div>', 403)).toBe(false);
    expect(isCloudflareChallengeText('<html><div class="cf-challenge-running"></div></html>')).toBe(true);
  });

  it('弱标记 + 挑战状态码才算挑战', () => {
    const html = '<html><body><form id="challenge-form" class="cf-turnstile"></form></body></html>';
    expect(isCloudflareChallengeText(html, 403)).toBe(true);
    expect(isCloudflareChallengeText(html, 503)).toBe(true);
  });

  it('弱标记 + 200 且看得到正常骨架时不算挑战（表单自带 turnstile、正文提到 Just a moment）', () => {
    const html = '<html><body><div class="video-meta"></div><p>Just a moment later</p><form class="cf-turnstile"></form></body></html>';
    expect(isCloudflareChallengeText(html, 200)).toBe(false);
  });

  it('弱标记 + 200 且没有任何正常骨架时仍判挑战（挑战页最小化渲染）', () => {
    expect(isCloudflareChallengeText('<html><head><title>Just a moment...</title></head></html>', 200)).toBe(true);
  });

  it('普通 javdb 页面不误判', () => {
    const html = '<html><body><div class="movie-list"><div class="panel-block">正常内容</div></div></body></html>';
    expect(isCloudflareChallengeText(html, 200)).toBe(false);
    expect(isCloudflareChallengeText(html, 403)).toBe(false);
  });

  it('空正文与非 HTML 响应不判挑战', () => {
    expect(isCloudflareChallengeText('', 403)).toBe(false);
    expect(isCloudflareChallengeText(null, 403)).toBe(false);
    expect(isCloudflareChallengeResponse({ status: 403, text: '{"msg":"just a moment"}', contentType: 'application/json' })).toBe(false);
    expect(isCloudflareChallengeResponse({ status: 403, text: '<html>Just a moment</html>', contentType: 'text/html; charset=UTF-8' })).toBe(true);
  });

  it('挑战状态码档位固定为 403/429/503', () => {
    expect(CF_CHALLENGE_STATUSES).toEqual([403, 429, 503]);
    expect(isCloudflareChallengeStatus(403)).toBe(true);
    expect(isCloudflareChallengeStatus(429)).toBe(true);
    expect(isCloudflareChallengeStatus(503)).toBe(true);
    expect(isCloudflareChallengeStatus(500)).toBe(false);
    expect(isCloudflareChallengeStatus(undefined)).toBe(false);
  });
});

describe('retryOnCloudflareChallenge 编排', () => {
  it('没有挑战时只发一次，不碰过验', async () => {
    const ensurePassed = vi.fn(async () => true);
    const attempt = vi.fn(async () => ({ value: 'ok', challenge: false }));

    const outcome = await retryOnCloudflareChallenge(attempt, { url: 'https://a.example.com/x', deps: { ensurePassed } });

    expect(outcome).toEqual({ value: 'ok', retried: false, verified: false });
    expect(attempt).toHaveBeenCalledTimes(1);
    expect(ensurePassed).not.toHaveBeenCalled();
  });

  it('挑战 + 过验成功时原样重发一次，并标记 retry', async () => {
    const ensurePassed = vi.fn(async () => true);
    const attempt = vi.fn(async (ctx: { retry: boolean }) => ({
      value: ctx.retry ? 'real page' : 'challenge page',
      challenge: !ctx.retry,
    }));

    const outcome = await retryOnCloudflareChallenge(attempt, { url: 'https://b.example.com/x', deps: { ensurePassed } });

    expect(outcome).toEqual({ value: 'real page', retried: true, verified: true });
    expect(attempt.mock.calls.map(call => call[0])).toEqual([{ retry: false }, { retry: true }]);
  });

  it('过验失败时返回首次结果（与改造前一致），不重发', async () => {
    const ensurePassed = vi.fn(async () => false);
    const attempt = vi.fn(async () => ({ value: 'challenge page', challenge: true }));

    const outcome = await retryOnCloudflareChallenge(attempt, { url: 'https://c.example.com/x', deps: { ensurePassed } });

    expect(outcome).toEqual({ value: 'challenge page', retried: false, verified: false });
    expect(attempt).toHaveBeenCalledTimes(1);
  });

  it('过验抛错按失败处理', async () => {
    const ensurePassed = vi.fn(async () => { throw new Error('boom'); });
    const attempt = vi.fn(async () => ({ value: 'challenge page', challenge: true }));

    const outcome = await retryOnCloudflareChallenge(attempt, { url: 'https://d.example.com/x', deps: { ensurePassed } });

    expect(outcome.verified).toBe(false);
    expect(attempt).toHaveBeenCalledTimes(1);
  });

  it('显式关闭时连过验都不调', async () => {
    const ensurePassed = vi.fn(async () => true);
    const attempt = vi.fn(async () => ({ value: 'challenge page', challenge: true }));

    const outcome = await retryOnCloudflareChallenge(attempt, {
      url: 'https://e.example.com/x',
      enabled: false,
      deps: { ensurePassed },
    });

    expect(outcome.retried).toBe(false);
    expect(ensurePassed).not.toHaveBeenCalled();
  });
});