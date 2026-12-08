/**
 * @file profileDiagEntry.ts
 * @description 账号信息实勘入口：控制台一行先报「会请求哪个地址、几次、会写哪张表」，显式传参才真发
 * @module dashboard
 *
 * 用法（控制面板 dashboard 的开发者控制台）：
 *   1. `await window.__JAVDB_PROFILE_DIAG__()` —— **默认只报数**：一条请求都不发、一个字段都不写，
 *      回「会请求哪个地址、最多几次、读完会写哪张表」；
 *   2. 要真查一遍：`await window.__JAVDB_PROFILE_DIAG__({ apply: true })` —— 真发请求；
 *      发之前先打一条提示写明地址、次数与要写的表；
 *   3. 要交给我们：`copy(JSON.stringify(await window.__JAVDB_PROFILE_DIAG__({ apply: true }), null, 2))`。
 *
 * 这个入口**不猜**：它把三件仍然含糊的事各自量一遍——
 *   ① 后台那条路：走的就是同步按钮用的同一条消息，量出耗时与后台给的缘由；
 *   ② 当前线路是哪个域：账号页请求打在哪，就按哪个域算；
 *   ③ 这一域的登录态与通行令牌在不在：只列 cookie 名字与所属域，值不出门。
 *
 * 为什么要它：同步失败的话术已经改准，但"线路是镜像域、通行令牌只在主域"这类情形，
 * 单看一句提示仍分不出是没登录还是没带上令牌。名字与域摆在一起就能分。
 *
 * 注意：这条消息在后台除了读账号页，还会把读到的账号名/邮箱/想看与已看计数写回本机
 * （「账号信息」这张表），并排一次云同步上传。所以它不算纯只读入口：默认只在控制台上报数，
 * 真要发得显式传 `{ apply: true }`。
 */

/** 后台账号页请求的观测结果。 */
export type ProfileDiagBackground = {
  /** 后台是否读到账号页（与同步按钮走同一条消息）。 */
  ok: boolean;
  /** 这次问话花了多久。 */
  elapsedMs: number;
  /** 后台给的缘由原文（成功时为空）。 */
  error: string;
};

/** 登录态名字的观测结果（只有名字与域，没有值）。 */
export type ProfileDiagSession = {
  /** 登记在册、上传时会带走的名字。 */
  registeredNames: readonly string[];
  /** 本机这一域族实际存着的名字。 */
  presentNames: string[];
  /** 通行令牌落在哪些域上（确认"只在一个域上有"这件事）。 */
  clearanceDomains: string[];
};

export type ProfileDiagResult = {
  checkedAt: number;
  /** 当前线路（同步实际会用的地址）。 */
  route: string;
  /** 账号页请求打在哪一个域。 */
  origin: string;
  background: ProfileDiagBackground;
  session: ProfileDiagSession;
  /** 一句人话结论：这一环断在哪。 */
  reading: string;
};

type SendMessage = (
  message: unknown,
  callback: (response: { success?: boolean; profile?: unknown; error?: string } | undefined) => void,
) => void;

/** 预演结果：只报数，不发请求、不写任何表。 */
export type ProfileDiagPreview = {
  checkedAt: number;
  /** 当前线路（同步实际会用的地址）。 */
  route: string;
  /** 账号页请求会打在哪个域。 */
  origin: string;
  mode: 'preview';
  /** 真发时会请求的地址与次数（这一步一次都不发）。 */
  requests: Array<{ method: string; url: string; times: string; why: string }>;
  /** 真发会写哪张表、写什么。 */
  writes: Array<{ table: string; what: string }>;
  /** 下一步怎么走（人照着敲）。 */
  next: string;
};

/** 写进本机的那张表，人话名字（提示语里这样说）。 */
export const PROFILE_TABLE_LABEL = '账号信息';

