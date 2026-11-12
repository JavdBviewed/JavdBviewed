/**
 * @file contentBootstrapRouting.test.ts
 * @description 主内容入口按精确站点和内容能力分发
 * @module tests/dom
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { selectContentRuntime } from '../../apps/extension/src/apps/content/contentSiteRouting';

const cards = '<div id="waterfall"><div class="item"><a class="movie-box" href="/ABC-001"><div class="photo-info"><date>ABC-001</date></div><div class="photo-frame"><img title="Example" src="/cover.jpg"></div></a></div></div>';
const settings = {
  routes: {
    javdb: { primary: 'https://db.example', alternatives: [{ url: 'https://db2.example', enabled: true }, { url: 'https://off.example', enabled: false }] },
    javbus: { primary: 'https://bus.example', alternatives: [] },
  },
  emby: { recognitionEnabled: true, mediaServers: [{ url: 'https://media.example/emby', enabled: true }] },
};
function select(url: string, config = settings) {
  return selectContentRuntime(config, { url, document, pageInstanceId: 'one' });
}

describe('content runtime selection', () => {
  beforeEach(() => { document.body.innerHTML = cards; });

  it.each(['https://javdb.com/', 'http://www.javdb.com/users/sign_in', 'https://javdb575.com/v/opaque', 'https://db.example/', 'https://db2.example/'])('keeps JavDB entry, including login pages, at %s', url => {
    expect(select(url).kind).toBe('javdb');
  });

  it.each(['https://off.example/', 'https://javdb.com.evil.test/', 'https://not-registered.javdb.com/', 'https://www.javbus.com.evil.test/', 'https://user:secret@javdb.com/', 'file:///tmp/a'])('does not enable business on %s', url => {
    expect(select(url).kind).toBe('unsupported');
  });

  it('parses a normal JavBus page through the registered adapter without legacy state hints', () => {
    const result = select('https://bus.example/');
    expect(result.kind).toBe('site');
    if (result.kind !== 'site') throw new Error('expected parsed site');
    expect(result.page.snapshot.kind).toBe('list');
    expect(result.page.bindings.movies).toHaveLength(1);
    expect(result.page.bindings.movies[0].ref).toEqual({ siteId: 'javbus', kind: 'movie', externalId: 'ABC-001' });
    expect(result.page.bindings.movies[0].legacyRecordId).toBeUndefined();
  });

  it('does not run JavDB tasks on JavBus noncontent or empty documents', () => {
    expect(select('https://www.javbus.com/forum/').kind).toBe('unsupported');
    document.body.innerHTML = '<form>Continue</form>';
    expect(select('https://www.javbus.com/').kind).toBe('unsupported');
  });

  it('rejects cross-site origin collisions instead of choosing the first registration', () => {
    const collision = { ...settings, routes: { ...settings.routes, javdb: { primary: 'https://bus.example', alternatives: [] } } };
    expect(select('https://bus.example/', collision)).toMatchObject({ kind: 'unsupported', reason: 'ambiguous-origin' });
  });

  it('preserves configured Emby matching independently of page markup', () => {
    document.body.innerHTML = '<div>ABC-001</div>';
    expect(select('https://media.example/emby/web/index.html').kind).toBe('emby');
    expect(select('https://media.example/other/').kind).toBe('unsupported');
    expect(select('https://media.example/emby/', { ...settings, emby: { ...settings.emby, recognitionEnabled: false } }).kind).toBe('unsupported');
  });

  it('does not start two business runtimes when Emby and a site share a configured origin', () => {
    const collision = { ...settings, emby: { ...settings.emby, mediaServers: [{ url: 'https://bus.example', enabled: true }] } };
    expect(select('https://bus.example/', collision)).toMatchObject({ kind: 'unsupported', reason: 'ambiguous-origin' });
  });
});
it('routes actual MissAV cards through the shared runtime but rejects unrelated hosts and empty saved pages', () => {
 document.body.innerHTML = '<main><div class="grid"><div class="thumbnail"><a class="text-secondary" href="https://missav.ws/dm75/cn/abc-001">Synthetic</a></div></div></main>';
 const result = select('https://missav.ws/dm247/cn'); expect(result.kind).toBe('site');
 if (result.kind === 'site') expect(result.page.bindings.movies[0].ref).toEqual({ siteId: 'missav', kind: 'movie', externalId: 'abc-001' });
 expect(select('https://missav.ws.evil.test/cn').kind).toBe('unsupported');
 expect(select('https://not-registered.missav.ws/cn').kind).toBe('unsupported');
 // /cn/saved 现为收藏路由：有卡片时是合法 collection（site）；空收藏页仍被拒（missing-content）。
 expect(select('https://missav.ws/cn/saved').kind).toBe('site');
 document.body.innerHTML = '<main><div class="grid grid-cols-2"></div></main>';
 expect(select('https://missav.ws/cn/saved').kind).toBe('unsupported');
 const collision = { ...settings, routes: { ...settings.routes, javdb: { primary: 'https://missav.ws', alternatives: [] } } };
 expect(select('https://missav.ws/cn', collision)).toMatchObject({ kind: 'unsupported', reason: 'ambiguous-origin' });
});
