/** 正常注册页等待延迟内容；不检测登录态或挑战页，不读取网络。 */
import { createContentSiteRegistry, selectContentRuntime, type ContentRuntimeSettings, type ContentRuntimeTarget } from './contentSiteRouting';
export async function waitForSiteContent(settings: ContentRuntimeSettings, input: {
  location: { href: string }; document: Document; pageInstanceId: string;
}, initial: ContentRuntimeTarget): Promise<ContentRuntimeTarget> {
  if (initial.kind !== 'unsupported' || initial.reason !== 'missing-content') return initial;
  const expectedUrl = input.location.href;
  const match = createContentSiteRegistry(settings).resolve(expectedUrl);
  if ('snapshot' in match || !match.adapter.classifyRoute(match.url)) return initial;
  return new Promise(resolve => {
    let done = false; let scheduled = false;
    const view = input.document.defaultView;
    function finish(result: ContentRuntimeTarget): void {
      if (done) return;
      done = true; observer.disconnect(); clearTimeout(timeout); clearInterval(navigation);
      view?.removeEventListener('pagehide', cancel); view?.removeEventListener('popstate', check);
      resolve(result);
    }
    function cancel() { finish({ kind: 'unsupported', reason: 'page-changed' }); }
    function check(): void {
      if (done) return;
      if (input.location.href !== expectedUrl) { cancel(); return; }
      try {
        const next = selectContentRuntime(settings, { url: expectedUrl, document: input.document, pageInstanceId: input.pageInstanceId });
        if (next.kind !== 'unsupported' || next.reason !== 'missing-content') finish(next);
      } catch { finish({ kind: 'unsupported', reason: 'missing-content' }); }
    }
    const observer = new MutationObserver(() => {
      if (scheduled || done) return;
      scheduled = true;
      queueMicrotask(() => { scheduled = false; check(); });
    });
    const timeout = setTimeout(() => finish(initial), 30000);
    const navigation = setInterval(() => { if (input.location.href !== expectedUrl) cancel(); }, 500);
    observer.observe(input.document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['href', 'rel', 'class', 'src', 'data-src', 'content', 'data-poster', 'lang', 'style', 'x-show'] });
    view?.addEventListener('pagehide', cancel, { once: true }); view?.addEventListener('popstate', check);
    check();
  });
}
