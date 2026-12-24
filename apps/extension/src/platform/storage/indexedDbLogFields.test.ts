/**
 * @file indexedDbLogFields.test.ts
 * @description 日志类别/来源派生与历史条目兼容测试
 * @module platform/storage
 */
import { describe, expect, it } from 'vitest';
import {
  LOG_CATEGORY_OPTIONS,
  deriveLogCategory,
  deriveLogSource,
  resolveLogCategory,
  resolveLogSource,
} from './indexedDbLogFields';

describe('deriveLogCategory', () => {
  it('maps module-style tags (case-insensitive) to canonical categories', () => {
    expect(deriveLogCategory('[cloudSync] auto sync failed')).toBe('SYNC');
    expect(deriveLogCategory('[CloudSync] 恢复通知发送失败')).toBe('SYNC');
    expect(deriveLogCategory('[JavDB crossline] 会话已同步')).toBe('SYNC');
    expect(deriveLogCategory('[WebDAV] 上传失败')).toBe('SYNC');
    expect(deriveLogCategory('[UpdateSettingsPage] load failed')).toBe('UPDATE');
    expect(deriveLogCategory('[LoggingSettings] 保存设置失败')).toBe('SETTINGS');
    expect(deriveLogCategory('[AISettingsPage] load failed')).toBe('AI');
    expect(deriveLogCategory('[Drive115SettingsPage] save failed')).toBe('DRIVE115');
    expect(deriveLogCategory('[EmbySettingsPage] load failed')).toBe('MEDIA');
    expect(deriveLogCategory('[PrivacySettingsPage] load failed')).toBe('PRIVACY');
    expect(deriveLogCategory('[NewWorksScheduler] 定时采集完成')).toBe('NEWWORKS');
    expect(deriveLogCategory('[115Trace] content push')).toBe('DRIVE115');
    expect(deriveLogCategory('[ActorEnhancement] 操作失败')).toBe('ACTOR');
  });

  it('maps Chinese/English text without a tag and keeps old fallbacks', () => {
    expect(deriveLogCategory('本地改动触发云同步失败')).toBe('SYNC');
    expect(deriveLogCategory('检查更新失败')).toBe('UPDATE');
    expect(deriveLogCategory('加载AI设置失败')).toBe('AI');
    expect(deriveLogCategory('IndexedDB 写入失败')).toBe('STORAGE');
    expect(deriveLogCategory('database busy')).toBe('DB');
    expect(deriveLogCategory('background failed')).toBe('BG');
    expect(deriveLogCategory('普通日志')).toBe('GENERAL');
  });

  it('always returns a canonical category from the filter options', () => {
    for (const message of ['[TotallyUnknownTag] x', '[CORE] x', '[DB] x', '[BG] x', '[CONTENT] x', '[DEBUG] x']) {
      expect((LOG_CATEGORY_OPTIONS as readonly string[])).toContain(deriveLogCategory(message));
    }
  });

  it('derives source from the same category mapping', () => {
    expect(deriveLogSource('[115Trace] push')).toBe('DRIVE115');
    expect(deriveLogSource('[Emby] 索引进度')).toBe('MEDIA');
    expect(deriveLogSource('普通消息')).toBe('GENERAL');
  });
});

describe('resolveLogCategory / resolveLogSource', () => {
  it('re-classifies legacy rows whose stored category was GENERAL', () => {
    expect(resolveLogCategory({ message: '[cloudSync] 旧同步失败', category: 'GENERAL' })).toBe('SYNC');
    expect(resolveLogCategory({ message: '[Sync] 旧同步失败', category: 'GENERAL' })).toBe('SYNC');
  });

  it('falls back to a stored canonical category when the message has no keyword', () => {
    expect(resolveLogCategory({ message: '没有关键词', category: 'MAGNET' })).toBe('MAGNET');
    expect(resolveLogCategory({ message: '没有关键词', category: 'UNKNOWN' })).toBe('GENERAL');
  });

  it('re-classifies legacy sources from message tags', () => {
    expect(resolveLogSource({ message: '[115Trace] push', source: 'GENERAL' })).toBe('DRIVE115');
    expect(resolveLogSource({ message: '普通消息', source: 'MEDIA' })).toBe('MEDIA');
    expect(resolveLogSource({ message: '普通消息', source: 'UNKNOWN' })).toBe('GENERAL');
  });
});