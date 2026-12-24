/**
 * @file nativeWriteHandler.ts
 * @description 原站写消息的后台处理：只落日志，不代发请求
 *   - WRITE：请求由content按用户显式点击发出；后台只校验消息与sender后把结果写入独立日志
 *   - READ：按目标读取日志，供UI显示「结果未确认/已确认」与守卫重复写
 *   - unknown结果不允许自动重发；重发前必须先对账（UI与守卫双重约束）
 * @module apps/background
 */
import { appendNativeWriteJournal, readNativeWriteJournal, readNativeWriteJournalFor } from '../../platform/storage/nativeWriteJournalStore';
import type { SiteMovieRequest, SiteMovieResponse } from '../../shared/protocols/siteMovie';
import { isSiteMovieSenderAllowed } from './siteMovieMessageRouter';
import { getSettings } from '../../utils/storage';
import { recordLogCenter } from '../../platform/logging/logCenter';

/** 原站写消息固定说明；不携带响应体、令牌或账号信息。 */
export const NATIVE_WRITE_PUBLIC_ERRORS = [
  '原站写前置无效',
  '原站写目标无效',
  '原站写记录无效',
  '当前页面与影片不匹配，请刷新后重试',
  '上一次原站写结果未确认，请先核对原站再操作',
  '本片已有确认的原站收藏写入，如需取消请在原站操作',
  '原站写日志保存失败，请重试',
] as const;

export async function handleNativeWriteRequest(request: Extract<SiteMovieRequest, { type: 'SITE_MOVIE:WRITE_NATIVE_FAVORITE' | 'SITE_MOVIE:READ_NATIVE_JOURNAL' }>, sender: chrome.runtime.MessageSender, currentTabUrl?: string): Promise<SiteMovieResponse> {
  const fail = (error: string): SiteMovieResponse => {
    recordLogCenter('WARN', '[BG] 原站收藏写入未执行', { error });
    return { success: false, error };
  };
  try {
    const settings = await getSettings();
    if (!isSiteMovieSenderAllowed(sender, request.ref, settings, currentTabUrl)) return fail('当前页面与影片不匹配，请刷新后重试');
    const journal = await readNativeWriteJournalFor(request.ref);
    const last = journal[journal.length - 1];
    if (request.type === 'SITE_MOVIE:READ_NATIVE_JOURNAL') {
      return { success: true, nativeJournal: journal };
    }
    if (last && last.result === 'unknown') return fail('上一次原站写结果未确认，请先核对原站再操作');
    if (last && last.result === 'known-success') return fail('本片已有确认的原站收藏写入，如需取消请在原站操作');
    await appendNativeWriteJournal(request.journal);
    return { success: true, nativeJournal: [request.journal] };
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    return fail((NATIVE_WRITE_PUBLIC_ERRORS as readonly string[]).includes(message) ? message : '原站写日志保存失败，请重试');
  }
}
/** 供Dashboard侧审计的只读日志；不开放写入。 */
export { readNativeWriteJournal };
