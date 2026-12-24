/**
 * @file inlinePlayer.test.ts
 * @description 页内播放单测：开关注册与解析、选源优先级/中字窗/预算、缓存命中与过期、按番号解析
 * @module features/inlinePlayer
 */
import { describe, expect, it } from 'vitest';
import { isInlinePlayerEnabled } from './gate';
import { pickByPriority } from './domain/selection';
import { InlinePlayCache, inlineCacheKey } from './domain/cache';
import { resolveInlinePlay } from './application/resolve';
import {
  extractJavrateDetail,
  extractJpttM3u8,
  extractMissavM3u8,
  jpttPageUrl,
  missavFallbackPageUrl,
  missavPageUrl,
} from './sources/extractors';
import { resolveInlineSource } from './sources/resolveSource';
import { buildInlinePlayerDnrRules, registrableDomainOf } from './background/inlinePlayerDnr';
import { pageCodeOk } from './domain/pageGuard';
import { resolutionFailureHeadline, playbackFailurePresentation } from './domain/failureMessage';
import type { InlineFetchText, InlineSourceAttempt, InlineSourceId } from './domain/types';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe('开关解析（veEnableInlinePlayer）', () => {
  it('默认关：未配置、主开关开启都不生效', () => {
    expect(isInlinePlayerEnabled(undefined)).toBe(false);
    expect(isInlinePlayerEnabled({})).toBe(false);
    expect(isInlinePlayerEnabled({ videoEnhancement: {} })).toBe(false);
    expect(isInlinePlayerEnabled({ videoEnhancement: { enabled: true, enableInlinePlayer: false } })).toBe(false);
  });

  it('显式开且主开关开启才生效；主开关关掉时连带失效', () => {
    expect(isInlinePlayerEnabled({ videoEnhancement: { enableInlinePlayer: true } })).toBe(true);
    expect(isInlinePlayerEnabled({ videoEnhancement: { enabled: true, enableInlinePlayer: true } })).toBe(true);
    expect(isInlinePlayerEnabled({ videoEnhancement: { enabled: false, enableInlinePlayer: true } })).toBe(false);
  });
});

describe('选源策略 pickByPriority', () => {
  const ok = (id: InlineSourceId, hasSub = false): InlineSourceAttempt => ({
    ok: true,
    sourceId: id,
    url: `https://cdn.example/${id}.m3u8`,
    hasSub,
    referer: 'https://example.com/',
  });
  const fail = (id: InlineSourceId): InlineSourceAttempt => ({
    ok: false,
    sourceId: id,
    reason: 'no',
  });

  it('固定优先级：多个源先后成功时选数组序靠前的源', async () => {
    const tasks = [
      sleep(15).then(() => ok('MISSAV')),
      sleep(1).then(() => ok('JPTT')),
    ];
    const winner = await pickByPriority(tasks, 500);
    expect(winner?.ok && winner.sourceId).toBe('MISSAV');
  });

  it('中字优先 4s 窗：窗内出现中字源则选中它', async () => {
    const tasks = [
      sleep(1).then(() => ok('MISSAV')),
      sleep(5).then(() => ok('JPTT')),
      sleep(20).then(() => ok('JavRate', true)),
    ];
    const winner = await pickByPriority(tasks, 500, { subPrefer: true, subWaitMs: 80 });
    expect(winner?.ok && winner.sourceId).toBe('JavRate');
  });

  it('中字窗过后立即用最快成功源，后到的中字源不回头', async () => {
    const tasks = [
      sleep(1).then(() => ok('MISSAV')),
      sleep(80).then(() => ok('JavRate', true)),
    ];
    const winner = await pickByPriority(tasks, 500, { subPrefer: true, subWaitMs: 20 });
    expect(winner?.ok && winner.sourceId).toBe('MISSAV');
  });

  it('整体预算到点：没有成功结果就判失败（不无限等待）', async () => {
    const tasks = [sleep(200).then(() => ok('MISSAV')), Promise.resolve(fail('JPTT'))];
    const started = Date.now();
    const winner = await pickByPriority(tasks, 30);
    expect(winner).toBeNull();
    expect(Date.now() - started).toBeLessThan(150);
  });
});

