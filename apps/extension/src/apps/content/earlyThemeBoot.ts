/**
 * @file earlyThemeBoot.ts
 * @description 早期主题预涂的 TS 侧：镜像键与预涂样式的单一出处，加上「跟随站点主题回写镜像」
 * @module apps/content
 *
 * 分工（两条路径，各管一段，不重复实现）：
 * - 首帧上装：`assets/early-theme-boot.js`（裸静态脚本，document_start，同步，由构建脚本逐字节进 dist）。
 *   它不能是 TS 入口：@crxjs 会给 manifest 里的每个内容脚本套一层异步 `await import()` loader，
 *   同步上装就没了（12-11 e2e 实测：站点 head 内联脚本先读到 null）。
 * - 镜像回写：本文件。主内容脚本（document_end）装一个只看 `html[data-theme]` 的观察器，
 *   把站点最终解析出的主题记进本域 localStorage——下一次刷新才有「正确首帧」可用。
 *
 * 两侧的字面量由 tests/regression/earlyThemeBootManifest.test.ts 锁成同一份。
 */
import { THEME_ATTRIBUTE, isTheme, type Theme } from '../../shared/theme';

/**
 * 站点主题镜像的存储键（存在页面自身的 localStorage，按域名天然隔离）。
 *
 * 为什么用页面存储：`chrome.storage` 是异步读，document_start 拿不到值；
 * 而首帧必须同步出样式，唯一的同步来源就是本域 localStorage。
 * 镜像里存的是**站点自己解析出来的主题**，不是 Dashboard 偏好——
 * 内容侧主题判据一直是站点属性（css-design.md 明确两者是不同上下文，勿混为一谈）。
 */
export const EARLY_THEME_MIRROR_KEY = 'javdb-ext-site-theme-mirror';

/** 预涂样式节点 id（与静态脚本共用）。 */
export const EARLY_THEME_STYLE_ID = 'javdb-ext-early-theme-style';

/** 只用到 getItem/setItem，便于单测塞假存储。 */
export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/**
 * 预涂样式文本：只声明 `color-scheme`，让表单控件、滚动条在首帧就跟着主题走。
 * 不写背景/文字色——那会和原站 CSS 抢同一批属性，反而多一次颜色跳变。
 * 静态脚本里是同一串字面量（锁在回归用例）。
 */
export function buildEarlyThemeCss(): string {
  return [
    `html[${THEME_ATTRIBUTE}="light"]{color-scheme:light;}`,
    `html[${THEME_ATTRIBUTE}="dark"]{color-scheme:dark;}`,
  ].join('');
}

/** 读主题镜像：无镜像、取值非法、存储不可用都返回 null（当作「没见过这个站点」）。 */
export function readThemeMirror(storage: KeyValueStorage | null | undefined): Theme | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(EARLY_THEME_MIRROR_KEY);
    return isTheme(raw) ? raw : null;
  } catch {
    return null;
  }
}

/**
 * 写主题镜像：值没变就不落盘（站点脚本反复重设属性时不制造写操作），返回是否真的写了。
 * `theme` 为 null 表示站点当前没有合法主题属性，此时保留旧镜像不动——清掉只会丢掉下一次的预涂。
 */
export function writeThemeMirror(
  storage: KeyValueStorage | null | undefined,
  theme: Theme | null,
): boolean {
  if (!storage || !theme) return false;
  try {
    if (storage.getItem(EARLY_THEME_MIRROR_KEY) === theme) return false;
    storage.setItem(EARLY_THEME_MIRROR_KEY, theme);
    return true;
  } catch {
    return false;
  }
}

/**
 * 跟随站点主题并回写镜像：站点脚本晚到、用户在站内切夜间模式，都要记下来。
 * 只观察 html 的 `data-theme` 一个属性，开销与页面规模无关。返回停止函数。
 */
export function trackSiteTheme(
  doc: Document | null,
  storage: KeyValueStorage | null,
): () => void {
  const root = doc?.documentElement;
  if (!doc || !root) return () => {};

  const sync = (): void => {
    const current = root.getAttribute(THEME_ATTRIBUTE);
    writeThemeMirror(storage, isTheme(current) ? current : null);
  };
  sync();

  const ObserverCtor = doc.defaultView?.MutationObserver;
  if (!ObserverCtor) return () => {};

  const observer = new ObserverCtor((records) => {
    for (const record of records) {
      if (record.attributeName !== THEME_ATTRIBUTE) continue;
      sync();
      return;
    }
  });
  observer.observe(root, { attributes: true, attributeFilter: [THEME_ATTRIBUTE] });
  return () => observer.disconnect();
}

/** 取本域 localStorage；被策略禁掉时返回 null（镜像回写直接不生效，不抛错）。 */
export function resolvePageStorage(): KeyValueStorage | null {
  try {
    if (typeof window === 'undefined') return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

let trackingInstalled = false;

/**
 * 生产入口：主内容脚本启动时调一次，装好镜像回写。
 * 幂等（同一页面重复调用不会叠观察器），任何异常都吞掉——镜像只是下一次的体验优化。
 */
export function installEarlyThemeMirror(): void {
  if (trackingInstalled) return;
  trackingInstalled = true;
  try {
    trackSiteTheme(typeof document === 'undefined' ? null : document, resolvePageStorage());
  } catch {
    /* 静默放弃 */
  }
}