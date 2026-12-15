/**
 * @file gate.ts
 * @description 页内播放开关解析：统一走 videoEnhancementGate（主开关 + 默认关子开关）
 * @module features/inlinePlayer
 */
import { isVideoEnhancementSubOn } from '../videoDetail/videoEnhancementGate';

export function isInlinePlayerEnabled(settings: unknown): boolean {
  return isVideoEnhancementSubOn(settings as { videoEnhancement?: Record<string, unknown> | null }, 'enableInlinePlayer');
}