describe('缓存命中与过期（成功 180s / 失败 15s）', () => {
  it('成功结果 180s 内命中，过期后失效', () => {
    let now = 1_000;
    const cache = new InlinePlayCache(() => now);
    const result = resolveResultOk();
    cache.set('SSIS-001|title', result);
    now += 179_999;
    expect(cache.get('SSIS-001|title')).toBe(result);
    now += 1;
    expect(cache.get('SSIS-001|title')).toBeNull();
  });

  it('失败结果 15s 内命中，过期后失效', () => {
    let now = 1_000;
    const cache = new InlinePlayCache(() => now);
    const failure = { status: 'fail' as const, code: 'SSIS-001', diag: 'x', attempts: [] };
    cache.set('k', failure);
    now += 14_999;
    expect(cache.get('k')).toBe(failure);
    now += 1;
    expect(cache.get('k')).toBeNull();
  });

  it('缓存键按正典番号大写 + 标题前 40 字', () => {
    expect(inlineCacheKey('ssis-001', 'a'.repeat(60))).toBe(`SSIS-001|${'a'.repeat(40)}`);
  });
});

function resolveResultOk() {
  return {
    status: 'ok' as const,
    code: 'SSIS-001',
    url: 'https://cdn.surrit.com/abc/playlist.m3u8',
    sourceId: 'MISSAV' as const,
    hasSub: false,
    referer: 'https://missav.ws/',
    attempts: [],
  };
}

const MISSAV_HTML = `<!doctype html><html><head>
<link rel="canonical" href="https://missav.ws/ssis-001">
<title>SSIS-001 テスト作品</title></head>
<body><script>var playlist = "https://abc.surrit.com/xyz/playlist.m3u8";</script></body></html>`;

const JPTT_HTML = `<!doctype html><html><head>
<link rel="canonical" href="https://jptt.tv/video/SSIS-001/">
<title>SSIS-001 test</title></head>
<body><video><source src="//cdn.jptt1.cc/ssis-001/index.m3u8" type="application/x-mpegURL"></video></body></html>`;

const JAVRATE_SEARCH = `<html><body><a href="/movie/detail/ssis-001-abc.html">SSIS-001</a></body></html>`;
const JAVRATE_DETAIL = `<html><head><title>SSIS-001 『中文字幕』作品</title></head><body>
<script type="application/ld+json">{"contentUrl":"https://cdn.avking.xyz/ssis001/master.m3u8","subtitleLanguage":"zh"}</script>
</body></html>`;
const JAVRATE_EMPTY = '<html><body>no result</body></html>';
const JAVRATE_SIGN = JSON.stringify({
  success: true,
  data: { signedUrl: 'https://cdn.avking.xyz/ssis001/master.m3u8?token=T&expires=1&token_path=%2Fssis001%2F' },
});

function fakeFetch(overrides: Partial<Record<string, string>> = {}, seen: string[] = []): InlineFetchText {
  return async (url, init) => {
    seen.push(`${init?.method || 'GET'} ${url}`);
    if (overrides[url] !== undefined) {
      return { ok: true, status: 200, text: overrides[url] };
    }
    if (url === missavPageUrl('SSIS-001')) return { ok: true, status: 200, text: MISSAV_HTML };
    if (url === jpttPageUrl('SSIS-001')) return { ok: true, status: 200, text: JPTT_HTML };
    if (url === 'https://www.javrate.com/search/ssis-001') return { ok: true, status: 200, text: JAVRATE_SEARCH };
    if (url === 'https://www.javrate.com/movie/detail/ssis-001-abc.html') {
      return { ok: true, status: 200, text: JAVRATE_DETAIL };
    }
    if (url === 'https://www.javrate.com/api/bunnytoken/generate') return { ok: true, status: 200, text: JAVRATE_SIGN };
    return { ok: false, status: 404, text: '' };
  };
}

