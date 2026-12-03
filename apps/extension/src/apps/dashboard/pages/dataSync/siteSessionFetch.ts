/**
 * @file siteSessionFetch.ts
 * @description 数据同步页「获取登录态」的按钮逻辑：点一次取一次，三种结果分开如实说
 * @module apps/dashboard/pages/dataSync
 *
 * 这里只做三件事，且全部由人点击发起——不排定时器、不开页即取、也不做"过期自动重新获取"：
 * 1. 走现成通道读本机浏览器里这一站的登录态并传云端（`fetchSiteSessionOnDemand` → `pushSiteSessionVault`）；
 * 2. 把结果翻成大白话：**取到了 / 浏览器里没有 / 这一站还没登记要取哪些** 三种各说各话；
 * 3. 发一次页内现成事件（12-01 接通的 `data-sync-completed` / `data-sync-error`），让这一页当场重看数字。
 *
 * 为什么界面上不断言"有效/失效"：传上去的登录态到底还能不能用，只有云端真去站点试一次才知道；
 * 这一页只报本机查得到的事实（有没有存着、什么时候过期、这次取到几项）。
 */
import {
  fetchSiteSessionOnDemand,
  type SiteSessionFetchResult,
} from '../../../../features/cloudSync/siteSessionVault';
import { siteSessionUploadNeeded } from '../../../../shared/protocols/siteSessionCookies';

/**
 * 一次获取要发的两种结果事件。
 * 名字就两个，都是这一页 12-01 已经接通的现成事件（见 dashboard/services/eventBus.ts）：
 * 成功走 completed、没取到走 error，界面那边只是重新取数重画，不新增事件名。
 */
export interface SiteSessionFetchEvents {
  /** 取到并传上云端了（界面据此当场重看数字） */
  emitFetched: (payload: { siteId?: string; siteIds?: string[]; cookieCount: number }) => void;
  /** 这次没取成（浏览器里没有 / 还没登记 / 云端没收），同样让界面重看一次 */
  emitNotFetched: (payload: { error: string }) => void;
}

/** 按钮跑一次要用的现成能力，全部注入进来，方便用例把"取数/上传/发事件"分别钉住。 */
export interface SiteSessionFetchDeps extends SiteSessionFetchEvents {
  /** 现成通道：读本机 → 传云端（默认 `fetchSiteSessionOnDemand`） */
  fetchSite?: (siteId: string) => Promise<SiteSessionFetchResult>;
  /** 站点给用户看的名字（JavDB / JavBus / …） */
  displayNameOf: (siteId: string) => string;
  /** 这一站的登录态要不要传云端（默认查登记表）。缺了这一条会退化成"要上云"的旧口径。 */
  uploadNeededOf?: (siteId: string) => boolean;
}

/** 云端没收下的几种情况，各自一句人话（只说用户能动手的部分，不写实现术语）。 */
function pushIssueText(reason: string): string {
  if (reason === 'no-credentials') return '还没登录 Jav 助手的云端账号';
  if (reason === 'session-locked') return '云端账号需要先验证一次，请在设置里确认后再点';
  if (reason === 'session-invalid') return '云端没认这次上传，请核对云账号密码后再点';
  if (reason === 'session-unavailable') return '云端暂时存不了，原来那份还在';
  if (reason === 'session-conflict') return '云端这一份刚被别处改过，本次没有覆盖';
  if (reason === 'identity-changed') return '云账号或连接已经换了，本次没有继续上传';
  return '和云端的连接没成功';
}

/**
 * 一次获取的结果 → 给用户看的那句话。
 *
 * 四种状态各一句，绝不合并：把"这一站还没登记要取哪些登录态"说成"没有登录态"，
 * 会让人白跑一趟站点；把"取到了但没传上云"说成"已获取"，会让人以为云端已经有了。
 *
 * `uploadNeeded` 决定"没登记"该怎么说：这一站本来就不需要上云凭据时，
 * 催用户"先补齐登记"是错的（12-03 实测：同一张卡片上胶囊写着"登录态不上传"，
 * 按钮却催登记，两句互相打脸）。
 */
export function describeSiteSessionFetch(
  result: SiteSessionFetchResult,
  name: string,
  uploadNeeded: boolean = true,
): string {
  if (result.outcome === 'fetched') {
    return `${name}：已获取 ${result.cookieCount} 项登录态，并传上云端`;
  }
  if (result.outcome === 'absent') {
    return `${name}：这台浏览器里没有该站的登录态，请在该站点登录后再获取`;
  }
  if (result.outcome === 'unlisted') {
    if (!uploadNeeded) {
      return `${name}：这一站的登录态不需要传云端，数据在你已打开的页面里读取`;
    }
    return `${name}：这一站还没登记要取哪些登录态，先补齐登记`;
  }
  return `${name}：本机有该站登录态，但这次没传上云端（${pushIssueText(result.reason)}）`;
}

/** 一站：取一次、报一句，并把"当场重看数字"的事件发出去。 */
export async function fetchOneSiteSession(siteId: string, deps: SiteSessionFetchDeps): Promise<string> {
  const result = await (deps.fetchSite ?? fetchSiteSessionOnDemand)(siteId);
  const uploadNeeded = (deps.uploadNeededOf ?? siteSessionUploadNeeded)(siteId);
  const text = describeSiteSessionFetch(result, deps.displayNameOf(siteId), uploadNeeded);
  if (result.outcome === 'fetched') {
    deps.emitFetched({ siteId, cookieCount: result.cookieCount });
  } else {
    deps.emitNotFetched({ error: `${siteId}-${result.outcome}` });
  }
  return text;
}

/**
 * 全部获取：把这一页列出的站点逐站取一次，最后发一条事件让界面重看一次。
 * 站点清单由调用方给（就是画出来的那些卡），这里不写死站点名。
 */
export async function fetchEverySiteSession(siteIds: readonly string[], deps: SiteSessionFetchDeps): Promise<string> {
  const fetchSite = deps.fetchSite ?? fetchSiteSessionOnDemand;
  const uploadNeededOf = deps.uploadNeededOf ?? siteSessionUploadNeeded;
  const results: SiteSessionFetchResult[] = [];
  for (const siteId of siteIds) {
    results.push(await fetchSite(siteId));
  }
  const picked = (items: SiteSessionFetchResult[], outcome: SiteSessionFetchResult['outcome']): SiteSessionFetchResult[] =>
    items.filter(item => item.outcome === outcome);
  const uploaded = picked(results, 'fetched');
  const absent = picked(results, 'absent');
  const notNeeded = results.filter(item => item.outcome === 'unlisted' && !uploadNeededOf(item.siteId));
  const unlisted = results.filter(item => item.outcome === 'unlisted' && uploadNeededOf(item.siteId));
  const failed = picked(results, 'failed');
  const items = uploaded.reduce((sum, item) => sum + (item.outcome === 'fetched' ? item.cookieCount : 0), 0);
  if (uploaded.length > 0) {
    deps.emitFetched({ siteIds: uploaded.map(item => item.siteId), cookieCount: items });
  } else {
    deps.emitNotFetched({ error: 'all-sessions-not-fetched' });
  }
  return [
    `${uploaded.length} 站已获取并传上云端（共 ${items} 项）`,
    `${absent.length} 站浏览器里没有该站登录态`,
    `${unlisted.length} 站还没登记要取哪些登录态`,
    notNeeded.length > 0 ? `${notNeeded.length} 站本来就不需要上传登录态（数据在本机页面里读）` : '',
    failed.length > 0 ? `${failed.length} 站没传上云端` : '',
  ].filter(Boolean).join('；');
}
