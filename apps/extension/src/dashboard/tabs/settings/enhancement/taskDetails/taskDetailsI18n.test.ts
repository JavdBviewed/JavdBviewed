/**
 * @vitest-environment jsdom
 * @file taskDetailsI18n.test.ts
 * @description 任务执行明细（页面「任务执行明细」按钮打开的弹窗链路）中英文统一回归（11-19-orch-polish ①）
 * @module dashboard/tabs/settings/enhancement/taskDetails
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { getTaskPendingReasonLabel } from './taskDetailsData';

const here = dirname(fileURLToPath(import.meta.url));
const renderSource = readFileSync(join(here, 'taskDetailsRender.ts'), 'utf8');

describe('任务明细 i18n：等待原因词表并轨（getWaitReasonLabel 运行时键不漏英文）', () => {
  it('遗留词表命中优先', () => {
    expect(getTaskPendingReasonLabel('phase_serialized')).toBe('阶段串行等待');
    expect(getTaskPendingReasonLabel('concurrency_limit')).toBe('并发受限');
    expect(getTaskPendingReasonLabel('visibility_wait')).toBe('页面不可见');
    expect(getTaskPendingReasonLabel('manual_pause')).toBe('手动暂停');
    expect(getTaskPendingReasonLabel('dependency_wait')).toBe('依赖等待');
    expect(getTaskPendingReasonLabel(undefined)).toBe('等待调度');
  });

  it('调度器运行时键（higher-priority-wait/bucket:/tab-hidden…）经并轨返回中文', () => {
    expect(getTaskPendingReasonLabel('higher-priority-wait')).toBe('等待更高优先级任务');
    expect(getTaskPendingReasonLabel('bucket:fc1')).toBe('配额占满(fc1)');
    expect(getTaskPendingReasonLabel('tab-hidden')).toBe('页面隐藏');
    expect(getTaskPendingReasonLabel('lease-timeout')).toBe('心跳超时取消');
    expect(getTaskPendingReasonLabel('page-refresh-replaced')).toBe('页面刷新替换');
    expect(getTaskPendingReasonLabel('manual-cancel')).toBe('手动取消');
    expect(getTaskPendingReasonLabel('paused')).toBe('主动暂停');
  });

  it('两表未命中键回退原值（数据回退语义不变）', () => {
    expect(getTaskPendingReasonLabel('totally-unknown-key')).toBe('totally-unknown-key');
  });
});

describe('任务明细 i18n：阶段徽章与展开行阶段列', () => {
  it('getPhaseBadge 徽章文本中文括注式（源码锁）', () => {
    expect(renderSource).toContain("text: '关键（critical）'");
    expect(renderSource).toContain("text: '优先（high）'");
    expect(renderSource).toContain("text: '延迟（deferred）'");
    expect(renderSource).toContain("text: '空闲（idle）'");
    expect(renderSource).not.toMatch(/phaseMap[\s\S]{0,400}text: 'critical'/);
  });

  it('页面实例展开行阶段列经中文括注式渲染（未知回退原值）', () => {
    expect(renderSource).not.toMatch(/<div style="color:var\(--text-secondary\);">\$\{controller\.escapeHtml\(task\?\.phase \|\| '-'\)\}<\/div>/);
    expect(renderSource).toContain('escapeHtml(getPhaseDisplayLabel(task?.phase))');
  });
});
