/**
 * @file profileDiagEntry.test.ts
 * @description 账号信息实勘入口：把"断在哪一环"量出来，且不泄漏任何值
 * @module dashboard
 */
import { describe, expect, it, vi } from 'vitest';
import { __testing } from './profileDiagEntry';

const { runProfileDiag, runProfileDiagEntry, describeProfileDiagPreview, buildProfileDiagNotice, describeReading } = __testing;

const ROUTE = 'https://javdb570.com';

function makeDeps(opts: {
  response?: { success?: boolean; error?: string };
  items?: Array<{ name: string; domain: string }>;
  registeredNames?: string[];
  route?: string;
}) {
  return {
    now: () => 1_000,
    getJavDBRoute: vi.fn(async () => opts.route ?? ROUTE),
    sendMessage: vi.fn((_message: unknown, callback: (res: unknown) => void) => {
      callback(opts.response ?? { success: true });
    }),
    readNames: vi.fn(async () => ({
      registeredNames: opts.registeredNames ?? ['_jdb_session', 'over18', 'cf_clearance'],
      items: opts.items ?? [],
    })),
  };
}

describe('账号信息实勘', () => {
  it('后台读到了就直说通了，并把线路与域一起给出', async () => {
    const deps = makeDeps({ response: { success: true } });
    const result = await runProfileDiag(deps as never);
    expect(result.origin).toBe('https://javdb570.com');
    expect(result.background.ok).toBe(true);
    expect(result.reading).toBe('后台读到了账号页，账号信息这一环是通的');
  });

  it('通行令牌只在主域、线路却是镜像域：结论要点明这一层', async () => {
    const deps = makeDeps({
      response: { success: false, error: '账号页返回 HTTP 403' },
      items: [
        { name: 'cf_clearance', domain: '.javdb.com' },
        { name: '_jdb_session', domain: '.javdb.com' },
      ],
    });
    const result = await runProfileDiag(deps as never);
    expect(result.session.clearanceDomains).toEqual(['.javdb.com']);
    expect(result.session.presentNames).toContain('_jdb_session');
    expect(result.reading).toContain('通行令牌只在 .javdb.com 上');
    expect(result.reading).toContain('javdb570.com');
  });

  it('令牌就在当前域上：结论指向通行验证本身，不再往域名上引', async () => {
    const deps = makeDeps({
      response: { success: false, error: '账号页返回 HTTP 403' },
      items: [{ name: 'cf_clearance', domain: '.javdb570.com' }],
    });
    const result = await runProfileDiag(deps as never);
    expect(result.reading).toContain('多半是通行验证没过');
    expect(result.reading).not.toContain('通行令牌只在');
  });

  it('没登录与线路不通各有各的说法', async () => {
    const notLogged = await runProfileDiag(makeDeps({ response: { success: false, error: '未登录 JavDB（请求被带到登录页）' } }) as never);
    expect(notLogged.reading).toContain('这一域确实没有可用的登录态');

    const offline = await runProfileDiag(makeDeps({ response: { success: false, error: '请求没发出去：线路或网络不通' } }) as never);
    expect(offline.reading).toContain('换一条线路');

    const serverError = await runProfileDiag(makeDeps({ response: { success: false, error: '账号页返回 HTTP 503' } }) as never);
    expect(serverError.reading).toContain('服务器 5xx');
  });

  it('后台不回话也要给结论，不吊着', async () => {
    const deps = makeDeps({});
    deps.sendMessage = vi.fn((_m: unknown, cb: (res: unknown) => void) => cb(undefined)) as never;
    const result = await runProfileDiag(deps as never);
    expect(result.background.ok).toBe(false);
    expect(result.background.error).toBe('后台没有说明原因');
    expect(result.reading).toContain('后台没有说明原因');
  });

  it('读不到名字也不影响结论', async () => {
    const deps = makeDeps({ response: { success: false, error: '账号页返回了空内容' } });
    deps.readNames = vi.fn(async () => { throw new Error('cookies api 不可用'); }) as never;
    const result = await runProfileDiag(deps as never);
    expect(result.session.presentNames).toEqual([]);
    expect(result.reading).toContain('空内容');
  });

  it('结论里不出现 cookie 值，只有名字与域', async () => {
    const deps = makeDeps({
      response: { success: false, error: '账号页返回 HTTP 403' },
      items: [{ name: 'cf_clearance', domain: '.javdb.com' }],
    });
    const result = await runProfileDiag(deps as never);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('SHOULD-NEVER');
    expect(Object.keys(result.session).sort()).toEqual(['clearanceDomains', 'presentNames', 'registeredNames']);
  });

  it('describeReading 对未知缘由老实交原文', () => {
    expect(describeReading({ ok: false, elapsedMs: 5, error: '账号页打开了，但没认出登录状态（页面结构可能变了）' }, ROUTE, []))
      .toContain('页面结构可能变了');
  });
});

describe('默认只报数：不发请求、不写账号信息', () => {
  it('不带参数时不发消息，只回会请求哪个地址、最多几次、会写哪张表', async () => {
    const deps = makeDeps({});
    const preview = await describeProfileDiagPreview(deps as never);
    expect(deps.sendMessage).not.toHaveBeenCalled();
    expect(preview.mode).toBe('preview');
    expect(preview.origin).toBe(ROUTE);
    expect(preview.requests).toHaveLength(1);
    expect(preview.requests[0].url).toBe(`${ROUTE}/users/profile`);
    expect(preview.requests[0].times).toContain('最多 3 次');
    expect(preview.writes[0].table).toBe('账号信息');
    expect(preview.writes[0].what).toContain('1 条');
  });

  it('入口默认走预演那条路，后台一条消息都收不到', async () => {
    const deps = makeDeps({});
    const lines: string[] = [];
    const result = await runProfileDiagEntry({}, deps as never, (line: string) => lines.push(line));
    expect(deps.sendMessage).not.toHaveBeenCalled();
    expect(deps.readNames).not.toHaveBeenCalled();
    expect(lines).toEqual([]);
    expect('mode' in result && result.mode).toBe('preview');
  });

  it('显式给 apply: false 也不算同意', async () => {
    const deps = makeDeps({});
    const result = await runProfileDiagEntry({ apply: false }, deps as never, () => {});
    expect(deps.sendMessage).not.toHaveBeenCalled();
    expect('mode' in result && result.mode).toBe('preview');
  });
});

describe('apply 才真发，发之前先出确认提示', () => {
  it('传 apply 才发消息，且提示里写明地址、次数与要写的表，提示先于请求', async () => {
    const deps = makeDeps({ response: { success: true } });
    const lines: string[] = [];
    const sendOrder: string[] = [];
    deps.sendMessage = vi.fn((_m: unknown, cb: (res: unknown) => void) => {
      sendOrder.push('send');
      cb({ success: true });
    }) as never;
    const result = await runProfileDiagEntry({ apply: true }, deps as never, (line: string) => {
      lines.push(line);
      sendOrder.push('log');
    });

    expect(deps.sendMessage).toHaveBeenCalledTimes(1);
    const notice = buildProfileDiagNotice(ROUTE);
    expect(notice).toContain(`${ROUTE}/users/profile`);
    expect(notice).toContain('最多 3 次');
    expect(notice).toContain('账号信息');
    expect(notice).toContain('1 条');
    expect(lines).toEqual([notice]);
    expect(sendOrder).toEqual(['log', 'send']);
    expect('background' in result && result.background.ok).toBe(true);
  });
});
