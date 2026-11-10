/** @file sourceMovieMessageRouter.ts @description 从实际注册内容页接收来源资料 @module apps/background */
import { handleSourceBackup } from './sourceBackupHandler';
import { handleSourceMovieRead } from './sourceMovieReadHandler';
import { parseSourceMovieCapture, SOURCE_ENTITY_FIELDS, type SourceMovieInput, type SourceMovieResponse } from '../../shared/protocols/sourceMovie';
import { advanceSourceMovie } from '../../features/workMetadata/sourceMovieModel';
import { captureSourceMovies } from '../../platform/storage/sourceMovieStore';
import { getSettings } from '../../utils/storage';
import { isSiteMovieSenderAllowed, notifyOtherMovieTabs } from './siteMovieMessageRouter';
import { createContentSiteRegistry, type ContentRuntimeSettings } from '../shared/siteRegistry';
export function isSourceMovieSenderAllowed(sender: chrome.runtime.MessageSender, inputs: SourceMovieInput[], settings: ContentRuntimeSettings, currentUrl?: string): boolean {
  if (sender.frameId !== 0 || typeof sender.tab?.id !== 'number' || !sender.url) return false;
  const registry = createContentSiteRegistry(settings);
  try {
    const senderUrl = new URL(sender.url);
    const origin = senderUrl.origin;
    const current = registry.resolve(sender.url);
    if ('snapshot' in current) return false;
    const pageKind = current.adapter.classifyRoute(senderUrl)?.kind;
    return inputs.every(input => {
      if (pageKind !== 'detail' && input.identity !== undefined) return false;
      if (pageKind !== 'detail' && Object.values(input.fields).some(field => field.coverage === 'complete')) return false;
      if (!isSiteMovieSenderAllowed(sender, input.ref, settings, currentUrl)) return false;
      const url = new URL(input.sourceUrl); const target = registry.resolve(url.href);
      if (url.origin !== origin || 'snapshot' in target || target.adapter.siteId !== input.ref.siteId) return false;
      for (const field of Object.keys(SOURCE_ENTITY_FIELDS) as (keyof typeof SOURCE_ENTITY_FIELDS)[]) {
        const values = input.fields[field]?.value;
        if (Array.isArray(values) && values.some(entity => {
          const actual = target.adapter.resolveEntityRef?.(new URL(entity.url));
          return !actual || actual.siteId !== entity.ref.siteId || actual.kind !== entity.ref.kind || actual.externalId !== entity.ref.externalId;
        })) return false;
      }
      const route = target.adapter.classifyRoute(url);
      return route?.kind === 'detail' && route.mainId === input.ref.externalId;
    });
  } catch { return false; }
}
async function handle(message: unknown, sender: chrome.runtime.MessageSender): Promise<SourceMovieResponse> {
  try {
    const request = parseSourceMovieCapture(message); const settings = await getSettings();
    const tab = typeof sender.tab?.id === 'number' ? await chrome.tabs.get(sender.tab.id) : undefined;
    if (!isSourceMovieSenderAllowed(sender, request.movies, settings, tab?.url)) return { success: false, error: '来源页面已变化，请刷新后重试' };
    let changed = false;
    const heads = await captureSourceMovies(request.movies, (previous, input) => {
      const next = advanceSourceMovie(previous, input, Date.now());
      if (next && next !== previous) changed = true;
      return next;
    });
    // 只有提交后的实际变化才失效通知；含采集页，避免先读状态后采集形成旧组。
    if (changed) notifyOtherMovieTabs({});
    return { success: true, heads };
  } catch { return { success: false, error: '来源资料保存失败，请重试' }; }
}
export function registerSourceMovieMessageRouter(): void {
  chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    if (!message || typeof message !== 'object' || !('type' in message)) return false;
    if (message.type === 'SOURCE_BACKUP:EXPORT' || message.type === 'SOURCE_BACKUP:IMPORT') {
      void handleSourceBackup(message, sender).then(sendResponse); return true;
    }
    if (message.type === 'SOURCE_MOVIE:PROJECT' || message.type === 'SOURCE_MOVIE:QUERY' || message.type === 'SOURCE_MOVIE:GET') {
      void handleSourceMovieRead(message, sender).then(sendResponse); return true;
    }
    if (message.type !== 'SOURCE_MOVIE:CAPTURE') return false;
    void handle(message, sender).then(sendResponse); return true;
  });
}
