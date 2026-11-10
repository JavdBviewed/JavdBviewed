/** 分页读取只走同源GET，限制正文并在用户停止/超时后释放网络资源。 */
import { afterEach, expect, it, vi } from 'vitest';
import { fetchCollectionDocument, waitForCollectionPage } from '../../apps/extension/src/platform/browser/collectionPageFetch';
const url = 'https://www.javbus.com/member/&mdl=favor&mod=ce&sort=0&page=2';
const origin = new URL(url).origin;
const encoder = new TextEncoder();
function response(body: string | Uint8Array | ReadableStream<Uint8Array>, init: ResponseInit = {}, target = url) {
  const res = new Response(body as BodyInit, { headers: { 'content-type': 'text/html; charset=utf-8' }, ...init });
  Object.defineProperty(res, 'url', { value: target });
  return res;
}
function read() { return fetchCollectionDocument(url, origin, new AbortController().signal); }
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
it('uses credentialed same-origin GET without following redirects, parses inert content and removes active nodes', async () => {
  const fetcher = vi.fn().mockResolvedValue(response('<html><body><div id="waterfall">中文</div><script>throw Error("secret")</script><iframe src="/private"></iframe><base href="https://evil.example/"><img src="/cover.jpg" onerror="window.bad=true"></body></html>'));
  vi.stubGlobal('fetch', fetcher);
  const doc = await read(); expect(doc.querySelector('#waterfall')?.textContent).toBe('中文');
  expect(doc.defaultView).toBeNull(); expect(doc.querySelector('script,iframe,base')).toBeNull();
  expect(doc.querySelector('img')?.getAttribute('src')).toBe('/cover.jpg');
  expect(fetcher).toHaveBeenCalledWith(url, expect.objectContaining({ method: 'GET', credentials: 'same-origin', redirect: 'error', cache: 'no-store' }));
});
it.each([
  { status: 403 },
  { headers: { 'content-type': 'application/json' } },
  { headers: { 'content-type': 'text/html-private' } },
])('rejects invalid response metadata and cancels its body: %j', async init => {
  const res = response('private', init); const cancel = vi.spyOn(res.body!, 'cancel');
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(res));
  await expect(read()).rejects.toThrow('分页读取失败'); expect(cancel).toHaveBeenCalled();
});
it('rejects a changed response URL and never exposes the network error', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(response('private', {}, `${url}&private=secret`)).mockRejectedValueOnce(Error('cookie=private'));
  vi.stubGlobal('fetch', fetcher);
  await expect(read()).rejects.toThrow(/^分页读取失败$/); await expect(read()).rejects.toThrow(/^分页读取失败$/);
});
it('accepts UTF-8 across chunks and rejects invalid or incomplete bytes', async () => {
  const bytes = encoder.encode('<p>收藏</p>');
  const split = new ReadableStream<Uint8Array>({ start(c) { for (const byte of bytes) c.enqueue(Uint8Array.of(byte)); c.close(); } });
  const fetcher = vi.fn().mockResolvedValueOnce(response(split)).mockResolvedValueOnce(response(Uint8Array.of(0xc0, 0xaf))).mockResolvedValueOnce(response(Uint8Array.of(0xe4)));
  vi.stubGlobal('fetch', fetcher);
  expect((await read()).querySelector('p')?.textContent).toBe('收藏');
  await expect(read()).rejects.toThrow(/^分页读取失败$/); await expect(read()).rejects.toThrow(/^分页读取失败$/);
});
it('rejects oversized streams and releases the reader', async () => {
  const cancel = vi.fn();
  const stream = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array(3 * 1024 * 1024 + 1)); }, cancel });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(stream)));
  await expect(read()).rejects.toThrow(/^分页读取失败$/); expect(cancel).toHaveBeenCalled(); expect(stream.locked).toBe(false);
});
it('does not start a request for invalid origins, action fragments or already aborted signals', async () => {
  const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
  for (const invalid of ['https://evil.example/', `${url}#private`, 'https://name:private@www.javbus.com/']) {
    await expect(fetchCollectionDocument(invalid, origin, new AbortController().signal)).rejects.toThrow('分页地址无效');
  }
  const controller = new AbortController(); controller.abort();
  await expect(fetchCollectionDocument(url, origin, controller.signal)).rejects.toThrow('已停止读取'); expect(fetcher).not.toHaveBeenCalled();
});
it.each(['cancel', 'timeout'])('aborts the actual fetch on %s and clears its timer', async reason => {
  vi.useFakeTimers(); let actualSignal: AbortSignal | undefined;
  vi.stubGlobal('fetch', vi.fn((_, options) => new Promise((_, reject) => {
    actualSignal = options.signal; options.signal.addEventListener('abort', () => reject(Error('private')));
  })));
  const controller = new AbortController();
  const pending = expect(fetchCollectionDocument(url, origin, controller.signal)).rejects.toThrow('已停止读取');
  if (reason === 'cancel') controller.abort(); else await vi.advanceTimersByTimeAsync(30000);
  await pending; expect(actualSignal?.aborted).toBe(true); expect(vi.getTimerCount()).toBe(0);
});
it('paces page reads and cancels the interval immediately', async () => {
  vi.useFakeTimers(); const controller = new AbortController(); let finished = false;
  const first = waitForCollectionPage(controller.signal).then(() => { finished = true; });
  await vi.advanceTimersByTimeAsync(1999); expect(finished).toBe(false);
  await vi.advanceTimersByTimeAsync(1); await first; expect(finished).toBe(true);
  const second = expect(waitForCollectionPage(controller.signal)).rejects.toThrow('已停止读取'); controller.abort(); await second;
  expect(vi.getTimerCount()).toBe(0);
});
