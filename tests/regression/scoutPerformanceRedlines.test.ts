/**
 * @file scoutPerformanceRedlines.test.ts
 * @description scout 的接线与性能红线源码级锁定（12-11-scout-domain-adapt）：
 *   第 716 轮事故复盘定的四条红线（无 MutationObserver / BUS·DMM 域名门禁 / 4×800ms 轮询 /
 *   去重发送）必须原样留着；manifest 全站条目、后台路由与启动重注册一处都不能漏接。
 *   断言对象是去掉注释后的代码——注释里反复提到 MutationObserver，不剥注释会假通过。
 * @module tests/regression
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import manifest from '../../apps/extension/src/manifest.json';

const ROOT = path.resolve(__dirname, '../..');

/** 去掉行注释与块注释后再断言（注释里的名词不算实现）。 */
function codeOnly(relativePath: string): string {
  const source = readFileSync(path.join(ROOT, relativePath), 'utf8');
  let out = '';
  let inBlock = false;
  for (const line of source.split('\n')) {
    let code = '';
    let i = 0;
    while (i < line.length) {
      if (inBlock) {
        const end = line.indexOf('*/', i);
        if (end === -1) {
          i = line.length;
        } else {
          inBlock = false;
          i = end + 2;
        }
        continue;
      }
      if (line[i] === '/' && line[i + 1] === '*') {
        inBlock = true;
        i += 2;
        continue;
      }
      if (line[i] === '/' && line[i + 1] === '/') break;
      code += line[i];
      i += 1;
    }
    out += `${code}\n`;
  }
  return out;
}

describe('scout 性能红线四条', () => {
  const scout = codeOnly('apps/extension/src/content/scout.ts');

  it('① 不用 MutationObserver（横幅是服务端渲染的静态 DOM，轮询足够）', () => {
    expect(scout).not.toContain('MutationObserver');
    expect(scout).not.toContain('observe(');
  });

  it('② 只在 BUS/DMM 系站点扫描横幅（其它网站一次都不扫）', () => {
    expect(scout).toContain('/(?:bus|dmm)/.test(base)');
  });

  it('③ 只轮询 4 次 × 800ms（总 3.2 秒，天然有上限）', () => {
    expect(scout).toMatch(/tries\s*>=\s*4/);
    expect(scout).toContain('}, 800)');
  });

  it('④ 扫描结果去重发送（同一份名单只发一次）', () => {
    expect(scout).toContain('lastSent');
    expect(scout).toMatch(/if\s*\(key === lastSent\)\s*return/);
  });

  it('横幅发现放在静态早退之前（静态域名正是最常看到横幅的地方）', () => {
    const bannerIndex = scout.indexOf('scanBanner');
    const injectIndex = scout.indexOf('if (!shouldScoutInject');
    expect(bannerIndex).toBeGreaterThan(-1);
    expect(injectIndex).toBeGreaterThan(bannerIndex);
  });
});

describe('scout 接线', () => {
  it('manifest 有全站 document_start 条目，且主链仍在 content_scripts[0]', () => {
    const entries = manifest.content_scripts as Array<{ matches: string[]; js: string[]; run_at: string }>;
    expect(entries[0]?.js).toContain('content/index.ts');
    const scoutEntry = entries.find((entry) => entry.js.includes('content/scout.ts'));
    expect(scoutEntry).toMatchObject({
      matches: ['http://*/*', 'https://*/*'],
      run_at: 'document_start',
    });
  });

  it('miscMessageRouter 转发 JAVDB_SCOUT:INJECT / JAVDB_SCOUT:DOMAINS', () => {
    const router = codeOnly('apps/extension/src/apps/background/miscMessageRouter.ts');
    expect(router).toContain("from './scoutDomainRegister'");
    expect(router).toContain("case 'JAVDB_SCOUT:INJECT'");
    expect(router).toContain('handleScoutInject(message, sender, sendResponse)');
    expect(router).toContain("case 'JAVDB_SCOUT:DOMAINS'");
    expect(router).toContain('handleScoutDomains(message, sendResponse)');
  });

  it('线路只经 RouteManager 的写入口追加，不在 scout 里另开 settings 整块写', () => {
    const scoutBackground = codeOnly('apps/extension/src/apps/background/scoutDomainRegister.ts');
    expect(scoutBackground).toContain('RouteManager.getInstance().appendDiscoveredLine');
    expect(scoutBackground).not.toContain('chrome.storage.local.set({ settings');
    const routeManager = codeOnly('apps/extension/src/features/routeManagement/index.ts');
    expect(routeManager).toContain('async appendDiscoveredLine(');
  });

  it('启动处重注册已持久化域名（可被诊断档位跳过）', () => {
    const bootstrap = codeOnly('apps/extension/src/apps/background/bootstrap.ts');
    expect(bootstrap).toContain('registerScoutDomainsOnStartup');
    expect(bootstrap).toContain("shouldRunBootstrapStep('scout-domains')");
  });
});