/** 发请求之前那条确认提示的原文：会请求什么、会写哪张表、影响多少条。 */
export function buildProfileDiagNotice(origin: string): string {
  const base = origin || '（线路还读不出来）';
  return `[${PROFILE_TABLE_LABEL}] 开始请求：${base}/users/profile（最多 3 次：账号页本身、被拦时改用当前标签页再读一次、成功后再读一次取详情）。`
    + `读到后会把「${PROFILE_TABLE_LABEL}」这张表写回本机（1 条），并排一次云同步上传。`;
}

export type ProfileDiagDeps = {
  getJavDBRoute?: () => Promise<string>;
  sendMessage?: SendMessage;
  readNames?: (siteId: string) => Promise<{
    registeredNames: readonly string[];
    items: ReadonlyArray<{ name: string; domain: string }>;
  }>;
  now?: () => number;
};

const CLEARANCE_NAME = 'cf_clearance';
const SESSION_NAMES = ['_jdb_session', 'over18', 'cf_clearance'];

function describeReading(background: ProfileDiagBackground, origin: string, clearanceDomains: string[]): string {
  if (background.ok) return '后台读到了账号页，账号信息这一环是通的';

  const host = (() => {
    try {
      return new URL(origin).hostname;
    } catch {
      return '';
    }
  })();

  if (/请求没发出去/.test(background.error)) return '请求没出本机：线路或网络不通，换一条线路再试';
  if (/HTTP\s*5\d\d/.test(background.error)) return '账号页那头出错（服务器 5xx），过一会儿再试';
  if (/HTTP\s*4\d\d/.test(background.error)) {
    return clearanceDomains.length > 0 && host && !clearanceDomains.some((domain) => domain.endsWith(host) || host.endsWith(domain.replace(/^\./, '')))
      ? `账号页被拦（${background.error}）：通行令牌只在 ${clearanceDomains.join('、')} 上，当前线路是 ${host}，这一域没有令牌`
      : `账号页被拦（${background.error}）：多半是通行验证没过，在该域打开一次站点让它自己过一遍`;
  }
  if (/未登录|登录页/.test(background.error)) {
    return clearanceDomains.length > 0 && host && !clearanceDomains.some((domain) => domain.endsWith(host) || host.endsWith(domain.replace(/^\./, '')))
      ? `请求被带到登录页：登录态与通行令牌都在别的域上，当前线路 ${host} 没带上`
      : '请求被带到登录页：这一域确实没有可用的登录态，在该域登录一次即可';
  }
  if (/空内容/.test(background.error)) return '账号页返回空内容：多半被中间环节截了，换一条线路再试';
  return `账号页没认出登录状态：${background.error}`;
}

async function runProfileDiag(deps: ProfileDiagDeps = {}): Promise<ProfileDiagResult> {
  const now = deps.now ?? Date.now;
  const getJavDBRoute = deps.getJavDBRoute ?? (async () => (await import('../features/routeManagement')).getJavDBRoute());
  const sendMessage: SendMessage =
    deps.sendMessage ??
    ((message, callback) => {
      chrome.runtime.sendMessage(message, callback);
    });
  const readNames =
    deps.readNames ??
    (async (siteId: string) => {
      const { readSiteSessionCookieNames } = await import('../features/cloudSync/siteSessionVault');
      return readSiteSessionCookieNames(siteId);
    });

  let route = '';
  let origin = '';
  try {
    route = await getJavDBRoute();
    origin = new URL(route).origin;
  } catch {
    route = route || '';
    origin = origin || '';
  }

  const startedAt = now();
  const background = await new Promise<ProfileDiagBackground>((resolve) => {
    let settled = false;
    const finish = (ok: boolean, error: string) => {
      if (settled) return;
      settled = true;
      resolve({ ok, elapsedMs: Math.max(0, now() - startedAt), error });
    };
    try {
      sendMessage({ type: 'fetch-user-profile' }, (response) => {
        if (response?.success) finish(true, '');
        else finish(false, response?.error ? String(response.error) : '后台没有说明原因');
      });
    } catch (error) {
      finish(false, error instanceof Error ? error.message : '问后台这一步就没发出去');
    }
  });

  let registeredNames: readonly string[] = [];
  let items: ReadonlyArray<{ name: string; domain: string }> = [];
  try {
    const probe = await readNames('javdb');
    registeredNames = probe.registeredNames;
    items = probe.items;
  } catch {
    // 读不到名字不影响上面那条结论，照样把实情交出去
  }

  const presentNames = items.map((item) => item.name);
  const clearanceDomains = Array.from(
    new Set(
      items
        .filter((item) => item.name === CLEARANCE_NAME)
        .map((item) => item.domain)
        .filter((domain): domain is string => typeof domain === 'string' && domain !== ''),
    ),
  ).sort();

  return {
    checkedAt: now(),
    route,
    origin,
    background,
    session: { registeredNames, presentNames, clearanceDomains },
    reading: describeReading(background, origin, clearanceDomains),
  };
}

