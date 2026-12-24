/**
 * @file indexedDbLogFields.ts
 * @description IndexedDB 日志字段派生工具 —— 从日志消息中提取来源、分类、时间戳等索引字段
 * @module platform/storage
 */
import type { LogEntry } from '../../types';
import { MAX_INDEX_NUMBER } from './indexedDbSchema';

/** 日志中心类别筛选的规范集合（与 logs.html 的选项保持一致）。 */
export const LOG_CATEGORY_OPTIONS = [
  'CORE',
  'ORCHESTRATOR',
  'STORAGE',
  'ACTOR',
  'MAGNET',
  'SYNC',
  'NEWWORKS',
  'DRIVE115',
  'MEDIA',
  'PRIVACY',
  'AI',
  'UPDATE',
  'HELP',
  'SETTINGS',
  'GENERAL',
  'DEBUG',
  'DB',
  'BG',
  'CONTENT',
] as const;

export type LogCategory = (typeof LOG_CATEGORY_OPTIONS)[number];
export type LogSource = 'GENERAL' | 'DRIVE115' | 'MEDIA';

const LOG_CATEGORY_SET: ReadonlySet<string> = new Set<string>(LOG_CATEGORY_OPTIONS);

/** 消息开头 `[...]` 标签到规范类别的映射（不区分大小写，兼容历史日志里的模块名标签）。 */
function categoryFromTag(rawTag: string): LogCategory {
  const token = String(rawTag || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (!token) return 'GENERAL';
  if (token.includes('115') || token.includes('DRIVE115')) return 'DRIVE115';
  if (token.includes('MEDIA') || token.includes('EMBY') || token.includes('JELLYFIN') || token.includes('PLAYER')) return 'MEDIA';
  if (token.includes('NEWWORK')) return 'NEWWORKS';
  if (token.includes('UPDATE')) return 'UPDATE';
  if (token.includes('HELP')) return 'HELP';
  if (token === 'SYNC' || token.includes('SYNC') || token.includes('WEBDAV') || token.includes('CROSSLINE')) return 'SYNC';
  if (token.includes('PRIVACY') || token.includes('BLUR') || token.includes('LOCK') || token.includes('SCREENSHOT')) return 'PRIVACY';
  if (token === 'AI' || token.startsWith('AI')) return 'AI';
  if (token.includes('SETTING')) return 'SETTINGS';
  if (token.includes('ACTOR')) return 'ACTOR';
  if (token.includes('MAGNET')) return 'MAGNET';
  if (token.includes('ORCHESTRATOR') || token.startsWith('INIT')) return 'ORCHESTRATOR';
  if (token.includes('STORAGE') || token === 'IDB' || token.includes('CACHE')) return 'STORAGE';
  if (token === 'DB' || token.startsWith('DB')) return 'DB';
  if (token === 'BG' || token.startsWith('BACKGROUND')) return 'BG';
  if (token.includes('CONTENT') || token === 'CS') return 'CONTENT';
  if (token === 'DEBUG') return 'DEBUG';
  if (token.includes('CORE') || token.startsWith('LOG')) return 'CORE';
  if (LOG_CATEGORY_SET.has(token)) return token as LogCategory;
  return 'GENERAL';
}

/** 没有可识别标签时按关键词归类（中文 / 英文模块名，兼容历史日志）。 */
function categoryFromText(text: string): LogCategory {
  if (/115|Drive115/i.test(text)) return 'DRIVE115';
  if (/媒体库|Emby|Jellyfin|\bMEDIA\b/i.test(text)) return 'MEDIA';
  if (/新作品|NewWorks/i.test(text)) return 'NEWWORKS';
  if (/检查更新|更新检查|UpdateChecker|版本更新|\bUPDATE\b/i.test(text)) return 'UPDATE';
  if (/同步|CloudSync|DataSync|WebDAV|\bSync\b/i.test(text)) return 'SYNC';
  if (/\bAI\b|人工智能|AI设置|AI服务|AI功能/.test(text)) return 'AI';
  if (/隐私|Privacy|锁屏|LockScreen/i.test(text)) return 'PRIVACY';
  if (/演员|Actor/i.test(text)) return 'ACTOR';
  if (/磁力|Magnet/i.test(text)) return 'MAGNET';
  if (/设置|Settings/i.test(text)) return 'SETTINGS';
  if (/帮助|Help/i.test(text)) return 'HELP';
  if (/存储|IndexedDB|\bStorage\b/i.test(text)) return 'STORAGE';
  if (/\bDB\b|database/i.test(text)) return 'DB';
  if (/\bBG\b|background/i.test(text)) return 'BG';
  if (/\bCONTENT\b|content/i.test(text)) return 'CONTENT';
  if (/编排|Orchestrator/i.test(text)) return 'ORCHESTRATOR';
  if (/\bCORE\b/i.test(text)) return 'CORE';
  return 'GENERAL';
}

/** 从日志消息中派生来源（115 / 媒体库 vs 通用） */
export function deriveLogSource(msg: string): LogSource {
  const category = deriveLogCategory(msg);
  if (category === 'DRIVE115') return 'DRIVE115';
  if (category === 'MEDIA') return 'MEDIA';
  return 'GENERAL';
}

/** 从日志消息中派生规范类别（固定集合，保证日志页每个筛选项都有真实来源）。 */
export function deriveLogCategory(msg: string): LogCategory {
  const text = String(msg || '');
  const bracket = text.match(/^\[([^\]]+)\]/);
  if (bracket) {
    const fromTag = categoryFromTag(bracket[1]);
    if (fromTag !== 'GENERAL') return fromTag;
  }
  return categoryFromText(text);
}

