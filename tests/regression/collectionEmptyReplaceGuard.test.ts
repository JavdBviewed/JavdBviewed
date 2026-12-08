/**
 * @file collectionEmptyReplaceGuard.test.ts
 * @description 收藏整替的空结果保护不能被删掉、也不能被改成"永远不清空"或"只增不删"——源码级回归锁
 * @module tests/regression
 *
 * 立约原因（12-08）：这道保护写在唯一那个会删本机收藏的出口上
 * （`replaceCollectionListRecords`：新结果里没有的存量一律 `DB:LISTS_DELETE`）。
 * 行为用例（`tests/extension/dataSyncCollectionEmptyGuard.test.ts`）已经能拦住
 * "把保护删掉"和"把保护改成永远不清空"这两种翻车，但拦不住这三类静默绕开：
 *  - 调用方把证据参数丢掉 / 传一个常量 true（保护还在，只是没人再走得到它）；
 *  - 把保护挪到删除动作之后（形还在，数据已经删完了）；
 *  - 顺手把"整替"改成"只增不删"来"根治"误删（改了既有语义，账号里删掉的收藏再也同步不下来）。
 * 所以这里按源码文本再钉一层，位置与形状都钉。
 *
 * 拦不住什么：把整条收藏同步删掉（那是内容取舍）；把判据从"页面正面写着空态"换成同样只读的
 * 别的形状（那属语义讨论，须连行为用例一起改，走 review）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();
const API_SOURCE = 'apps/extension/src/dashboard/dataSync/api.ts';
const MANAGER_FILES = [
    'apps/extension/src/dashboard/dataSync/syncers/seriesSync.ts',
    'apps/extension/src/dashboard/dataSync/syncers/labelsSync.ts',
    'apps/extension/src/dashboard/dataSync/syncers/makersSync.ts',
    'apps/extension/src/dashboard/dataSync/syncers/directorsSync.ts',
];

function readSource(relativePath: string): string {
    return fs.readFileSync(path.resolve(root, relativePath), 'utf8');
}

/** 抠出一个方法体：从签名行起，按大括号配对找到结尾。 */
function extractMethodBody(source: string, signature: string): string {
    const start = source.indexOf(signature);
    expect(start, `源码里找不到 ${signature}`).toBeGreaterThan(-1);
    let depth = 0;
    let begun = false;
    for (let i = source.indexOf('{', start); i < source.length; i++) {
        const ch = source[i];
        if (ch === '{') { depth++; begun = true; }
        if (ch === '}') { depth--; }
        if (begun && depth === 0) return source.slice(start, i + 1);
    }
    return source.slice(start);
}

