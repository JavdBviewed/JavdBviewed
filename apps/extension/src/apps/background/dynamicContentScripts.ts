/**
 * @file dynamicContentScripts.ts
 * @description dynamicContentScripts
 * @module apps/background
 */
import { getSettings } from '../../utils/storage';
import { isEmbyRecognitionEnabled } from '../../utils/config';
import { registerEmbyDynamicScripts } from './embyDynamicContentScripts';
// 站点线路类型与「配置线路」取数口径都取自 shared/siteLines：注入面跟着站点表走，
// 新站点登记进表就自动覆盖，不需要再往这里加一段 if。
import { SITE_LINE_TYPES, adaptedConfiguredOrigins, type SiteRouteBlock } from '../../shared/siteLines';
import { publishLocalMessage } from '../../features/messageCenter/application/localMessages';

let routesTabListener: ((tabId: number, changeInfo: any, tab: chrome.tabs.Tab) => void) | null = null;

/**
 * @param announceRouteUpdate 线路配置变更后为 true：把「线路已更新」写入消息中心本机消息（不弹浏览器系统通知）
 */
export async function registerDynamicContentScripts(announceRouteUpdate: boolean = false): Promise<void> {
  try {
    const settings = await getSettings();
    const routes = settings?.routes;
    const urlPrefixes: string[] = [];
    const prefixSet = new Set<string>();

    // 这里此前是两段一模一样的 if（只认 javdb / javbus），
    // 用户自己配置的 MissAV 线路完全注入不到，页面功能在新域名上一个都不出现。
    // 改为遍历站点线路表：取「启用且已适配」的配置线路 origin，
    // 与 apps/shared/siteRegistry 的站点注册口径一致（标了未适配的线路本来就不启用扩展功能）。
    const routeBlocks = routes as Record<string, SiteRouteBlock | undefined> | undefined;
    for (const siteType of SITE_LINE_TYPES) {
      for (const origin of adaptedConfiguredOrigins(routeBlocks?.[siteType])) {
        prefixSet.add(`${origin}/`);
      }
    }

    urlPrefixes.push(...Array.from(prefixSet));

    if (routesTabListener) {
      chrome.tabs.onUpdated.removeListener(routesTabListener);
      routesTabListener = null;
    }

    if (urlPrefixes.length === 0) {
      console.debug('[Background] No route domains to watch');
      return;
    }

    const manifest = chrome.runtime.getManifest();
    const mainScript = manifest.content_scripts?.find(
      (cs: any) => cs.js?.some((j: string) => j.includes('index.ts-loader')),
    );
    const jsFiles: string[] = mainScript?.js || [];
    const cssFiles: string[] = mainScript?.css || [];

    if (jsFiles.length === 0) {
      console.warn('[Background] 未找到主 content script JS 文件');
      return;
    }

    routesTabListener = (tabId, changeInfo, tab) => {
      if (changeInfo.status !== 'complete' || !tab.url) return;
      const tabUrl = tab.url;
      const matched = urlPrefixes.some(prefix => tabUrl.startsWith(prefix));
      if (!matched) return;

      if (cssFiles.length > 0) {
        chrome.scripting.insertCSS({ target: { tabId }, files: cssFiles }).catch(() => {});
      }

      chrome.scripting.executeScript({
        target: { tabId },
        func: () => !!(window as any).__javdbExtensionInjected,
      }).then(results => {
        if (results?.[0]?.result) return;
        chrome.scripting.executeScript({ target: { tabId }, files: jsFiles })
          .then(() => console.info(`[Background] 线路 content script 已注入: ${tabUrl}`))
          .catch((e) => console.warn(`[Background] 线路 content script 注入失败: ${e?.message || e}`));
      }).catch(() => {
        chrome.scripting.executeScript({ target: { tabId }, files: jsFiles }).catch(() => {});
      });
    };

    chrome.tabs.onUpdated.addListener(routesTabListener);
    console.info('[Background] 线路 tab 监听器已设置，前缀:', urlPrefixes);
    // 线路变更写入消息中心（本机消息），不再向用户弹浏览器系统通知。
    if (announceRouteUpdate && urlPrefixes.length > 0) {
      try {
        await publishLocalMessage({
          id: `route-updated-${Date.now()}`,
          title: '线路已更新',
          body: `已为 ${urlPrefixes.length} 个域名启用扩展功能，请刷新页面使用`,
          severity: 'notice',
          publishedAt: Date.now(),
        });
      } catch {
        /* 消息中心写入失败不影响线路监听注册 */
      }
    }
  } catch (e: any) {
    console.warn('[Background] Error in registerDynamicContentScripts:', e?.message || e);
  }
}

export async function registerEmbyDynamicContentScriptsOnStartup(): Promise<void> {
  try {
    const settings = await getSettings();
    if (isEmbyRecognitionEnabled(settings?.emby)) {
      await registerEmbyDynamicScripts(settings.emby);
    }
  } catch (e: any) {
    console.warn('[Background] 启动时注册 Emby 脚本失败:', e?.message || e);
  }
}