describe('纯解析函数', () => {
  it('MISSAV：提取 surrit playlist，错片/库存不足判否', () => {
    expect(extractMissavM3u8(MISSAV_HTML, 'SSIS-001')).toBe('https://abc.surrit.com/xyz/playlist.m3u8');
    expect(extractMissavM3u8(MISSAV_HTML, 'MIKR-018')).toBeNull();
    const soldOut = MISSAV_HTML.replace('<title>SSIS-001 テスト作品</title>', '<title>在庫切れ</title>');
    expect(extractMissavM3u8(soldOut, 'SSIS-001')).toBeNull();
  });

  it('JPTT：提取 source 相对协议直链；番号不符判否', () => {
    expect(extractJpttM3u8(JPTT_HTML, 'SSIS-001')).toBe('https://cdn.jptt1.cc/ssis-001/index.m3u8');
    expect(extractJpttM3u8(JPTT_HTML, 'OTHER-999')).toBeNull();
  });

  it('JavRate：JSON-LD contentUrl + subtitleLanguage', () => {
    expect(extractJavrateDetail(JAVRATE_DETAIL, 'SSIS-001')).toEqual({
      contentUrl: 'https://cdn.avking.xyz/ssis001/master.m3u8',
      hasSub: true,
    });
    expect(extractJavrateDetail(JAVRATE_DETAIL, 'OTHER-999')).toBeNull();
  });

  it('页面身份守卫：只认路径段，搜索页/查询参数不放行', () => {
    expect(pageCodeOk('<link rel="canonical" href="https://missav.ws/ssis-001">', 'SSIS-001', true)).toBe(true);
    expect(pageCodeOk('<link rel="canonical" href="https://missav.ws/cn/ssis-001/">', 'SSIS-001', true)).toBe(true);
    expect(pageCodeOk('<link rel="canonical" href="https://missav.ws/cn/search/ssis-001">', 'SSIS-001', true)).toBe(false);
    expect(pageCodeOk('<title>SSIS-001の検索結果</title>', 'SSIS-001', true)).toBe(false);
    expect(pageCodeOk('<html><body>no identity</body></html>', 'SSIS-001', true)).toBe(false);
  });
});

