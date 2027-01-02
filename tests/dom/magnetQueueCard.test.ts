/**
 * @file magnetQueueCard.test.ts
 * @description 管理面板「磁力源队列」卡（设计稿 F-Q1/Q2/Q3）测试：退避行渲染与状态点、空态、读取失败告警+重试。
 * @module tests/dom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MAGNET_BACKOFF_STORAGE_KEY, type MagnetSourceBackoffState } from '../../apps/extension/src/features/magnets/application/sourceBackoff';
import { LogsTab } from '../../apps/extension/src/dashboard/tabs/logs';

function installGetMock(get: (keys: string[], cb: (res: Record<string, unknown>) => void) => void): void {
    Object.defineProperty(globalThis, 'chrome', {
        value: { storage: { local: { get } } },
        configurable: true,
        writable: true,
    });
}

function renderQueue(snapshot: Record<string, unknown> | null, mode: 'ok' | 'throw' = 'ok'): HTMLElement {
    document.body.innerHTML = '<div id="tab-logs"><div class="magnet-queue-body" id="magnet-queue-body"></div></div>';
    installGetMock((_keys, cb) => {
        if (mode === 'throw') throw new Error('storage down');
        cb({ [MAGNET_BACKOFF_STORAGE_KEY]: snapshot });
    });
    const tab = new LogsTab();
    (tab as unknown as { active: boolean }).active = true;
    (tab as unknown as { renderMagnetQueue(): void }).renderMagnetQueue();
    const body = document.getElementById('magnet-queue-body');
    if (!body) throw new Error('queue body missing');
    return body;
}

afterEach(() => {
    document.body.innerHTML = '';
});

describe('磁力源队列卡', () => {
    it('退避行：退避中橙点带剩余时间，连续失败红点，hover 标题带 lastError', () => {
        const now = Date.now();
        const state: MagnetSourceBackoffState = {
            sukebei: { failedAt: now, retryAt: now + 600_000, error: 'boom', count: 1 },
            javbus: { failedAt: now, retryAt: now - 1_000, count: 3 },
        };
        const body = renderQueue(state as Record<string, unknown>);
        const rows = Array.from(body.querySelectorAll('.magnet-queue-row'));
        expect(rows).toHaveLength(2);
        const sukebei = rows.find((row) => (row.querySelector('.magnet-queue-name')?.textContent || '') === 'Sukebei');
        const javbus = rows.find((row) => (row.querySelector('.magnet-queue-name')?.textContent || '') === 'JAVBUS');
        expect((sukebei?.querySelector('.magnet-queue-status')?.textContent || '')).toBe('退避中');
        expect((sukebei?.querySelector('.magnet-queue-meta')?.textContent || '')).toMatch(/^剩 9m \d+s$/);
        expect((sukebei?.querySelector('.magnet-queue-dot') as HTMLSpanElement).style.background).toBe('rgb(245, 166, 35)');
        expect((javbus?.querySelector('.magnet-queue-status')?.textContent || '')).toBe('连续失败');
        expect((javbus?.querySelector('.magnet-queue-dot') as HTMLSpanElement).style.background).toBe('rgb(204, 0, 0)');
        expect(sukebei?.getAttribute('title')).toBe('boom');
    });

    it('空快照给空态文案', () => {
        const body = renderQueue({});
        expect(body.querySelector('.magnet-queue-empty')?.textContent).toBe('暂无失败记录');
        expect(body.querySelector('.magnet-queue-row')).toBeNull();
    });

    it('读取失败给告警条与重试按钮，点击重试重读', () => {
        const getSpy = vi.fn((_keys: string[], cb: (res: Record<string, unknown>) => void): void => {
            throw new Error('storage down');
        });
        installGetMock(getSpy);
        document.body.innerHTML = '<div id="tab-logs"><div class="magnet-queue-body" id="magnet-queue-body"></div></div>';
        const tab = new LogsTab();
        (tab as unknown as { active: boolean }).active = true;
        (tab as unknown as { renderMagnetQueue(): void }).renderMagnetQueue();
        const body = document.getElementById('magnet-queue-body')!;
        expect(body.querySelector('.magnet-queue-alert')?.textContent).toContain('读取队列状态失败');
        const retry = body.querySelector('.magnet-queue-alert button') as HTMLButtonElement;
        retry.click();
        expect(getSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
    });
});