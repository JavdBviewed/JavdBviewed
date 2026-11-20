/**
 * @file taskLabelCatalog.test.ts
 * @description 任务 label 展示名 catalog 单测
 */
import { describe, expect, it } from 'vitest';
import {
  getTaskDescription,
  getTaskLabelDisplay,
  getTaskLabelShort,
  taskDisplayName,
} from './taskLabelCatalog';

describe('taskLabelCatalog', () => {
  it('returns short names for known labels', () => {
    expect(getTaskLabelShort('onlineAvailability:check')).toBe('在线可看性检测');
    expect(getTaskDescription('videoEnhancement:initCore')).toBe('影片页核心初始化');
  });

  it('marks clickEnhancement as legacy', () => {
    expect(getTaskLabelShort('videoEnhancement:clickEnhancement')).toContain('legacy');
  });

  it('formats display with label suffix', () => {
    expect(getTaskLabelDisplay('emby:badge')).toBe(
      'Emby/Jellyfin 徽标增强 (emby:badge)',
    );
  });

  it('falls back for unknown labels', () => {
    expect(getTaskLabelShort('unknown:custom')).toBe('');
    expect(getTaskLabelDisplay('unknown:custom')).toBe('unknown:custom');
  });

  it('derives sub-step names from parent', () => {
    expect(getTaskLabelShort('videoEnhancement:translateCurrentTitle:request')).toContain(
      '标题定点翻译',
    );
  });

  it('taskDisplayName 命中直查/子步骤回退/未知原样', () => {
    expect(taskDisplayName('list:observe:init')).toBe('列表页观察器初始化');
    expect(taskDisplayName('drive115:push')).toBe('115推送任务');
    expect(taskDisplayName('videoStatus:initialSync:finalize')).toContain('·');
    expect(taskDisplayName('videoStatus:initialSync:finalize')).not.toBe('videoStatus:initialSync:finalize');
    // 未知不造假名，原样回退
    expect(taskDisplayName('brandNewTask:init')).toBe('brandNewTask:init');
    expect(taskDisplayName('')).toBe('');
  });
});
