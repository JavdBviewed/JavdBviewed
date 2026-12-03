/**
 * @file profileDiagEntry.ts
 * @description 账号信息实勘入口：控制台一行问清"账号页到底是哪一环没拿到"
 * @module dashboard
 *
 * 用法（控制面板 dashboard 的开发者控制台）：
 *   1. `await window.__JAVDB_PROFILE_DIAG__()` —— 只读查一遍；
 *   2. 要交给我们：`copy(JSON.stringify(await window.__JAVDB_PROFILE_DIAG__(), null, 2))`。
 *
 * 这个入口**不猜**：它把三件仍然含糊的事各自量一遍——
 *   ① 后台那条路：走的就是同步按钮用的同一条消息，量出耗时与后台给的缘由；
 *   ② 当前线路是哪个域：账号页请求打在哪，就按哪个域算；
 *   ③ 这一域的登录态与通行令牌在不在：只列 cookie 名字与所属域，值不出门。
 *
 * 为什么要它：同步失败的话术已经改准，但"线路是镜像域、通行令牌只在主域"这类情形，
 * 单看一句提示仍分不出是没登录还是没带上令牌。名字与域摆在一起就能分。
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
    __JAVDB_PROFILE_DIAG__?: () => Promise<ProfileDiagResult>;
  }
}

/** 挂到 window 上供控制台调用（幂等：重复调用不覆盖成多个包装）。 */
export function installProfileDiagConsoleEntry(host: Window = window): void {
  if (host.__JAVDB_PROFILE_DIAG__) return;
  host.__JAVDB_PROFILE_DIAG__ = () => runProfileDiag();
}

/** 导出给测试用；控制台入口不暴露它。 */
export const __testing = { runProfileDiag, describeReading, SESSION_NAMES };
