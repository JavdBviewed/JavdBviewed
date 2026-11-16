/**
 * @file listPreviewBehavior.ts
 * @description 新站点列表悬停预览控制器（WP-A）：把适配器 previewHost 绑定接入 JavDB 遗留 previewHoverController。
 *              只消费 PageBindings（R1：本文件不写任何站点选择器）；音量按设置在新建预览视频时应用，
 *              播放中的音量联动（previewVolumeControl）仍由 JavDB 侧承担，此处为有意差异。
 * @module features/listEnhancement
 */
import {
  activatePreviewVideoPreload,
  loadListPreviewVideo,
  releasePreviewVideoMedia,
  type ListPreviewRuntimeSendMessage,
} from '../../previews';
import type { SitePage } from '../../siteSupport/domain/types';
import { createDefaultListEnhancementConfig, type ListEnhancementConfig } from '../domain/config';
import { createListScrollStateController } from './listScrollState';
import { createPreviewHoverController } from './previewHoverController';

export interface ListPreviewBehaviorOptions {
  document: Document;
  window: Window;
  runtimeSendMessage: ListPreviewRuntimeSendMessage;
}

export interface ListPreviewBehaviorController {
  update: (page: SitePage) => void;
  reconfigure: (config: ListEnhancementConfig) => void;
  dispose: () => void;
}

const DEFAULT_VOLUME = createDefaultListEnhancementConfig().previewVolume ?? 0.2;

function previewVolumeValue(config: ListEnhancementConfig): number {
  const value = Number(config.previewVolume);
  if (!Number.isFinite(value)) return DEFAULT_VOLUME;
  return Math.min(1, Math.max(0, value));
}

export function createListPreviewBehaviorController(options: ListPreviewBehaviorOptions): ListPreviewBehaviorController {
  let config: ListEnhancementConfig = createDefaultListEnhancementConfig();
  const scrollState = createListScrollStateController({ document: options.document, window: options.window });
  const hoverController = createPreviewHoverController({
    window: options.window,
    getPreviewDelay: () => config.previewDelay,
    getPreferredPreviewSource: () => config.preferredPreviewSource ?? 'auto',
    isScrolling: () => scrollState.isScrolling(),
    loadPreviewVideo: (coverElement, videoInfo, loadOptions) => loadListPreviewVideo(coverElement, videoInfo, {
      ...loadOptions,
      // 设置音量在创建时生效（与 JavDB 播放后联动等价的静态口径）。
      onVideoCreated: video => {
        video.volume = previewVolumeValue(config);
        loadOptions.onVideoCreated?.(video);
      },
    }),
    activatePreviewVideoPreload,
    releasePreviewVideoMedia,
    runtimeSendMessage: options.runtimeSendMessage,
  });
  scrollState.init();

  return {
    update: (page: SitePage) => {
      if (page.snapshot.kind === 'unsupported') return;
      if (!config.enableVideoPreview || config.enableVideoPreviewList === false) return;
      page.snapshot.movies.forEach((movie, index) => {
        const binding = page.bindings.movies[index];
        const host = binding?.previewHost as HTMLElement | undefined;
        const code = movie.code?.normalized;
        // 预览源按番号解析：无明确番号的卡片不挂载（避免空 code 查询无效源）。
        if (!host || !code) return;
        if (options.window.getComputedStyle(host).position === 'static') {
          host.style.position = 'relative';
        }
        hoverController.attach(host, {
          code,
          title: movie.title?.value ?? '',
          url: movie.url,
        });
      });
    },
    reconfigure: (next: ListEnhancementConfig) => {
      config = next;
    },
    dispose: () => {
      scrollState.cleanup();
    },
  };
}
