/**
 * @file devReloadManifest.test.ts
 * @description 远程重载通道的 manifest 注入测试（关掉时必须与源清单逐字段一致）
 * @module scripts
 */
import { describe, expect, it } from 'vitest';

import sourceManifest from '../apps/extension/src/manifest.json';
import {
    applyDevReloadContentScript,
    createDevReloadContentScript,
    DEV_RELOAD_CONTENT_ENTRY,
    hasDevReloadContentScript,
} from './devReloadManifest';

type TestManifest = Record<string, unknown> & { content_scripts?: Array<Record<string, unknown>> };

function baseline(): TestManifest {
    return {
        manifest_version: 3,
        name: 'Jav 助手',
        version: '3.0.0',
        content_scripts: [
            { matches: ['*://*.javdb.com/*'], js: ['content/index.ts'], run_at: 'document_end' },
        ],
    };
}

describe('applyDevReloadContentScript', () => {
    it('开关关闭时原样返回同一个对象（产物里不会出现这条注入）', () => {
        const manifest = baseline();
        const result = applyDevReloadContentScript(manifest, { enabled: false });
        expect(result).toBe(manifest);
        expect(hasDevReloadContentScript(result)).toBe(false);
        expect(result.content_scripts).toHaveLength(1);
    });

    it('开关打开时追加到末尾，站点主脚本仍在 content_scripts[0]', () => {
        const result = applyDevReloadContentScript(baseline(), { enabled: true });
        expect(result.content_scripts).toHaveLength(2);
        expect(result.content_scripts?.[0].js).toEqual(['content/index.ts']);
        const dev = result.content_scripts?.[1];
        expect(dev).toMatchObject({
            matches: ['<all_urls>'],
            js: [DEV_RELOAD_CONTENT_ENTRY],
            run_at: 'document_start',
            all_frames: false,
        });
        expect(hasDevReloadContentScript(result)).toBe(true);
    });

    it('重复注入不会出现两条（构建脚本多次读取 manifest 也安全）', () => {
        const once = applyDevReloadContentScript(baseline(), { enabled: true });
        const twice = applyDevReloadContentScript(once, { enabled: true });
        expect(twice.content_scripts).toHaveLength(2);
        expect(twice).toBe(once);
    });

    it('源清单没有 content_scripts 时也能注入', () => {
        const result = applyDevReloadContentScript({ manifest_version: 3 }, { enabled: true });
        expect(result.content_scripts).toHaveLength(1);
    });

    it('不修改传入对象（避免污染别处引用到的 manifest）', () => {
        const manifest = baseline();
        applyDevReloadContentScript(manifest, { enabled: true });
        expect(manifest.content_scripts).toHaveLength(1);
    });

    it('注入条目的 token 不落在 manifest 里（口令只在构建期灌进脚本）', () => {
        const entry = createDevReloadContentScript();
        expect(JSON.stringify(entry)).not.toContain('token');
    });
});

describe('仓库提交的正式清单', () => {
    it('apps/extension/src/manifest.json 不含远程重载通道', () => {
        expect(hasDevReloadContentScript(sourceManifest as unknown as Record<string, unknown>)).toBe(false);
        const jsEntries = (sourceManifest.content_scripts ?? []).flatMap((entry) => entry.js ?? []);
        expect(jsEntries).not.toContain(DEV_RELOAD_CONTENT_ENTRY);
    });
});