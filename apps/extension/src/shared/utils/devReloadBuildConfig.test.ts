/**
 * @file devReloadBuildConfig.test.ts
 * @description 远程重载通道构建开关解析测试
 * @module shared/utils
 */
import { describe, expect, it } from 'vitest';

import {
    DEV_RELOAD_DEFAULT_TOKEN,
    readDevReloadBuildConfig,
} from './devReloadBuildConfig';

describe('readDevReloadBuildConfig', () => {
    it('未设置开关时关闭通道，且 token 收敛成空串（闸门全拒）', () => {
        expect(readDevReloadBuildConfig(undefined)).toEqual({ enabled: false, token: '', usingDefaultToken: false });
        expect(readDevReloadBuildConfig({})).toEqual({ enabled: false, token: '', usingDefaultToken: false });
        expect(readDevReloadBuildConfig({ VITE_JAVDB_DEV_RELOAD: '0' }).enabled).toBe(false);
        expect(readDevReloadBuildConfig({ VITE_JAVDB_DEV_RELOAD: 'true' }).enabled).toBe(false);
        expect(readDevReloadBuildConfig({ VITE_JAVDB_DEV_RELOAD: '' }).token).toBe('');
    });

    it('开关为 1 时启用，并给出可用的 token', () => {
        expect(readDevReloadBuildConfig({ VITE_JAVDB_DEV_RELOAD: '1' })).toEqual({
            enabled: true,
            token: DEV_RELOAD_DEFAULT_TOKEN,
            usingDefaultToken: true,
        });
    });

    it('显式 token 去掉首尾空白；空白 token 视为未设置', () => {
        expect(readDevReloadBuildConfig({ VITE_JAVDB_DEV_RELOAD: ' 1 ', VITE_JAVDB_DEV_RELOAD_TOKEN: '  abc123 ' }))
            .toEqual({ enabled: true, token: 'abc123', usingDefaultToken: false });
        expect(readDevReloadBuildConfig({ VITE_JAVDB_DEV_RELOAD: '1', VITE_JAVDB_DEV_RELOAD_TOKEN: '   ' }).usingDefaultToken)
            .toBe(true);
    });

    it('开关关闭时即使写了 token 也不保留（避免关掉的通道仍带着口令）', () => {
        expect(readDevReloadBuildConfig({ VITE_JAVDB_DEV_RELOAD_TOKEN: 'abc123' })).toEqual({
            enabled: false,
            token: '',
            usingDefaultToken: false,
        });
    });
});