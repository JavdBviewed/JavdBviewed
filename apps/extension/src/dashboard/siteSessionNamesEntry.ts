/**
 * @file siteSessionNamesEntry.ts
 * @description 站点 cookie 名实勘入口：控制台一行拿到"这一站本机存着哪些名字"，值一律不出门
 * @module dashboard
 *
 * **这是只读入口，可以直接用**：只读浏览器自己的 cookie 存储，不写任何存储、不发任何请求、不碰云端。
 *
 * 用法（控制面板 dashboard 的开发者控制台，先在那一站保持登录）：
 *   1. `await window.__JAVDB_SITE_COOKIE_NAMES__('stripchat')` —— 只读查一遍本机；
 *   2. 要交给我们：`copy(JSON.stringify(await window.__JAVDB_SITE_COOKIE_NAMES__('stripchat'), null, 2))`。
 *
 * 这个入口**只读**：读浏览器自己的 cookie 存储，按站点域族裁剪，返回名字与属性；
 * **不返回任何 cookie 值**，不写任何存储，不发任何请求，也不碰云端。
 *
 * 为什么要单独一个入口：没登记的站点界面上只有一句"先补齐登记"，而登记要的证据恰恰就是
 * 这些名字，凭猜写名单才是不该做的事。把"看本机有哪些名字"与"取哪些名字上传"分开之后，
 * 这一步变成可查的；上传路径仍按登记好的白名单裁剪，一个字没改。
 * 跟 backupDiagEntry / structureProbeEntry 一样，只在扩展自己的页面暴露，网页拿不到。
 */
/** 实勘结果类型（只在类型位引用，不产生运行时依赖）。 */
export type SiteSessionNamesResult =
  import('../features/cloudSync/siteSessionVault').SiteSessionCookieNamesProbe;

/** 查一站：整棵会话子树已在 dashboard 里，这里按需取函数，避免多一条静态依赖边。 */
async function runSiteSessionNames(siteId: string): Promise<SiteSessionNamesResult> {
  const { readSiteSessionCookieNames } = await import('../features/cloudSync/siteSessionVault');
  return readSiteSessionCookieNames(String(siteId ?? '').trim());
}

declare global {
  interface Window {
    __JAVDB_SITE_COOKIE_NAMES__?: (siteId: string) => Promise<SiteSessionNamesResult>;
  }
}

/** 挂到 window 上供控制台调用（幂等：重复调用不覆盖成多个包装）。 */
export function installSiteSessionNamesConsoleEntry(host: Window = window): void {
  if (host.__JAVDB_SITE_COOKIE_NAMES__) return;
  host.__JAVDB_SITE_COOKIE_NAMES__ = (siteId: string) => runSiteSessionNames(siteId);
}
