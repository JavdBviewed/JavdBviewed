/**
 * @file mediaLibraryLogger.ts
 * @description 媒体库统一日志：控制台分类 [MEDIA]/[EMBY]/[PLAYER]，重要级别直入日志中心
 * @module features/embyLibrary
 *
 * 后台默认关闭 media 分类，只走 console.info 会连控制台与日志中心一起丢掉；
 * INFO/WARN/ERROR 统一交给 recordLogCenter（复用既有持久化队列，控制台照常输出），
 * DEBUG 只留在控制台。
 */

import { recordLogCenter } from '../../platform/logging/logCenter';

type Level = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR';

function prefix(scope: 'MEDIA' | 'EMBY' | 'PLAYER', message: string): string {
  return `[${scope}] ${message}`;
}

function emit(level: Level, scope: 'MEDIA' | 'EMBY' | 'PLAYER', message: string, data?: unknown): void {
  const text = prefix(scope, message);
  if (level === 'DEBUG') {
    try {
      console.debug(text, data ?? '');
    } catch {
      /* ignore */
    }
    return;
  }
  try {
    recordLogCenter(level, text, data);
  } catch {
    /* ignore */
  }
}

export const mediaLog = {
  debug: (message: string, data?: unknown) => emit('DEBUG', 'MEDIA', message, data),
  info: (message: string, data?: unknown) => emit('INFO', 'MEDIA', message, data),
  warn: (message: string, data?: unknown) => emit('WARN', 'MEDIA', message, data),
  error: (message: string, data?: unknown) => emit('ERROR', 'MEDIA', message, data),
};

export const embyLog = {
  debug: (message: string, data?: unknown) => emit('DEBUG', 'EMBY', message, data),
  info: (message: string, data?: unknown) => emit('INFO', 'EMBY', message, data),
  warn: (message: string, data?: unknown) => emit('WARN', 'EMBY', message, data),
  error: (message: string, data?: unknown) => emit('ERROR', 'EMBY', message, data),
};

export const playerLog = {
  debug: (message: string, data?: unknown) => emit('DEBUG', 'PLAYER', message, data),
  info: (message: string, data?: unknown) => emit('INFO', 'PLAYER', message, data),
  warn: (message: string, data?: unknown) => emit('WARN', 'PLAYER', message, data),
  error: (message: string, data?: unknown) => emit('ERROR', 'PLAYER', message, data),
};
