/**
 * @file syncButtonLoadingStateRemoved.test.ts
 * @description 同步"跑中禁用按钮"这条死链已连根拔掉的锁：不许写回来，也不许拔完之后没人反馈
 * @module tests/regression
 *
 * 立约原因（12-08）：`SyncUI.setButtonLoadingState()` 按 `[data-sync-type="${type}"]` 找按钮加
 * loading / disabled，而全仓（模板、视图、脚本）早已没有任何 `data-sync-type` 元素 ——
 * 12-01 这一页改成按站点画卡（按钮是 `[data-sync-action]`）之后就没有了。
 * 于是同步跑起来时那枚"加载中 + 禁用"永远加不到任何东西上：代码在跑，界面没人看得见。
 *
 * 选"连调用点一起清掉"而不是"改指真实存在的按钮"，理由有两条，本文件把它们钉住：
 *  - 这一页的卡片每次同步结束都会整块重画 innerHTML，手工按上去的禁用态活不过一次重画；
 *  - 跑中反馈本来就不该压在按钮上：进度条（`showSyncProgress`）、结果条（`showSuccess` / `showError`）、
 *    同步记录（`run.finish`）三处都在，重复点另有"正在进行中"拦截挡着。
 *
 * 本文件锁四件事：
 * 1. 那两个死选择器字面量在 `apps/extension/src` 里彻底没了（拦：把 `data-sync-type` 写回来，
 *    或新加一套只有 JS 认、界面上看不见的按钮属性）；
 * 2. 三个只为它存在的名字（`setButtonLoadingState` / `setSyncMode` / `getCurrentSyncType`）不许复活，
 *    也不许留空壳（拦：方法留着、调用点删一半，等于下一个改版的人再踩一次）；
 * 3. 清掉之后同步这一头的三处反馈一处不少：进度条开与关、结果条成与败、同步记录落账（拦：反馈空档）；
 * 4. 重复点仍有拦截：进行中判断 + 那句人话都在（拦：把唯一的双击保护一起删掉）。
 *
 * 判定是源码文本级的：功能本身（进度条真在动、记录真在写）由 `tests/extension-e2e/siteSyncRowHonesty.spec.ts`
 * 在真浏览器里看，这里只保证这几种真实翻车写法写不出来。
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();
const SRC_DIR = 'apps/extension/src';
const LIFECYCLE_SOURCE = 'apps/extension/src/dashboard/dataSync/index.ts';
const UI_SOURCE = 'apps/extension/src/dashboard/dataSync/ui.ts';

function readSource(relativePath: string): string {
    return fs.readFileSync(path.resolve(root, relativePath), 'utf8');
}

/** 递归收集扩展源码（含 html 模板），只看在浏览器里真会跑到的那批文件。 */
function sourceFiles(dir: string, acc: string[] = []): string[] {
    for (const entry of fs.readdirSync(path.resolve(root, dir), { withFileTypes: true })) {
        const rel = path.posix.join(dir, entry.name);
        if (entry.isDirectory()) {
            sourceFiles(rel, acc);
        } else if (/\.(ts|tsx|html)$/.test(entry.name)) {
            acc.push(rel);
        }
    }
    return acc;
}

describe('同步跑中"禁用按钮"死链已拔掉 · 不许写回来也不许留反馈空档', () => {
    // 一次性读进来，后面几条都看这份
    const sources = new Map(sourceFiles(SRC_DIR).map(file => [file, readSource(file)]));

    it('全仓不再有 data-sync-type / data-sync-mode 选择器（界面上没有的元素，JS 不许再假装找得到）', () => {
        const hits = [...sources.entries()]
            .filter(([, src]) => src.includes('data-sync-type') || src.includes('data-sync-mode'))
            .map(([file]) => file);
        expect(hits, `这些文件还在找不存在的同步按钮：${hits.join(', ')}`).toEqual([]);
    });

    it('三个只为死选择器存在的名字不许复活，也不许在 ui.ts 里留空壳', () => {
        const ui = readSource(UI_SOURCE);
        for (const name of ['setButtonLoadingState', 'setSyncMode', 'getCurrentSyncType']) {
            expect(ui, `ui.ts 里又出现了 ${name}`).not.toContain(name);
            const callers = [...sources.entries()].filter(([, src]) => src.includes(name)).map(([file]) => file);
            expect(callers, `${name} 又被这些文件调用了：${callers.join(', ')}`).toEqual([]);
        }
    });

    it('清掉之后，同步这一头的三处反馈一处不少：进度条、结果条、同步记录', () => {
        const lifecycle = readSource(LIFECYCLE_SOURCE);
        expect(lifecycle).toContain('ui.showSyncProgress(true)');
        expect(lifecycle.match(/ui\.showSyncProgress\(false\)/g)?.length ?? 0, '进度条的关闭分支少了')
            .toBeGreaterThanOrEqual(4);
        expect(lifecycle.match(/ui\.showSuccess\(/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
        expect(lifecycle.match(/ui\.showError\(/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
        expect(lifecycle.match(/run\.finish\(/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
        // 结果条与进度条都接在 SyncUI 上（12-08 接活的那两处），不是只剩一句 toast
        expect(uiHasBanner()).toBe(true);
    });

    it('重复点仍然被挡住：进行中判断 + 那句人话都在', () => {
        const lifecycle = readSource(LIFECYCLE_SOURCE);
        expect(lifecycle).toContain('SyncManagerFactory.isSyncing(type)');
        expect(lifecycle, '那句"正在进行中"的提示不许一起删掉').toContain('同步正在进行中');
    });
});

/** 结果条那一头是否还挂在 SyncUI 上（成功 / 失败都写同一条）。 */
function uiHasBanner(): boolean {
    const ui = readSource(UI_SOURCE);
    return ui.includes('SYNC_RESULT_BANNER_ID') && ui.includes('ensureSyncResultText');
}