/**
 * 解析日志条目的有效类别：消息能归入规范类别时以消息为准（旧条目落库的 GENERAL/category 会被重新归类），
 * 否则回退到存储的规范类别，保证历史条目的筛选与展示口径一致。
 */
export function resolveLogCategory(entry: { category?: unknown; message?: unknown }): LogCategory {
  const message = typeof entry.message === 'string' ? entry.message : '';
  const derived = deriveLogCategory(message);
  if (derived !== 'GENERAL') return derived;
  const stored = typeof entry.category === 'string' ? entry.category.trim().toUpperCase() : '';
  return LOG_CATEGORY_SET.has(stored) ? stored as LogCategory : 'GENERAL';
}

/** 解析日志条目的有效来源（同样兼容旧条目里过时的 source 字段）。 */
export function resolveLogSource(entry: { source?: unknown; message?: unknown }): LogSource {
  const message = typeof entry.message === 'string' ? entry.message : '';
  const derived = deriveLogSource(message);
  if (derived !== 'GENERAL') return derived;
  const stored = typeof entry.source === 'string' ? entry.source.trim().toUpperCase() : '';
  return stored === 'DRIVE115' || stored === 'MEDIA' ? stored : 'GENERAL';
}

function buildLogsTimestampRange(fromMs?: number, toMs?: number): IDBKeyRange | undefined {
  if (fromMs != null && toMs != null) return IDBKeyRange.bound(fromMs, toMs);
  if (fromMs != null) return IDBKeyRange.lowerBound(fromMs);
  if (toMs != null) return IDBKeyRange.upperBound(toMs);
  return undefined;
}

export function buildLogsIndexedCursorSource(
  store: any,
  params: { level?: LogEntry['level']; source?: 'ALL' | 'GENERAL' | 'DRIVE115' | 'MEDIA'; category?: string; fromMs?: number; toMs?: number }
): { source: any; range?: IDBKeyRange; key: 'timestamp' | 'level' | 'source' | 'category' } {
  const { level, fromMs, toMs } = params;
  const min = fromMs ?? 0;
  const max = toMs ?? MAX_INDEX_NUMBER;

  if (level) {
    return {
      source: store.index('by_level_timestamp'),
      range: IDBKeyRange.bound([level, min] as any, [level, max] as any),
      key: 'level',
    };
  }
  // 类别/来源筛选按消息重新归类后逐条判断（兼容历史日志里过时的 category/source），统一走时间索引。
  return {
    source: store.index('by_timestamp'),
    range: buildLogsTimestampRange(fromMs, toMs),
    key: 'timestamp',
  };
}
