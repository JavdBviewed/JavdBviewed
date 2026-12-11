/**
 * @file devReloadGate.test.ts
 * @description 远程重载通道 token 闸门与版本灰度判定测试
 * @module features/devReload/domain
 */
import { describe, expect, it } from 'vitest';

import {
    DEV_RELOAD_PAGE_MESSAGE,
    DEV_RELOAD_RUNTIME_MESSAGE,
} from '../../../shared/protocols/devReload';
import { readDevReloadRequest, resolveDevReloadPlan, tokensMatch } from './devReloadGate';

const TOKEN = 'jdb-dev-reload';

describe('tokensMatch', () => {
    it('只有完全一致才算通过', () => {
        expect(tokensMatch(TOKEN, TOKEN)).toBe(true);
        expect(tokensMatch('jdb-dev-reloa', TOKEN)).toBe(false);
        expect(tokensMatch('jdb-dev-reloadd', TOKEN)).toBe(false);
        expect(tokensMatch('JDB-DEV-RELOAD', TOKEN)).toBe(false);
    });

    it('期望 token 为空时恒不通过（正式构建的最后一道锁）', () => {
        expect(tokensMatch('', '')).toBe(false);
        expect(tokensMatch('anything', '')).toBe(false);
    });
});

describe('readDevReloadRequest', () => {
    const pagePayload = (overrides: Record<string, unknown> = {}) => ({
        type: DEV_RELOAD_PAGE_MESSAGE,
        token: TOKEN,
        ...overrides,
    });

    it('接受合法请求，并保留 token / 版本 / 严格模式', () => {
        expect(readDevReloadRequest(pagePayload({ targetVersion: '3.0.0', strict: true }), TOKEN)).toEqual({
            token: TOKEN,
            targetVersion: '3.0.0',
            strict: true,
        });
    });

    it('token 不匹配或缺失一律返回 null（任意页面触发的请求都在这里被丢掉）', () => {
        expect(readDevReloadRequest(pagePayload({ token: 'wrong-token' }), TOKEN)).toBeNull();
        expect(readDevReloadRequest({ type: DEV_RELOAD_PAGE_MESSAGE }, TOKEN)).toBeNull();
        expect(readDevReloadRequest(pagePayload({ token: 123 }), TOKEN)).toBeNull();
    });

    it('期望 token 为空时全拒，即使 payload 自称 token 为空', () => {
        expect(readDevReloadRequest({ type: DEV_RELOAD_PAGE_MESSAGE, token: '' }, '')).toBeNull();
        expect(readDevReloadRequest(pagePayload(), '')).toBeNull();
    });

    it('非对象 payload 直接忽略', () => {
        expect(readDevReloadRequest(null, TOKEN)).toBeNull();
        expect(readDevReloadRequest('jdb-dev-reload', TOKEN)).toBeNull();
        expect(readDevReloadRequest(42, TOKEN)).toBeNull();
    });

    it('畸形目标版本拒绝整个请求，不静默降级成「不挑版本」', () => {
        expect(readDevReloadRequest(pagePayload({ targetVersion: '3.0.0-beta' }), TOKEN)).toBeNull();
        expect(readDevReloadRequest(pagePayload({ targetVersion: '3.0.0.57.9' }), TOKEN)).toBeNull();
        expect(readDevReloadRequest(pagePayload({ targetVersion: 'v3' }), TOKEN)).toBeNull();
        expect(readDevReloadRequest(pagePayload({ targetVersion: 3 }), TOKEN)).toBeNull();
        expect(readDevReloadRequest(pagePayload({ targetVersion: '٣' }), TOKEN)).toBeNull();
    });

    it('targetVersion 为空串/undefined/null 视同未指定', () => {
        for (const value of ['', undefined, null]) {
            expect(readDevReloadRequest(pagePayload({ targetVersion: value }), TOKEN)).toEqual({
                token: TOKEN,
                strict: false,
            });
        }
    });

    it('strict 只认布尔 true，字符串 "true" 不算', () => {
        expect(readDevReloadRequest(pagePayload({ strict: 'true' }), TOKEN)?.strict).toBe(false);
        expect(readDevReloadRequest(pagePayload({ strict: 1 }), TOKEN)?.strict).toBe(false);
        expect(readDevReloadRequest(pagePayload({ strict: true }), TOKEN)?.strict).toBe(true);
    });
});

describe('resolveDevReloadPlan', () => {
    const request = (targetVersion?: string, strict = false) => ({
        token: TOKEN,
        targetVersion,
        strict,
    });

    it('未指定版本直接重载', () => {
        expect(resolveDevReloadPlan(request(), '3.0.0')).toEqual({
            outcome: 'reload',
            reason: 'no-target',
            runningVersion: '3.0.0',
        });
    });

    it('版本命中即重载（四位构建号按语义化前缀比较）', () => {
        expect(resolveDevReloadPlan(request('3.0.0'), '3.0.0')).toEqual({
            outcome: 'reload',
            reason: 'version-match',
            runningVersion: '3.0.0',
            targetVersion: '3.0.0',
        });
        expect(resolveDevReloadPlan(request('3.0.0.57'), '3.0.0').reason).toBe('version-match');
    });

    it('版本不匹配：非严格模式照旧重载，并把实际版本回执出去', () => {
        expect(resolveDevReloadPlan(request('2.1.6'), '3.0.0')).toEqual({
            outcome: 'reload',
            reason: 'version-mismatch',
            runningVersion: '3.0.0',
            targetVersion: '2.1.6',
        });
    });

    it('版本不匹配且严格模式：跳过重载', () => {
        expect(resolveDevReloadPlan(request('2.1.6', true), '3.0.0')).toEqual({
            outcome: 'skip',
            reason: 'version-mismatch',
            runningVersion: '3.0.0',
            targetVersion: '2.1.6',
        });
    });

    it('取不到运行版本时按不匹配处理，严格模式下不重载', () => {
        expect(resolveDevReloadPlan(request('3.0.0', true), '').outcome).toBe('skip');
        expect(resolveDevReloadPlan(request('3.0.0'), '').reason).toBe('version-mismatch');
    });
});

describe('协议常量', () => {
    it('页面消息与 runtime 消息各用各的命名空间（避免与 javbuddy 的 JB_DEV_RELOAD 串门）', () => {
        expect(DEV_RELOAD_PAGE_MESSAGE).toBe('JAVDB_DEV_RELOAD');
        expect(DEV_RELOAD_RUNTIME_MESSAGE).toBe('JAVDB_DEV:RELOAD');
        expect(DEV_RELOAD_PAGE_MESSAGE).not.toBe('JB_DEV_RELOAD');
    });
});