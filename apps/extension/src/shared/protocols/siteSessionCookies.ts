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
  /**
   * 这一站的登录态**要不要**传云端：这一条由登记写死，不从"清单核实了没有"倒推。
   *
   * 为什么要单独立一条：12-03 实测到界面把两件事说成一件——StripChat 的清单是待核实空集，
   * `resolveSiteSessionSpec` 因此返回 undefined，卡片上的胶囊就跟着说"登录态不上传"，
   * 而同一张卡上的按钮却说"先补齐登记"。两句互相打脸，且都没说准：
   * 这一站本来就不需要上云凭据（关注列表从已打开页面读，见
   * `.trellis/tasks/12-01-live-site-streamer-follow/research/2026-12-01-stripchat-page-structure-probe.md:30`），
   * 而不是"想传但没核实"。
   */
  uploadNeeded: boolean;
}

/**
 * 按站点登记的取用清单。
 *
 * JavDB 三项是仓里既有实现的现值，逐字不动：
 * - `_jdb_session` 会话令牌本体、`over18` 年龄门、`cf_clearance` Cloudflare 通行令牌（只存不注入）
 *
 * StripChat 先登记成"待核实"：仓库里没有任何该站点的真实登录态证据（全仓检索 stripchat
 * 只命中本任务线的计划文档），所以不猜cookie名。核实要回答的问题列在 reconQuestions 里。
 * 核实之前 `collect` 返回空集，也就是这个站点不会有任何东西上传。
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
    uploadNeeded: true,
  },
  stripchat: {
    siteId: 'stripchat',
    sessionCookieNames: [],
    sessionCookieSuffixes: [],
    storeOnlyNames: [],
    // 域名家族按站点主域后缀匹配（zh./de. 等语言子域自然覆盖）
    builtinHosts: ['stripchat.com'],
    // 不写域族形状规则：这一族只定过 stripchat.com 一个可注册域，语言子域靠后缀匹配就够；
    // 是否还有别的官方域列在 reconQuestions 里等实勘，不先编形状。
    pendingRecon: true,
    reconQuestions: [
      '登录态由哪个cookie名维持（会话令牌名，以及是否有 CSRF 双提项）',
      '是否在 Cloudflare 后面、是否需要 cf_clearance 这类绑定浏览器的通行令牌',
      '是否有年龄门/同意态之类会挡住会话的前置项',
      '域名家族除主域与语言子域外，是否还有其它官方域',
    ],
    // 这一站的关注列表由扩展在已登录页面本地采集，云端不扫它，所以登录态不需要上云。
    // 清单仍留待核实：将来若要做云端扫描，先按实勘把名字补进 sessionCookieNames 再改这一条。
    uploadNeeded: false,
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
 * 这一站的登录态要不要传云端。
 * 清单里没登记的站点按"要"处理——那种情况确实缺的是登记，不是设计取舍。
 */
export function siteSessionUploadNeeded(siteId: unknown): boolean {
  const policy = siteSessionCookiePolicy(siteId);
  return policy ? policy.uploadNeeded : true;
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