describe('收藏整替空结果保护 · 源码级回归锁', () => {
    const api = readSource(API_SOURCE);
    const replaceBody = extractMethodBody(api, 'private async replaceCollectionListRecords(');
    const evidenceBody = extractMethodBody(api, 'private isEmptyCollectionConfirmedByPage(');

    it('保护必须挡在删除之前：先判空结果，再进对账与 DB:LISTS_DELETE', () => {
        const guardAt = replaceBody.search(/if\s*\(\s*normalizedRecords\.length\s*===\s*0\s*&&\s*!emptyConfirmed\s*\)/);
        expect(guardAt, '整替里没有"0 条 + 无证据就不动"这道判断了').toBeGreaterThan(-1);
        const deleteAt = replaceBody.indexOf('DB:LISTS_DELETE');
        expect(deleteAt).toBeGreaterThan(-1);
        expect(guardAt, '保护被挪到删除之后，等于没保护').toBeLessThan(deleteAt);
        expect(replaceBody.slice(guardAt, deleteAt)).toContain('applied: false');
    });

    it('保护只认"整替语义"这一件事：不许被顺手改成只增不删', () => {
        // 整替的删除回路还在（对账算出的 deleteIds 逐个删），只是 0 条时不进来
        expect(replaceBody).toMatch(/for\s*\(\s*const id of deleteIds\s*\)/);
        expect(replaceBody).toContain('reconcileCollectionListRecords(');
    });

    it('四个调用方都必须交两份证据，不许退回少参调用或写死常量', () => {
        // 12-08 改前这一条只认三个参数（type, records, emptyConfirmed），正则写的是 `,\s*emptyConfirmed$`。
        // 当天取证又挖出第二种谎：容器缺失时整页锚点回退会读来非 0 的骨架垃圾，条数不是 0，
        // 原来那道 `length === 0 && !emptyConfirmed` 根本不会触发（合成漂移页实测：删 2 条真收藏、
        // 写进 2 条骨架、还报「同步完成：共 2 个」）。所以每个调用方现在必须**同时**交出
        // 空态证据与出处标记——判据比改前更严，不是更松。
        const calls = Array.from(api.matchAll(/this\.replaceCollectionListRecords\(([^)]*)\)/g), m => m[1].replace(/\s+/g, ' '));
        expect(calls.length, '调用点数量变了（应为系列 / 番号 / 片商 / 導演四处）').toBe(4);
        for (const call of calls) {
            expect(call, `整替调用没把两份证据都交出来：${call}`).toMatch(/,\s*emptyConfirmed,\s*fallbackUsed$/);
        }
        // 证据只在首页解析为空时取，且必须来自页面判定，不许有人写死 true
        const evidenceAssigns = Array.from(api.matchAll(/emptyConfirmed = this\.isEmptyCollectionConfirmedByPage\(html, '(\w+)'\)/g), m => m[1]);
        expect(evidenceAssigns.sort()).toEqual(['directors', 'labels', 'makers', 'series']);
        expect(api.match(/emptyConfirmed\s*=\s*true/g), '不许把空态证据写死成 true').toBeNull();
        // 出处标记同理：只能由解析器逐页给，调用方不许裸写 true 把它变成常量
        expect(api.match(/^\s*fallbackUsed\s*=\s*true;\s*$/gm), '不许把回退标记裸写成 true（只能挂在解析器的判定下）').toBeNull();
        expect(api.match(/if\s*\(read\.viaFallback\)\s*fallbackUsed = true;/g)?.length,
            '出处标记必须逐页从解析器读出来（应为四处）').toBe(4);
    });

    it('判据只读页面：不许为它新增存储键、开关，也不许让它写任何东西', () => {
        for (const forbidden of ['setValue(', 'STORAGE_KEYS.', 'getSettings(', 'sendDbMessage(', 'DB:']) {
            expect(evidenceBody, `空态判据里出现了 ${forbidden}，它已经不只是"读页面"`).not.toContain(forbidden);
        }
        expect(evidenceBody).toContain('COLLECTION_SECTION_IDS[mode]');
        expect(evidenceBody).toContain('COLLECTION_EMPTY_MARKERS');
    });

    it('四个管理器不许再把结果写死成成功（保护那句人话要能原样传到界面）', () => {
        for (const file of MANAGER_FILES) {
            const src = readSource(file);
            expect(src, `${file} 没有再看内核的成功标志`).toContain('syncResponse.success !== false');
            expect(src, `${file} 还在无条件喊同步完成`).not.toMatch(/result = \{\s*\n\s*success: true,/);
            expect(src, `${file} 没跑成时仍把进度记成完成`).toContain("stage: completed ? 'complete' : 'error'");
        }
    });

    it('给用户的那句话不许带内部叫法（同步记录那一格是直接端出去的）', () => {
        const text = extractMethodBody(api, 'function collectionEmptyGuardText(');
        expect(text).toContain('COLLECTION_TYPE_NAMES[type]');
        for (const jargon of ['整替', '落库', '幂等', '墓碑', '游标', 'DB:', 'LISTS']) {
            expect(text, `那句人话里混进了 ${jargon}`).not.toContain(jargon);
        }
    });
});
