/// <reference types="vite/client" />

declare interface ImportMetaEnv {
  readonly VITE_APP_VERSION?: string;
  readonly VITE_APP_BUILD_ID?: string;
  readonly VITE_APP_BUILD_NUMBER?: string;
  readonly VITE_APP_GIT_HASH?: string;
  readonly VITE_APP_VERSION_STATE?: 'clean' | 'staged' | 'dirty' | 'unknown';
  readonly VITE_APP_BUILD_TIME?: string;
  /** 仅用于隔离性能实验；生产构建不设置。 */
  readonly VITE_JAVDB_PERF_BOOTSTRAP_SKIP?: string;
  /** 开发期远程重载通道开关：只有值为 '1' 时才注入内容脚本与 SW 监听；生产构建不设置。 */
  readonly VITE_JAVDB_DEV_RELOAD?: string;
  /** 远程重载通道的闸门 token：不设置时用内置默认值，仅本地调试用。 */
  readonly VITE_JAVDB_DEV_RELOAD_TOKEN?: string;
}

declare interface ImportMeta {
  readonly env: ImportMetaEnv;
}