declare global {
  interface Window {
    __JAVDB_PROFILE_DIAG__?: (options?: ProfileDiagEntryRequest) => Promise<ProfileDiagResult | ProfileDiagPreview>;
  }
}

/** 入口请求：省略 = 只报数；`apply: true` 才真发请求。 */
export type ProfileDiagEntryRequest = {
  apply?: boolean;
};

/** 缺省的提示出口：控制台上打一行，打不出去也不影响后面那一步。 */
function defaultNoticeLog(line: string): void {
  try {
    console.log(line);
  } catch {
    // 控制台不可用就不打
  }
}

/** 只报数的预演：会请求哪个地址、最多几次、会写哪张表。不读页面、不发请求。 */
export async function describeProfileDiagPreview(deps: ProfileDiagDeps = {}): Promise<ProfileDiagPreview> {
  const now = deps.now ?? Date.now;
  const getJavDBRoute = deps.getJavDBRoute ?? (async () => (await import('../features/routeManagement')).getJavDBRoute());
  let route = '';
  let origin = '';
  try {
    route = await getJavDBRoute();
    origin = new URL(route).origin;
  } catch {
    // 线路读不出来就照实说，别拿一句"未登录"糊过去
    route = route || '';
    origin = origin || '';
  }
  const base = origin || '（线路还读不出来）';
  return {
    checkedAt: now(),
    route,
    origin,
    mode: 'preview',
    requests: [
      {
        method: 'GET',
        url: `${base}/users/profile`,
        times: '最多 3 次（账号页本身；被拦时改用当前标签页再读一次；成功后再读一次取详情）',
        why: '读账号页，判断这一环断在哪儿',
      },
    ],
    writes: [
      {
        table: PROFILE_TABLE_LABEL,
        what: '把账号名/邮箱/想看与已看计数写回本机（1 条），并排一次云同步上传',
      },
    ],
    next: '要真发：await window.__JAVDB_PROFILE_DIAG__({ apply: true })',
  };
}

/**
 * 控制台入口真正跑的那一层：默认只报数；`apply: true` 才发请求，发之前先打一条确认提示。
 */
export async function runProfileDiagEntry(
  options: ProfileDiagEntryRequest = {},
  deps: ProfileDiagDeps = {},
  log: (line: string) => void = defaultNoticeLog,
): Promise<ProfileDiagResult | ProfileDiagPreview> {
  if (options.apply !== true) return describeProfileDiagPreview(deps);
  const preview = await describeProfileDiagPreview(deps);
  log(buildProfileDiagNotice(preview.origin));
  return runProfileDiag(deps);
}

/** 挂到 window 上供控制台调用（幂等：重复调用不覆盖成多个包装）。 */
export function installProfileDiagConsoleEntry(host: Window = window): void {
  if (host.__JAVDB_PROFILE_DIAG__) return;
  host.__JAVDB_PROFILE_DIAG__ = (options = {}) => runProfileDiagEntry(options);
}

/** 导出给测试用；控制台入口不暴露它。 */
export const __testing = {
  runProfileDiag,
  runProfileDiagEntry,
  describeProfileDiagPreview,
  buildProfileDiagNotice,
  describeReading,
  SESSION_NAMES,
};