describe('解析编排 resolveInlinePlay', () => {
  it('按番号解析而非磁链：请求打的是源站番号页，返回 m3u8', async () => {
    const seen: string[] = [];
    const cache = new InlinePlayCache();
    const result = await resolveInlinePlay({
      code: 'SSIS-001',
      title: 'SSIS-001 テスト作品',
      fetchText: fakeFetch({ 'https://www.javrate.com/search/ssis-001': JAVRATE_EMPTY }, seen),
      cache,
    });
    expect(result.status).toBe('ok');
    if (result.status === 'ok') {
      expect(result.sourceId).toBe('MISSAV');
      expect(result.url).toBe('https://abc.surrit.com/xyz/playlist.m3u8');
    }
    expect(seen.some((line) => line.includes('https://missav123.com/cn/ssis-001/'))).toBe(true);
    expect(seen.some((line) => line.toLowerCase().includes('magnet'))).toBe(false);
  });

  it('MISSAV 失败时落到 JPTT（JavRate 不可用时）', async () => {
    const fetchText = fakeFetch({
      [missavPageUrl('SSIS-001')]: '<html><body>404</body></html>',
      'https://www.javrate.com/search/ssis-001': JAVRATE_EMPTY,
    });
    const result = await resolveInlinePlay({ code: 'SSIS-001', fetchText, cache: new InlinePlayCache(), budgetMs: 2000, retryDelayMs: 0 });
    expect(result.status).toBe('ok');
    if (result.status === 'ok') {
      expect(result.sourceId).toBe('JPTT');
      expect(result.url).toBe('https://cdn.jptt1.cc/ssis-001/index.m3u8');
    }
  });

  it('JavRate 返回签名地址并标记中字', async () => {
    const noHtml = '<html><body>empty</body></html>';
    const fetchText = fakeFetch({
      [missavPageUrl('SSIS-001')]: noHtml,
      [jpttPageUrl('SSIS-001')]: noHtml,
    });
    const result = await resolveInlinePlay({ code: 'SSIS-001', fetchText, cache: new InlinePlayCache(), budgetMs: 2000, retryDelayMs: 0 });
    expect(result.status).toBe('ok');
    if (result.status === 'ok') {
      expect(result.sourceId).toBe('JavRate');
      expect(result.hasSub).toBe(true);
      expect(result.url).toContain('token=T');
    }
  });

  it('成功缓存 180s：第二次命中缓存不再发请求；失败缓存 15s 后自动过期', async () => {
    const seen: string[] = [];
    const cache = new InlinePlayCache();
    const fetchText = fakeFetch({ 'https://www.javrate.com/search/ssis-001': JAVRATE_EMPTY }, seen);
    const firstResolve = await resolveInlinePlay({ code: 'SSIS-001', fetchText, cache, budgetMs: 2000, retryDelayMs: 0 });
    expect(firstResolve.status === 'ok' && firstResolve.sourceId).toBe('MISSAV');
    const before = seen.length;
    const second = await resolveInlinePlay({ code: 'SSIS-001', fetchText, cache, budgetMs: 2000, retryDelayMs: 0 });
    expect(second.status).toBe('ok');
    expect(seen.length).toBe(before);

    // 失败缓存：全源无直链
    const emptySeen: string[] = [];
    const emptyFetch: InlineFetchText = async (url, init) => {
      emptySeen.push(url);
      return { ok: true, status: 200, text: '<html><body>empty</body></html>' };
    };
    const failCache = new InlinePlayCache();
    const failed1 = await resolveInlinePlay({ code: 'ABC-123', fetchText: emptyFetch, cache: failCache, budgetMs: 2000, retryDelayMs: 0 });
    expect(failed1.status).toBe('fail');
    if (failed1.status === 'fail') expect(failed1.diag).toContain('MISSAV:页面无直链');
    const count1 = emptySeen.length;
    const failed2 = await resolveInlinePlay({ code: 'ABC-123', fetchText: emptyFetch, cache: failCache, budgetMs: 2000, retryDelayMs: 0 });
    expect(failed2.status).toBe('fail');
    expect(emptySeen.length).toBe(count1);
  });

  it('换源/重试的 force 解析忽略失败缓存，重新发请求', async () => {
    const seen: string[] = [];
    const cache = new InlinePlayCache();
    const fetchText: InlineFetchText = async (url) => {
      seen.push(url);
      return { ok: true, status: 200, text: '<html><body>empty</body></html>' };
    };
    const first = await resolveInlinePlay({ code: 'ABC-123', fetchText, cache, budgetMs: 2000, retryDelayMs: 0 });
    expect(first.status).toBe('fail');
    const count = seen.length;
    const forced = await resolveInlinePlay({ code: 'ABC-123', fetchText, cache, budgetMs: 2000, retryDelayMs: 0, force: true });
    expect(forced.status).toBe('fail');
    expect(seen.length).toBeGreaterThan(count);
  });

  it('换下一个源跳过已试过的源；重试清缓存后重新解析', async () => {
    const seen: string[] = [];
    const cache = new InlinePlayCache();
    const fetchText = fakeFetch({
      [missavPageUrl('SSIS-001')]: '<html><body>404</body></html>',
      'https://www.javrate.com/search/ssis-001': JAVRATE_EMPTY,
    }, seen);
    const first = await resolveInlinePlay({ code: 'SSIS-001', fetchText, cache, budgetMs: 2000, retryDelayMs: 0 });
    expect(first.status).toBe('ok');
    const next = await resolveInlinePlay({
      code: 'SSIS-001',
      fetchText,
      cache,
      skipSourceIds: ['MISSAV'],
      budgetMs: 2000,
      retryDelayMs: 0,
    });
    expect(next.status).toBe('ok');
    if (next.status === 'ok') expect(next.sourceId).toBe('JPTT');
    expect(seen.filter((l) => l.includes('missav123.com/cn/ssis-001/')).length).toBe(1);
    // 镜像 200 无直链不重试；本域 404 属网络/HTTP 失败，重试一次共 2 次
    expect(seen.filter((l) => l.includes('missav123.com/cn/ssis-001/')).length).toBe(1);
    expect(seen.filter((l) => l.includes('missav.ws/SSIS-001/')).length).toBe(2);
  });
});

