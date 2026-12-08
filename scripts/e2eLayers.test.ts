/**
 * @file e2eLayers.test.ts
 * @description 真浏览器用例分层判定与名单自校验的单元测试。
 *   锁两件事：前置门判定不会把合成用例误判成真站层（反之亦然）；
 *   仓库当前的分层名单与 tests/extension-e2e 下的 spec 一致（新 spec 漏登记会在这里红）。
 * @module scripts
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { classifySource, defaultGateRules, detectGates, extractFixmeTitles, validateLayers } from './e2eLayers';

describe('e2eLayers 前置门判定', () => {
  const rules = defaultGateRules();

  it('合成夹具用例（route 拦截 + 假站点）判成合成层', () => {
    const source = [
      "const HOST = 'https://www.javbus.com';",
      'await context.route(/^https?:\\/\\//, (route) => route.fulfill({ body: html }));',
      "test('keeps native actions intact', async () => {});",
    ].join('\n');
    expect(detectGates(source, rules)).toEqual([]);
    expect(classifySource(source, rules).layer).toBe('synthetic');
  });

  it('读外部前置门的用例判成真站层，并记录命中的门', () => {
    const source = [
      "const cloudBaseUrl = process.env.CLOUD_E2E_BASE_URL?.trim();",
      "test.skip(!cloudBaseUrl, '需要 CLOUD_E2E_BASE_URL');",
    ].join('\n');
    expect(detectGates(source, rules)).toEqual(['cloud-e2e']);
    expect(classifySource(source, rules)).toMatchObject({ layer: 'live' });
  });

  it('javdb 真站抓取与真站页面都算真站门', () => {
    const source = [
      "const JAVDB_E2E_HOST = 'https://javdb570.com';",
      'const listHtml = await siteFetchText(`${JAVDB_E2E_HOST}/?vst=1`);',
    ].join('\n');
    expect(detectGates(source, rules)).toEqual(['javdb-live-fetch', 'javdb-live-host']);
  });

  it('只是把 javdb 域名写进 fixture 路由表，不算真站门', () => {
    const source = [
      "const alternatives = [{ url: 'https://javdb570.com', enabled: true }];",
      'await context.route(/^https?:\\/\\//, (route) => route.abort());',
    ].join('\n');
    expect(detectGates(source, rules)).toEqual([]);
  });

  it('抽得出 test.fixme 的标题', () => {
    const source = "test.fixme('mixed batch: 115 ok + Emby failed → 失败原因可见且持久化', async () => {});";
    expect(extractFixmeTitles(source)).toEqual(['mixed batch: 115 ok + Emby failed → 失败原因可见且持久化']);
  });
});

describe('e2eLayers 名单自校验', () => {
  it('仓库当前名单覆盖了全部 spec，且与源码前置门一致', () => {
    const result = validateLayers();
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.synthetic.length).toBeGreaterThan(0);
    expect(result.live.length).toBeGreaterThan(0);
  });

  it('新 spec 没登记就报错', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-layers-'));
    try {
      fs.mkdirSync(path.join(root, 'tests/extension-e2e'), { recursive: true });
      fs.cpSync(path.join(process.cwd(), 'tests/extension-e2e/layers.json'), path.join(root, 'tests/extension-e2e/layers.json'));
      const specDir = path.join(root, 'tests/extension-e2e');
      fs.writeFileSync(path.join(specDir, 'syntheticOne.spec.ts'), "test('合成用例', async () => {});\n");
      fs.writeFileSync(path.join(specDir, 'newOne.spec.ts'), "test('没人管的用例', async () => {});\n");
      const manifest = JSON.parse(fs.readFileSync(path.join(specDir, 'layers.json'), 'utf8')) as {
        files: Record<string, unknown>;
        overrides: unknown[];
        knownDisabled: unknown[];
      };
      manifest.files = { 'syntheticOne.spec.ts': { layer: 'synthetic', why: '无外部前置门' } };
      manifest.overrides = [];
      manifest.knownDisabled = [];
      fs.writeFileSync(path.join(specDir, 'layers.json'), JSON.stringify(manifest));
      const result = validateLayers(root);
      expect(result.ok).toBe(false);
      expect(result.errors.join('\n')).toContain('newOne.spec.ts：没有分层登记');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});