/**
 * @file hiddenNavPagesAreFrozen.test.ts
 * @description 锁住一件事：已整页删除的「来源资料」不得被建回来
 * @module tests/regression
 *
 * 改约原因（12-07 用户拍板"砍了吧"）：这页 12-06 先按"撤下入口、不删页"处理，
 * 结果是一个**没人导航得到、但代码还在跑**的影子界面 —— 正是本仓已经查到过的那类事故
 * （「媒体影片资料同步」面板因改版删了宿主节点而整块消失、同步结果条因节点 id 丢失而空转约十五个月，
 * 两次都是"代码在跑、界面没人看得见"）。12-07 三段功能都搬进可见页面之后，整页删掉，
 * 本锁的立场跟着从"不许再长大"换成"不许再被建回来"。
 *
 * 现在钉四件事：
 * 1. `apps/extension/src/apps/dashboard/pages/sources/` 这个目录不许再现（含任何文件）；
 * 2. 导航模型里不许再出现 `tab-sources` 这一项，也不许出现新的 `hidden` 撤下列表项；
 * 3. 除 `navModel.ts` 的旧地址转发表以外，源码里不许再出现 `#tab-sources` 字面量
 *    —— 转发表是这页删掉后唯一"认识"旧地址的地方，别处再写一个就说明有人绕过转发；
 * 4. 撤下入口这种"页面还在、菜单里没有"的状态在本仓不再被允许：一旦有导航条目被标 hidden，
 *    必须同时在这里写明为什么还不能整页删，否则本文件红。
 *
 * 判定是源码文本级的，因此拦得住：把目录或某个组件文件重新加回来、在 navModel 里重新登记
 * `tab-sources`、在新页面上硬写一个 `#tab-sources` 链接；
 * 拦不住：运行时用字符串拼出 `'#tab-' + name` 这类动态地址（要靠用例评审）、
 * 测试文件里写的旧地址字面量（那是转发断言本体），
 * 以及在别处新建一个同样没人导航得到的界面（那是第 4 条在管，管的是标记而不是页面）。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();

const SOURCES_DIR = 'apps/extension/src/apps/dashboard/pages/sources';
const SOURCES_TAB_MODULE = 'apps/extension/src/dashboard/tabs/sources.ts';
const SOURCES_PARTIAL = 'apps/extension/src/dashboard/partials/tabs/sources.html';
const NAV_MODEL = 'apps/extension/src/dashboard/tabs/navModel.ts';

/** 允许出现 `#tab-sources` / `tab-sources` 字面量的文件：只有旧地址转发表自己。 */
const FORWARDING_ALLOWLIST = [NAV_MODEL, 'apps/extension/src/shared/utils/siteListNavigation.ts'];

function readSource(relativePath: string): string {
  return readFileSync(path.resolve(ROOT, relativePath), 'utf8');
}

/** 扫源码树，返回硬写了旧地址却不在转发表里的文件。 */
function filesMentioningLegacySourcesAddress(): string[] {
  const hits: string[] = [];
  const roots = ['apps/extension/src', 'packages'];
  const walk = (dir: string): void => {
    const absolute = path.resolve(ROOT, dir);
    if (!existsSync(absolute)) return;
    for (const entry of readdirSync(absolute)) {
      const full = path.join(absolute, entry);
      const relative = path.relative(ROOT, full);
      if (entry === 'node_modules' || entry === 'dist' || entry === 'dist-zip') continue;
      if (statSync(full).isDirectory()) { walk(relative); continue; }
      if (!/\.(ts|tsx|js|cjs|mjs|html)$/.test(entry)) continue;
      // 测试文件里的旧地址字面量是被断言的对象（转发用例就得写它），不算接线；
      // 这一条拦不住"在测试里给产品代码铺一条回旧页的路"，那种要靠用例评审。
      if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(entry)) continue;
      if (FORWARDING_ALLOWLIST.includes(relative)) continue;
      const text = readFileSync(full, 'utf8');
      if (/#tab-sources|['"]tab-sources['"]/.test(text)) hits.push(relative);
    }
  };
  for (const root of roots) walk(root);
  return hits.sort();
}

describe('已删除的来源资料页不许被建回来', () => {
  it('来源资料页目录不再存在（加回任何一个组件都红）', () => {
    expect(existsSync(path.resolve(ROOT, SOURCES_DIR)), `${SOURCES_DIR}/ 已随页删除，不许再现`).toBe(false);
  });

  it('该页的标签页模块与界面分段都不许回来', () => {
    expect(existsSync(path.resolve(ROOT, SOURCES_TAB_MODULE)), `${SOURCES_TAB_MODULE} 不许回来`).toBe(false);
    expect(existsSync(path.resolve(ROOT, SOURCES_PARTIAL)), `${SOURCES_PARTIAL} 不许回来`).toBe(false);
  });

  it('导航模型里没有 tab-sources 这一项（重新登记就红）', () => {
    const navSource = readSource(NAV_MODEL);
    expect(navSource).not.toMatch(/tabId:\s*'tab-sources'/);
    expect(navSource).not.toMatch(/\{\s*id:\s*'sources'/);
  });

  it('除旧地址转发表外，源码里不许再硬写 #tab-sources', () => {
    expect(filesMentioningLegacySourcesAddress(), '这些文件又写了旧地址：旧地址只能由 navModel 的转发表处理').toEqual([]);
  });

  it('本仓不再允许"页面还在、菜单里没有"的撤下状态', () => {
    const navSource = readSource(NAV_MODEL);
    const hiddenIds = [...navSource.matchAll(/\{\s*id:\s*'([^']+)'[^}]*?hidden:\s*true\s*\}/g)].map(match => match[1]);
    expect(hiddenIds, '要新撤一个导航条目，请先按文件头说明论证为什么不能整页删，并在这里逐条写明').toEqual([]);
  });
});