describe('页内播放弹层源状态回调与 PotPlayer 文本', () => {
  it('onAttempt 在每个源落定后回调，供弹层实时显示可播源', async () => {
    const seen: string[] = [];
    const fetchText = fakeFetch({ 'https://www.javrate.com/search/ssis-001': JAVRATE_EMPTY });
    const result = await resolveInlinePlay({
      code: 'SSIS-001',
      fetchText,
      cache: new InlinePlayCache(),
      budgetMs: 2000,
      retryDelayMs: 0,
      onAttempt: (attempt) => seen.push(`${attempt.sourceId}:${attempt.ok ? 'ok' : 'fail'}`),
    });
    expect(result.status).toBe('ok');
    expect(seen).toEqual(expect.arrayContaining(['MISSAV:ok', 'JPTT:ok', 'JavRate:fail']));
  });

  it('PotPlayer 剪贴板文本使用参考项目的协议指令格式（含 UA / Referer / Title）', async () => {
    const { buildPotPlayerClipboardText, POTPLAYER_CLIPBOARD_PROTOCOL } = await import('./content/potplayer');
    expect(buildPotPlayerClipboardText('https://cdn.example/a.m3u8', 'https://jptt.tv/', 'ABC-123', 'TestAgent/1.0')).toBe(
      'potplayer://https://cdn.example/a.m3u8 /current /user_agent="TestAgent/1.0" /referer="https://jptt.tv/" /title="ABC-123"',
    );
    expect(buildPotPlayerClipboardText('', 'https://jptt.tv/', 'ABC-123', 'TestAgent/1.0')).toBe('');
    expect(POTPLAYER_CLIPBOARD_PROTOCOL).toBe('potplayer:///current/clipboard');
  });
});


describe('MISSAV 镜像优先 / 重试 / Cloudflare 回退', () => {
  it('优先请求 missav123.com 镜像并带 Referer/Origin；失败落 missav.ws 并换 Referer', async () => {
    const calls: Array<{ url: string; headers?: Record<string, string> }> = [];
    const fetchText: InlineFetchText = async (url, init) => {
      calls.push({ url, headers: init?.headers });
      if (url === missavPageUrl('SSIS-001')) {
        return { ok: true, status: 200, text: MISSAV_HTML.replace('https://abc.surrit.com/xyz/playlist.m3u8', 'https://mirror.surrit.com/xyz/playlist.m3u8') };
      }
      return { ok: false, status: 404, text: '' };
    };
    const result = await resolveInlineSource('MISSAV', 'SSIS-001', fetchText, { retryDelayMs: 0 });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.url).toContain('mirror.surrit.com');
      expect(result.referer).toBe('https://missav123.com/');
    }
    expect(calls[0].url).toBe('https://missav123.com/cn/ssis-001/');
    expect(calls[0].headers?.Referer).toBe('https://missav123.com/');
    expect(calls[0].headers?.Origin).toBe('https://missav123.com');

    // 镜像失败 → 回落 missav.ws
    const fallbackCalls: string[] = [];
    const fallbackFetch: InlineFetchText = async (url, init) => {
      fallbackCalls.push(url);
      if (url === missavPageUrl('SSIS-001')) return { ok: false, status: 404, text: '' };
      if (url === missavFallbackPageUrl('SSIS-001')) {
        expect(init?.headers?.Referer).toBe('https://missav.ws/');
        expect(init?.headers?.Origin).toBe('https://missav.ws');
        return { ok: true, status: 200, text: MISSAV_HTML };
      }
      return { ok: false, status: 404, text: '' };
    };
    const fallback = await resolveInlineSource('MISSAV', 'SSIS-001', fallbackFetch, { retryDelayMs: 0 });
    expect(fallback.ok).toBe(true);
    if (fallback.ok) expect(fallback.referer).toBe('https://missav.ws/');
    expect(fallbackCalls).toContain('https://missav.ws/SSIS-001/');
  });

  it('网络失败重试一次（同 URL 再发一次）', async () => {
    let calls = 0;
    const fetchText: InlineFetchText = async (url) => {
      calls += 1;
      if (url === jpttPageUrl('SSIS-001')) {
        if (calls === 1) throw new Error('network');
        return { ok: true, status: 200, text: JPTT_HTML };
      }
      return { ok: false, status: 404, text: '' };
    };
    const result = await resolveInlineSource('JPTT', 'SSIS-001', fetchText, { retryDelayMs: 0 });
    expect(result.ok).toBe(true);
    expect(calls).toBe(2);
  });

  it('403/CF 优先复用过验；过验后重发成功；仍被拦则回退真实标签 HTML', async () => {
    const challenge = '<html><head><title>Just a moment...</title></head><body>checking your browser</body></html>';
    let fetchCalls = 0;
    let cfSignal = 0;
    const fetchText: InlineFetchText = async () => {
      fetchCalls += 1;
      if (fetchCalls === 1) return { ok: false, status: 403, text: challenge };
      return { ok: true, status: 200, text: MISSAV_HTML };
    };
    const passed = await resolveInlineSource('MISSAV', 'SSIS-001', fetchText, {
      retryDelayMs: 0,
      onCfFallback: () => { cfSignal += 1; },
      ensurePassed: async () => true,
    });
    expect(passed.ok).toBe(true);
    expect(fetchCalls).toBe(2);
    expect(cfSignal).toBeGreaterThan(0);

    let tabCalled = 0;
    const blockedFetch: InlineFetchText = async () => ({ ok: false, status: 403, text: '' });
    const viaTab = await resolveInlineSource('MISSAV', 'SSIS-001', blockedFetch, {
      retryDelayMs: 0,
      ensurePassed: async () => false,
      fetchViaTab: async () => {
        tabCalled += 1;
        return MISSAV_HTML;
      },
    });
    expect(viaTab.ok).toBe(true);
    expect(tabCalled).toBe(1);
  });

  it('解析阶段失败按真实原因给标题，不写防盗链；播放阶段 403 才提示防盗链', async () => {
    const result = await resolveInlinePlay({
      code: 'ABC-123',
      fetchText: async () => ({ ok: false, status: 0, text: '' }),
      cache: new InlinePlayCache(),
      budgetMs: 2000,
      retryDelayMs: 0,
      ensurePassed: async () => false,
      fetchViaTab: async () => null,
    });
    expect(result.status).toBe('fail');
    if (result.status === 'fail') {
      expect(result.diag).toContain('MISSAV:页面不可达');
      expect(result.diag).toContain('JPTT:页面不可达');
      expect(result.diag).toContain('JavRate:搜索页不可达');
      expect(resolutionFailureHeadline(result)).toBe('源页面不可达');
    }
    const mixed = await resolveInlinePlay({
      code: 'ABC-124',
      fetchText: async (url) => {
        if (url.includes('surrit') || url.includes('jptt') || url.includes('missav') || url.includes('search')) {
          return { ok: true, status: 200, text: '<html><body>empty</body></html>' };
        }
        return { ok: false, status: 404, text: '' };
      },
      cache: new InlinePlayCache(),
      budgetMs: 2000,
      retryDelayMs: 0,
    });
    expect(mixed.status).toBe('fail');
    if (mixed.status === 'fail') expect(resolutionFailureHeadline(mixed)).toBe('未找到可播放源');
    expect(resolutionFailureHeadline(null)).toBe('未找到可播放源');
    expect(playbackFailurePresentation('HTTP 403').title).toContain('防盗链');
    expect(playbackFailurePresentation('媒体加载失败').title).not.toContain('防盗链');
  });
});

