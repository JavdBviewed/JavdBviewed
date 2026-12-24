/**
 * @file siteSessionCookies.ts
 * @description 站点会话 cookie 的取用清单：只取登录用得上的项，分析与实验类一律不取
 * @module shared/protocols
 *
 * 清单写成可读的名字而不是一个正则一把梭：读的人要能一眼看出"这个站点上传哪几项、为什么"。
 * 值本身永远不进日志、报错、测试输出与报告——这里只出现名字。
 */
import { SITE_LINE_TYPE_META, type SiteHostFamilyRule } from '../siteLines';

/** 与登录无关的cookie名（精确匹配）：统计、广告、引导与界面偏好类。 */
export const SESSION_IRRELEVANT_COOKIE_NAMES: readonly string[] = [
  // 统计与分析
  '_ga', '_ga_2', '_gid', '_gat', '_gali', 'g_state',
  // 广告与第三方统计
  'fr', 'fbp', 'usida', '_tt_enable_cookie', 'ttclid', 'yandexuid', 'yuidss', 'ym_login',
  // Cloudflare 里只做浏览器画像的项（会话通行令牌 cf_clearance 不在此列）
  '__cfuvid', 'cf_chl_2', 'cf_chl_rc_ni',
  // 界面偏好与引导状态：丢了只是回到默认视图，与登录无关
  'locale', 'language', 'theme', 'dark_mode', 'cookie_banner_shown', 'consent', 'gdpr',
];

/**
 * 与登录无关的cookie名前缀（实验与统计 SDK 的键名带随机后缀，按前缀挡）。
 * 其中 `ABTest_`、`AMP_`、`baseAmpl` 是用户点名的三类；其余是同类 SDK 的常见前缀。
 */
export const SESSION_IRRELEVANT_COOKIE_PREFIXES: readonly string[] = [
  'ABTest_',
  'AMP_',
  'baseAmpl',
  'amp_',
  '_abtest',
  'ga_',
  'gac_',
  '_gtm',
  'dt_',
  'mp_',
  'sb_',
  'hm_',
  '_pk_',
  'cf_chl-',
];

/** 名字是否属于"与登录无关"的那一堆：先查精确表，再查前缀表。 */
export function isSessionIrrelevantCookieName(name: unknown): boolean {
  if (typeof name !== 'string' || !name) return false;
  if (SESSION_IRRELEVANT_COOKIE_NAMES.includes(name)) return true;
  return SESSION_IRRELEVANT_COOKIE_PREFIXES.some(prefix => name.startsWith(prefix));
}

/** 一个站点的会话取用清单。 */
export interface SiteSessionCookiePolicy {
  /** 站点名 */
  siteId: string;
  /** 要上传的cookie名（登录必需项） */
  sessionCookieNames: readonly string[];
  /** 名字后缀模式：站点用随机前缀命名登录cookie时按后缀补取，与上面的清单并列可读 */
  sessionCookieSuffixes: readonly string[];
  /** 只存不注入的项（绑定当前浏览器/IP，换机器注入只会干扰站点重新出挑战） */
  storeOnlyNames: readonly string[];
  /**
   * 域名家族基线；用户配置的线路域名在读取时并入。
   * ⚠️ 这一列是**已知示例**，不是判定边界：镜像换号（`javdb568.com` 这一类）由下面的
   * `hostFamilyRules` 覆盖，用户自己加的线路域名也一并计入。判定实现见
   * `features/cloudSync/siteSessionVault.ts` 的 `hostMatchesSiteFamily`。
   */
  builtinHosts: readonly string[];
  /**
   * 这一族的域名形状规则（按可注册域整段比对，仿冒后缀进不来）。
   * 留空 = 这一站没有可信形状可写，只按域名清单 + 用户线路判定（宁缺勿编）。
   * 规则与逐站的取舍理由都在 `shared/siteLines.ts`：域名表和域族形状同一处登记，不另造一套。
   */
  hostFamilyRules?: readonly SiteHostFamilyRule[];
  /**
   * 清单待实勘核实：为真时采集直接返回空集（不上传、不猜名字）。
   * 依据只能是真实登录态下看到的cookie名；在拿到之前宁可什么都不传。
   */
  pendingRecon: boolean;
  /** 待核实要确认哪几件事（只写问题，不写值） */
  reconQuestions: readonly string[];
}

/**
 * MissAV 登录态实测键名（只记录名字，不记录任何值）。
 * `user_uuid` 属于匿名浏览器标识，`XSRF-TOKEN` 与 `cf_clearance` 分别是 CSRF/CF 辅助键，
 * 因此不进入核心会话键；Laravel 的 remember 键与主会话键都能恢复登录态，纳入核心集合。
 */
export const MISSAV_SESSION_COOKIE_NAMES: readonly string[] = [
  'missav_session',
  'laravel_session',
  'PHPSESSID',
  'remember_web_59ba36addc2b2f9401580f014c7f58ea4e30989d',
  'XSRF-TOKEN',
  'cf_clearance',
];

