/**
 * @file magnetSearchManager.sources.test.ts
 * @description 磁力管理器新来源接入测试（默认值合并、来源构建、请求与解析）
 * @module features/magnets
 */
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MagnetSearchManager } from './magnetSearchManager';
import { defaultHttpClient } from '../../../platform/network/httpClient';

const HASH = 'a'.repeat(40);

const U9A9_HTML = `<html><body><table class="torrent-list"><tbody>
<tr class="default"><td>1</td><td><a href="/t/1" title="SSIS-001 1080p 中字">SSIS-001</a></td>
<td><a href="magnet:?xt=urn:btih:${HASH}">Magnet</a></td><td>2.5 GB</td><td>2026-12-21 12:00:00</td></tr>
</tbody></table></body></html>`;

const SOKITTY_HTML = `<html><body><div class="panel search-panel">
<h3 class="panel-title"><a class="list-title" href="/bt/${HASH}">SSIS-001 720p</a></h3>
<div class="panel-footer"><span class="info-item">1.0 GB</span><span class="info-item">1 ファイル</span><span class="info-item">2026-12-20</span></div>
</div></body></html>`;

const BTSEARCH_JSON = JSON.stringify({
  data: [{ hash: HASH, name: 'SSIS-001 1080p', size: 1024 ** 3, created_at: '2026-12-20T10:00:00Z' }],
});

function sourceKeys(manager: MagnetSearchManager): string[] {
  return (manager as unknown as { buildExternalSearchSources(videoId: string): Array<{ key: string }> })
    .buildExternalSearchSources('SSIS-001')
    .map(source => source.key);
}

describe('MagnetSearchManager new magnet sources', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('merges defaults so missing legacy keys keep u9a9/sokitty on and btsearch off', () => {
    const manager = new MagnetSearchManager({
      sources: { sukebei: true, btdig: true, btsow: true, torrentz2: false, javbus: false, custom: [] },
    });
    const keys = sourceKeys(manager);
    expect(keys).toContain('u9a9');
    expect(keys).toContain('sokitty');
    expect(keys).not.toContain('btsearch');
  });

  it('updateConfig preserves existing sources and respects explicit toggles', () => {
    const manager = new MagnetSearchManager();
    manager.updateConfig({ sources: { u9a9: false, sokitty: false, btsearch: true } });
    let keys = sourceKeys(manager);
    expect(keys).not.toContain('u9a9');
    expect(keys).not.toContain('sokitty');
    expect(keys).toContain('btsearch');
    expect(keys).toContain('sukebei');

    manager.updateConfig({ sources: { u9a9: true } });
    keys = sourceKeys(manager);
    expect(keys).toContain('u9a9');
    expect(keys).toContain('btsearch');
  });

  it('requests U9A9 with Referer and maps results', async () => {
    const getSpy = vi.spyOn(defaultHttpClient, 'get').mockResolvedValue(U9A9_HTML);
    const manager = new MagnetSearchManager();
    const results = await (manager as unknown as { searchU9a9(videoId: string): Promise<any[]> }).searchU9a9('SSIS-001');

    expect(getSpy).toHaveBeenCalledWith(
      'https://u9a9.com/?type=2&search=SSIS-001',
      expect.objectContaining({
        responseType: 'text',
        headers: expect.objectContaining({ Referer: 'https://u9a9.com/' }),
        referrer: 'https://u9a9.com/',
      }),
    );
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ source: 'U9A9', name: 'SSIS-001 1080p 中字' });
  });

  it('requests SoKitty with Referer and maps results', async () => {
    const getSpy = vi.spyOn(defaultHttpClient, 'get').mockResolvedValue(SOKITTY_HTML);
    const manager = new MagnetSearchManager();
    const results = await (manager as unknown as { searchSokitty(videoId: string): Promise<any[]> }).searchSokitty('SSIS-001');

    expect(getSpy).toHaveBeenCalledWith(
      'https://w1.sokitty.me/search?key=SSIS-001',
      expect.objectContaining({
        responseType: 'text',
        headers: expect.objectContaining({ Referer: 'https://w1.sokitty.me/' }),
        referrer: 'https://w1.sokitty.me/',
      }),
    );
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ source: 'SoKitty', magnet: `magnet:?xt=urn:btih:${HASH}` });
  });

  it('requests BTSearch signed API as text and parses JSON', async () => {
    const getSpy = vi.spyOn(defaultHttpClient, 'get').mockResolvedValue(BTSEARCH_JSON);
    const manager = new MagnetSearchManager();
    const results = await (manager as unknown as { searchBtsearch(videoId: string): Promise<any[]> }).searchBtsearch('SSIS-001');

    const [url, options] = getSpy.mock.calls[0];
    expect(url).toContain('https://btsearch.love/api/search?keyword=SSIS-001');
    expect(options).toMatchObject({
      responseType: 'text',
      headers: expect.objectContaining({
        Referer: 'https://btsearch.love/search?keyword=SSIS-001',
      }),
    });
    expect(options?.headers?.['x-timestamp']).toMatch(/^\d+$/);
    expect(options?.headers?.['x-nonce']).toMatch(/^[A-Za-z0-9]{8}$/);
    expect(options?.headers?.['x-sign']).toMatch(/^[A-F0-9]{32}$/);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ source: 'BTSearch', name: 'SSIS-001 1080p' });
  });

  it('throws on challenge pages so the source enters backoff instead of succeeding with zero', async () => {
    vi.spyOn(defaultHttpClient, 'get').mockResolvedValue('<html><head><title>Just a moment...</title></head><body>Just a moment...</body></html>');
    const manager = new MagnetSearchManager();
    await expect(
      (manager as unknown as { searchU9a9(videoId: string): Promise<any[]> }).searchU9a9('SSIS-001'),
    ).rejects.toThrow('U9A9 返回异常页');
    await expect(
      (manager as unknown as { searchSokitty(videoId: string): Promise<any[]> }).searchSokitty('SSIS-001'),
    ).rejects.toThrow('SoKitty 返回异常页');
  });
});
