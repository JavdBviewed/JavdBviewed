import { SourceSubscriptionError } from '../../shared/protocols/sourceSubscription';
/** 订阅检查的本地编排；每页进度与发现记录在同一事务内提交。 */
import type { ActorRef, SourceSubscription, SourceDiscoveredWork } from '../../shared/protocols/sourceSubscription';
import type { SourceMovieInput } from '../../shared/protocols/sourceMovie';
import { advanceScan, startScan, changeSubscription, mergeDiscovery } from './state';
import { validateActorPage, validateActorUrl, type SourceRegistry } from './page';
export interface SourceSubscriptionPorts {
  read(ref: ActorRef): Promise<SourceSubscription | undefined>;
  update(ref: ActorRef, mutate: (previous: SourceSubscription | undefined) => SourceSubscription): Promise<SourceSubscription>;
  commitPage(ref: ActorRef, movies: SourceMovieInput[], mutate: (subscription: SourceSubscription, previous: (SourceDiscoveredWork | undefined)[]) => { subscription: SourceSubscription; works: SourceDiscoveredWork[] }): Promise<SourceSubscription>;
  readPage(url: string): Promise<unknown>;
  waitBeforePage?(): Promise<void>;
  registry: SourceRegistry | (() => Promise<SourceRegistry>);
  now(): number;
  runId(): string;
}
export interface SourceScanOptions {
  maxPages?: number;
  canContinue?(): boolean;
  onProgress?(subscription: SourceSubscription): Promise<void>;
}
export function createSourceSubscriptionService(ports: SourceSubscriptionPorts) {
  let running = false;
  async function scan(ref: ActorRef, expectedRevision: number, restart: boolean, options: SourceScanOptions = {}) {
    if (running) throw new SourceSubscriptionError('已有订阅正在检查，请等待完成或停止后再试');
    const maxPages = options.maxPages ?? 10;
    if (!Number.isSafeInteger(maxPages) || maxPages < 1 || maxPages > 10) throw new SourceSubscriptionError('检查页数无效');
    const checkAllowed = () => { if (options.canContinue?.() === false) throw new SourceSubscriptionError('检查已停止，已保存的进度保留'); };
    running = true;
    try {
      checkAllowed();
      const registry = typeof ports.registry === 'function' ? await ports.registry() : ports.registry;
      const runId = ports.runId();
      let subscription = await ports.update(ref, previous => {
        checkAllowed();
        if (!previous) throw new SourceSubscriptionError('订阅不存在');
        validateActorUrl(previous.url, ref, registry);
        return startScan(previous, expectedRevision, runId, restart, ports.now());
      });
      for (let count = 0; count < maxPages && subscription.scan?.nextUrl; count++) {
        checkAllowed();
        await ports.waitBeforePage?.();
        checkAllowed();
        const current = await ports.read(ref);
        if (!current || current.revision !== expectedRevision || current.scan?.runId !== runId || !current.enabled || current.removedAt !== undefined) throw new SourceSubscriptionError('检查已停止，已保存的进度保留');
        if (current.scan.pages >= 1000) throw new SourceSubscriptionError('已达到检查页数上限，请重新检查');
        const url = subscription.scan.nextUrl;
        validateActorUrl(url, ref, registry);
        const page = validateActorPage(await ports.readPage(url), ref, url, registry);
        subscription = await ports.commitPage(ref, page.movies, (latest, previous) => {
          checkAllowed();
          const now = ports.now();
          const next = advanceScan(latest, expectedRevision, runId, url, page.nextUrl, now);
          return { subscription: next, works: page.movies.map((movie, i) => mergeDiscovery(previous[i], next, movie, now)) };
        });
        await options.onProgress?.(subscription);
      }
      return { subscription, notice: subscription.scan?.status === 'complete' ? '本次检查完成' : '已保存本次进度，可继续检查后续页面' };
    } finally { running = false; }
  }
  async function stop(ref: ActorRef, expectedRevision: number) {
    return ports.update(ref, previous => {
      if (!previous) throw new SourceSubscriptionError('订阅不存在');
      return changeSubscription(previous, { ref, name: previous.name, url: previous.url, enabled: previous.enabled, removed: previous.removedAt !== undefined, expectedRevision }, ports.now());
    });
  }
  return { scan, stop };
}
