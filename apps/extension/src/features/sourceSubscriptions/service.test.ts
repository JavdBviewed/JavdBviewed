import { describe, expect, it } from 'vitest';
import { createSourceSubscriptionService } from './service';
import { changeSubscription } from './state';
import { createSiteRegistry, javbusAdapter } from '../siteSupport';
import type { SourceDiscoveredWork, SourceSubscription } from '../../shared/protocols/sourceSubscription';
import { siteMovieKey } from '../../shared/protocols/siteMovie';
const ref = { siteId: 'javbus', kind: 'actor', externalId: 'a' } as const;
const registry = createSiteRegistry([{ adapter: javbusAdapter, origins: ['https://javbus.test'] }]);
const input = { ref, name: 'Synthetic actor', url: 'https://javbus.test/star/a', enabled: true, removed: false, expectedRevision: 0 };
const movie = { ref: { siteId: 'javbus', kind: 'movie', externalId: 'ABC-123' }, sourceUrl: 'https://javbus.test/ABC-123', localeHint: 'und', fields: { title: { value: 'Synthetic', coverage: 'partial' } } } as const;
function setup(readPage: (url: string) => Promise<unknown>) {
  let sub: SourceSubscription | undefined = changeSubscription(undefined, input, 1);
  const works = new Map<string, SourceDiscoveredWork>(); let run = 0;
  const service = createSourceSubscriptionService({
    read: async () => structuredClone(sub),
    update: async (_ref, mutate) => { sub = mutate(sub); return structuredClone(sub); },
    commitPage: async (_ref, movies, mutate) => {
      const result = mutate(sub!, movies.map(m => works.get(siteMovieKey(m.ref))));
      sub = result.subscription; result.works.forEach(w => works.set(w.key, w)); return structuredClone(sub);
    },
    waitBeforePage: async () => {}, readPage, registry, now: () => 10, runId: () => `run-${++run}`,
  });
  return { service, works, getSub: () => sub! };
}
describe('source subscription scan orchestration', () => {
  it('commits each page and resumes after failure without resetting read/hidden', async () => {
    let fail = true;
    const { service, works, getSub } = setup(async url => {
      if (url.endsWith('/2') && fail) throw new Error('page unavailable');
      return { url, ref, movies: [movie], ...(url.endsWith('/2') ? {} : { nextUrl: `${input.url}/2` }) };
    });
    await expect(service.scan(ref, 1, false)).rejects.toThrow();
    expect(getSub().scan).toMatchObject({ pages: 1, nextUrl: `${input.url}/2`, status: 'partial' });
    const saved = works.get(siteMovieKey(movie.ref))!; saved.isRead = true; saved.isHidden = true;
    fail = false; await service.scan(ref, 1, false);
    expect(getSub().scan).toMatchObject({ pages: 2, status: 'complete' });
    expect(works.get(saved.key)).toMatchObject({ isRead: true, isHidden: true, discoveredAt: saved.discoveredAt });
  });
  it('fences a late page after stop and permits explicit resume', async () => {
    let release!: (value: unknown) => void;
    const { service, works, getSub } = setup(() => new Promise(resolve => { release = resolve; }));
    const running = service.scan(ref, 1, false);
    await new Promise(resolve => setTimeout(resolve, 0));
    await service.stop(ref, 1);
    release({ url: input.url, ref, movies: [movie] });
    await expect(running).rejects.toThrow();
    expect(works.size).toBe(0); expect(getSub().revision).toBe(2);
    expect(getSub().scan?.nextUrl).toBe(input.url);
  });
  it('rejects concurrent checks and caps an invocation at ten pages with a checkpoint', async () => {
    let started!: () => void; const ready = new Promise<void>(r => { started = r; });
    let unblock!: () => void; const blocked = new Promise<void>(r => { unblock = r; });
    const { service, getSub } = setup(async url => {
      started(); await blocked;
      const number = Number(url.split('/').at(-1));
      return { url, ref, movies: [movie], nextUrl: `${input.url}/${Number.isNaN(number) ? 2 : number + 1}` };
    });
    const first = service.scan(ref, 1, false); await ready;
    await expect(service.scan(ref, 1, true)).rejects.toThrow('正在检查');
    unblock(); const result = await first;
    expect(result.notice).toContain('继续'); expect(getSub().scan?.pages).toBe(10);
  });
  it('supports one-page automatic work and checks cancellation again inside commit', async () => {
    const progress: number[] = [];
    const x = setup(async url => ({ url, ref, movies: [movie], nextUrl: input.url + '/2' }));
    await x.service.scan(ref, 1, false, { maxPages: 1, onProgress: async sub => { progress.push(sub.scan!.pages); } });
    expect(progress).toEqual([1]);expect(x.getSub().scan?.pages).toBe(1);
    let allowed = true;
    const y = setup(async url => { allowed = false;return { url, ref, movies: [movie] }; });
    await expect(y.service.scan(ref, 1, false, { canContinue: () => allowed })).rejects.toThrow();
    expect(y.works.size).toBe(0);expect(y.getSub().scan?.pages).toBe(0);
  });
  it('does not commit unrecognized or redirected pages', async () => {
    const { service, works, getSub } = setup(async () => ({ url: 'https://other.test/star/a', ref, movies: [movie] }));
    await expect(service.scan(ref, 1, false)).rejects.toThrow();
    expect(works.size).toBe(0); expect(getSub().scan?.pages).toBe(0);
  });
});