describe('DNR 规则覆盖子清单/分片域名', () => {
  it('按 m3u8 host + 可注册域生成规则，覆盖同族子域并落在 22000-22031 段', () => {
    expect(registrableDomainOf('videocdn.avking.xyz')).toBe('avking.xyz');
    expect(registrableDomainOf('cdn.example.com.cn')).toBe('example.com.cn');
    const rules = buildInlinePlayerDnrRules({
      url: 'https://videocdn.avking.xyz/ssis001/master.m3u8',
      referer: 'https://www.javrate.com/',
    });
    const filters = rules.map((rule) => (rule.condition as { urlFilter?: string }).urlFilter);
    expect(filters).toContain('||videocdn.avking.xyz^');
    expect(filters).toContain('||avking.xyz^');
    expect(rules.every((rule) => rule.id >= 22000 && rule.id <= 22031)).toBe(true);
    expect(rules.filter((rule) => (rule.action as { type?: string }).type === 'modifyHeaders').length).toBe(4);
    // 额外发现的分片域名也被覆盖
    const extra = buildInlinePlayerDnrRules({
      url: 'https://abc.surrit.com/xyz/playlist.m3u8',
      referer: 'https://missav.ws/',
      extraHosts: ['https://cdn2.example-cdn.net/seg'],
    });
    expect(extra.map((rule) => (rule.condition as { urlFilter?: string }).urlFilter)).toContain('||example-cdn.net^');
  });
});