export const MISSAV_CORE_SESSION_COOKIE_NAMES: readonly string[] = [
  'missav_session',
  'laravel_session',
  'PHPSESSID',
  'remember_web_59ba36addc2b2f9401580f014c7f58ea4e30989d',
];

/**
 * 按站点登记的取用清单。
 *
 * JavDB 三项是仓里既有实现的现值，逐字不动：
 * - `_jdb_session` 会话令牌本体、`over18` 年龄门、`cf_clearance` Cloudflare 通行令牌（只存不注入）
 *
 * StripChat 的名字来自 12-01 的真实登录会话实勘（12 项里取会话相关的 4 项），不猜；
 * 上传与不传不是这里有开关的设计取舍——登记了名字就照名单取，云端是枢纽，多一项少一项都不影响它。
 */
export const SITE_SESSION_COOKIE_POLICIES: Readonly<Record<string, SiteSessionCookiePolicy>> = {
  javdb: {
    siteId: 'javdb',
    sessionCookieNames: ['_jdb_session', 'over18', 'cf_clearance'],
    sessionCookieSuffixes: [],
    storeOnlyNames: ['cf_clearance'],
    // 域名清单跟着站点注册表走，不在这里再抄一份字面量族（12-02 复核：这份写死的 4 域
    // 就是数据同步页假阴性的根因——JavDB 换号镜像 javdb568.com 一类不在其中）。
    // 判定边界 = 已知示例域 ∪ 用户线路域名 ∪ 下面的域族形状规则。
    builtinHosts: SITE_LINE_TYPE_META.javdb.builtinHosts,
    hostFamilyRules: SITE_LINE_TYPE_META.javdb.hostFamilyRules,
    pendingRecon: false,
    reconQuestions: [],
  },
  stripchat: {
    siteId: 'stripchat',
    // 12-01 从真实登录会话里取到的名字（12 项里的会话相关项；访客态、界面偏好与 _vid_t 那类不计）。
    // 名字来自实勘而不是推测；哪几项才真正承重，交给云端拿去试，不在本机做取舍。
    sessionCookieNames: [
      'stripchat_com_sessionId',
      'stripchat_com_sessionRemember',
      '__Secure-csrf_token',
      'isVisitorsAgreementAccepted',
    ],
    sessionCookieSuffixes: [],
    storeOnlyNames: [],
    // 域名家族按站点主域后缀匹配（zh./de. 等语言子域自然覆盖）
    builtinHosts: ['stripchat.com'],
    // 不写域族形状规则：这一族只定过 stripchat.com 一个可注册域，语言子域靠后缀匹配就够。
    pendingRecon: false,
    reconQuestions: [],
  },
  missav: {
    siteId: 'missav',
    sessionCookieNames: MISSAV_SESSION_COOKIE_NAMES,
    sessionCookieSuffixes: [],
    storeOnlyNames: ['cf_clearance'],
    builtinHosts: SITE_LINE_TYPE_META.missav.builtinHosts,
    hostFamilyRules: SITE_LINE_TYPE_META.missav.hostFamilyRules,
    pendingRecon: false,
    reconQuestions: [],
  },
};

/** 该站点的取用清单；没登记的站点返回 undefined（调用方按"不采"处理）。 */
export function siteSessionCookiePolicy(siteId: unknown): SiteSessionCookiePolicy | undefined {
  if (typeof siteId !== 'string') return undefined;
  return SITE_SESSION_COOKIE_POLICIES[siteId];
}

/** 已登记的站点名（供上层按站点遍历，不写死站点列表）。 */
export function listedSessionCookieSites(): string[] {
  return Object.keys(SITE_SESSION_COOKIE_POLICIES);
}

/**
 * 清单是否可以直接用：待核实的站点不算可用（宁可不传）。
 */
export function isSiteSessionPolicyUsable(policy: SiteSessionCookiePolicy | undefined): boolean {
  if (!policy) return false;
  if (policy.pendingRecon) return false;
  return policy.sessionCookieNames.length > 0 || policy.sessionCookieSuffixes.length > 0;
}

/**
 * cookie名是否属于该站点的会话必需项：先挡掉分析与实验类，再看站点清单与后缀模式。
 * 挡在前面的理由：以后清单写错也不至于把 AB/统计项传上去。
 */
export function isSiteSessionCookieName(name: unknown, policy: SiteSessionCookiePolicy | undefined): boolean {
  if (!policy || !isSiteSessionPolicyUsable(policy)) return false;
  if (typeof name !== 'string' || !name) return false;
  if (isSessionIrrelevantCookieName(name)) return false;
  const names: readonly string[] = policy.sessionCookieNames;
  const suffixes: readonly string[] = policy.sessionCookieSuffixes;
  if (names.includes(name)) return true;
  return suffixes.some(suffix => suffix.length > 0 && name.endsWith(suffix));
}
