/**
 * @file contentBootstrapLifetime.ts
 * @description 在异步配置和重复注入之间维持唯一启动所有权
 * @module apps/content
 */
import { waitForSiteContent } from './contentReady';
import { getPageInstanceId } from '../../platform/browser/pageContext';
import { selectContentRuntime, type ContentRuntimeSettings, type ContentRuntimeTarget, type SiteContentTarget } from './contentSiteRouting';

export type ContentBootstrapResult = ContentRuntimeTarget | { kind: 'already-running' | 'failed' };
export interface ContentBootstrapHost {
  location: { href: string };
  __javdbExtensionInjected?: boolean;
  __javdbExtensionBootstrapPromise?: Promise<ContentBootstrapResult>;
}

export function createContentBootstrap<T extends ContentRuntimeSettings>(options: {
  host: ContentBootstrapHost;
  document: Document;
  loadSettings(): Promise<T>;
  startJavdb(settings: T): Promise<void>;
  startEmby(settings: T): Promise<void>;
  startSite(settings: T, target: SiteContentTarget): Promise<void>;
  reportFailure(): void;
}): () => Promise<ContentBootstrapResult> {
  const { host, document } = options;
  return () => {
    if (host.__javdbExtensionBootstrapPromise) return host.__javdbExtensionBootstrapPromise;
    if (host.__javdbExtensionInjected) return Promise.resolve({ kind: 'already-running' });
    host.__javdbExtensionInjected = true;
    let runtimeStarted = false;
    const execution: Promise<ContentBootstrapResult> = Promise.resolve().then(async (): Promise<ContentBootstrapResult> => {
      const settings = await options.loadSettings();
      const pageInstanceId = getPageInstanceId();
      const expectedUrl = host.location.href;
      const initial = selectContentRuntime(settings, { url: expectedUrl, document, pageInstanceId });
      const target = await waitForSiteContent(settings, { location: host.location, document, pageInstanceId }, initial);
      // 内容等待会让出微任务；真正挂载前再次确认当前页面。
      if (host.location.href !== expectedUrl) {
        release();
        return { kind: 'unsupported', reason: 'page-changed' };
      }
      if (target.kind === 'unsupported') {
        release();
        return target;
      }
      if (document.documentElement) document.documentElement.dataset.javdbExtensionInjected = '1';
      if (target.kind === 'javdb' || target.kind === 'emby') {
        runtimeStarted = true;
        await (target.kind === 'javdb' ? options.startJavdb(settings) : options.startEmby(settings));
      } else if (target.kind === 'site') {
        runtimeStarted = true;
        await options.startSite(settings, target);
      }
      // 新站只返回已验证快照；身份/共享消费尚未装配时不挂空 UI 或假记已同步。
      return target;
    }).catch(() => {
      if (!runtimeStarted) release();
      // 部分业务已启动后仅刷新页面恢复，不能重跑所有监听器。
      options.reportFailure();
      return { kind: 'failed' };
    });
    host.__javdbExtensionBootstrapPromise = execution;
    return execution;

    function release(): void {
      if (host.__javdbExtensionBootstrapPromise !== execution) return;
      delete host.__javdbExtensionBootstrapPromise;
      delete host.__javdbExtensionInjected;
      if (document.documentElement) delete document.documentElement.dataset.javdbExtensionInjected;
    }
  };
}
