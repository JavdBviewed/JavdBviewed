/** 同源只读HTML请求；不跟随跳转、执行页面脚本或保存会话内容。 */
export function waitForCollectionPage(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new Error('已停止读取')); return; }
    const abort = () => { clearTimeout(timer); signal.removeEventListener('abort', abort); reject(new Error('已停止读取')); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, 2000);
    signal.addEventListener('abort', abort, { once: true });
  });
}
export async function fetchCollectionDocument(url: string, origin: string, signal: AbortSignal): Promise<Document> {
  const parsed = new URL(url);
  if (parsed.origin !== origin || !['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.hash) throw Error('分页地址无效');
  if (signal.aborted) throw Error('已停止读取');
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(abort, 30000);
  try {
    const response = await fetch(url, { method: 'GET', credentials: 'same-origin', redirect: 'error', cache: 'no-store', signal: controller.signal });
    if (!response.ok || response.url !== url || !/^text\/html(?:;|$)/i.test(response.headers.get('content-type') || '') || !response.body) {
      await response.body?.cancel().catch(() => {});
      throw Error('分页读取失败');
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let size = 0; let html = '';
    try {
      while (true) {
        const chunk = await reader.read();
        if (controller.signal.aborted) throw Error('已停止读取');
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > 3 * 1024 * 1024) throw Error('页面过大');
        html += decoder.decode(chunk.value, { stream: true });
      }
      html += decoder.decode();
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
    if (controller.signal.aborted) throw Error('已停止读取');
    // 模板内容只用于选择器解析，始终留在无浏览上下文的独立文档中。
    const inert = document.implementation.createHTMLDocument('');
    const template = inert.createElement('template'); template.innerHTML = html;
    template.content.querySelectorAll('script,iframe,object,embed,link,base,meta[http-equiv]').forEach(node => node.remove());
    inert.body.append(template.content);
    return inert;
  } catch {
    // 网络/解码异常可能携带地址或响应；向UI只给固定说明。
    throw Error(controller.signal.aborted ? '已停止读取' : '分页读取失败');
  } finally { clearTimeout(timeout); signal.removeEventListener('abort', abort); }
}
