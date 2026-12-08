/**
 * @file dataSyncCollectionEmptyGuard.test.ts
 * @description 收藏整替的空结果保护：读到 0 条又拿不出"账号确实没有"的证据时，本机一条都不许删
 * @module tests/extension
 *
 * 立约原因（12-08）：`replaceCollectionListRecords` 是整替语义 —— 新结果里没有的本机存量一律
 * `DB:LISTS_DELETE`（`api.ts:2052-2070`，`features/collectionMirror/collectionMirrorReconcile.ts:113-117`
 * 注释里写的就是"保持现有整替语义"）。四个调用方（系列 / 番号 / 片商 / 導演）各抓最多 50 页，
 * 首页解析不出条目就带着空数组走到这里。旧代码里"账号里真的没有"和"改版 / 被挡 / 登录掉了
 * 导致一条都没解析出来"是同一个值（空数组），后者会把本机这一型收藏整型抹掉。
 * 同一条链的真机事故：`.trellis/tasks/archive/2026-10/10-06-mk-dir-sync-pagination/STATUS.md`
 * 「修后真机 v10：makers reqs=1 / 共 0 个 → DB 清零」。
 *
 * 本文件锁四件事：
 * 1. 空态证据只认页面正面写着的形状（容器在 + 容器里有盒 + 盒里那句"没有内容" + 一条实体都读不出），
 *    容器不见了 / 容器空壳 / 链接换了写法 / 人机验证页 —— 一律算"没证据"；
 * 2. 整替那头：0 条 + 有证据 → 照旧清空；0 条 + 无证据 → 一条都不删，并交回那句给人看的话；
 *    非 0 条 → 与证据无关，照旧整替（既有语义一字不动）；
 * 3. 链头上：四个 syncer 在无证据的 0 条面前都必须报"没跑成"、把原因带上、且一个删除都不发；
 * 4. 清单那条链（`syncUserLists` 级联 `viewedRecords`）不在这次保护范围内：它的删除前有一道用户确认，
 *    这里把它现有行为钉住，防止后来人顺手把级联一起改掉。
 *
 * 页面形状取自 10-06 真机侦察（recon2-results.json），夹具是假页面，不发任何真实请求。
 */
import { describe, expect, it, vi } from 'vitest';
import { ApiClient } from '../../apps/extension/src/dashboard/dataSync/api';

// ---------------------------------------------------------------------------
// 夹具：真机锁定的四种页面形状
// ---------------------------------------------------------------------------

/** 顶部导航骨架：真机上恒有，且带 /makers/ 的 ID 段（整页回退会被它骗） */
const NAV_SKELETON = `
  <nav class="navbar">
    <a href="/makers/uncensored" title="無碼">無碼</a>
    <a href="/makers/N73g?f=download">麻豆傳媒映畫</a>
  </nav>`;

/** 收藏页外壳：sectionId 决定是哪一型（#makers / #directors / #series / #codes） */
const collectionPage = (sectionId: string, inner: string): string => `
  <html><head><title>JavDB 成人影片數據庫</title></head><body>
  ${NAV_SKELETON}
  <section class="section"><div class="container"><div class="columns user-container">
    <div class="column is-10"><div class="section-container" id="${sectionId}">${inner}</div></div>
  </div></div></section>
  </body></html>`;

/** 真机空态：容器里只有一枚「暫無內容」盒，盒里没有实体链接 */
const EMPTY_BOX = `<div class="box"><a href="/login">暫無內容</a></div>`;

/** 真实条目盒（片商） */
const MAKER_BOX = `<div class="box" id="makers-AEO"><strong>某片商</strong><a href="/makers/AEO"><span>9</span></a></div>`;

/** 结构漂移：容器与盒都在，但条目既没有认得的 id 前缀、链接也换了写法 → 一条实体都读不出，页面也没说"没有内容" */
const DRIFT_BOX = `<div class="box"><strong>某片商</strong><a href="/maker-detail/AEO"><span>9</span></a></div>`;

/** 人机验证页（形状按 isCloudflareChallenge 的判据拼：验证字样 + 挑战标记，且没有正常内容标记） */
const CHALLENGE_PAGE = `
  <html><head><title>Security Verification</title></head><body>
  <p>Please complete the security check to access this site.</p><script>window.cf_chl_opt = {};</script>
  <div class="section-container" id="makers">${EMPTY_BOX}</div>
  </body></html>`;

type GuardClient = {
    isEmptyCollectionConfirmedByPage(html: string, mode: 'series' | 'labels' | 'makers' | 'directors'): boolean;
    replaceCollectionListRecords(
        type: string,
        records: unknown[],
        emptyConfirmed: boolean,
    ): Promise<{ applied: boolean; guardText: string }>;
    syncUserLists(userProfile: unknown, config: unknown, onProgress?: (p: unknown) => void, abortSignal?: AbortSignal): Promise<unknown>;
    [key: string]: any;
};

/** 清单同步删除前那枚确认框：这里一律点"确认"，让既有的级联流程走到底 */
vi.mock('../../apps/extension/src/dashboard/components/confirmModal', () => ({
    showConfirm: async () => true,
}));

function asGuardClient(): GuardClient {
    return new ApiClient() as unknown as GuardClient;
}

/** 记录所有 DB 消息；"取存量"两种读法都返回给定的本机内容，写类消息只记不拦 */
function stubDb(client: GuardClient, existing: Array<Record<string, unknown>> = []) {
    const calls: Array<{ type: string; payload: any }> = [];
    client.sendDbMessage = async (type: string, payload: any) => {
        calls.push({ type, payload });
        if (type === 'DB:LISTS_GET_ALL' || type === 'DB:LISTS_GET_ALL_NORMALIZED') {
            return { success: true, records: existing };
        }
        return { success: true, records: [] };
    };
    return calls;
}

// ---------------------------------------------------------------------------
// 1. 空态证据只认页面正面写着的形状
// ---------------------------------------------------------------------------

describe('收藏空态证据判定（12-08 空结果保护）', () => {
    it('容器在、盒里正面写着「暫無內容」、一条实体都读不出 → 算证据', () => {
        expect(asGuardClient().isEmptyCollectionConfirmedByPage(collectionPage('makers', EMPTY_BOX), 'makers')).toBe(true);
    });

    it('容器整个不见了（改版 / 被踢回登录页）→ 不算证据', () => {
        const html = `<html><body>${NAV_SKELETON}<main class="column">登录页</main></body></html>`;
        expect(asGuardClient().isEmptyCollectionConfirmedByPage(html, 'makers')).toBe(false);
    });

    it('容器在但里面连一枚 .box 都没有 → 不算证据', () => {
        expect(asGuardClient().isEmptyCollectionConfirmedByPage(collectionPage('makers', ''), 'makers')).toBe(false);
    });

    it('容器和盒都在、但条目链接换了写法且页面没写"没有内容" → 不算证据（这正是会误清空的形状）', () => {
        expect(asGuardClient().isEmptyCollectionConfirmedByPage(collectionPage('makers', DRIFT_BOX), 'makers')).toBe(false);
    });

    it('人机验证页哪怕带着空态盒 → 不算证据', () => {
        expect(asGuardClient().isEmptyCollectionConfirmedByPage(CHALLENGE_PAGE, 'makers')).toBe(false);
    });

    it('容器里有真实条目 → 不算空态证据', () => {
        expect(asGuardClient().isEmptyCollectionConfirmedByPage(collectionPage('makers', MAKER_BOX), 'makers')).toBe(false);
    });

    it('四型各认自己的容器（#series / #codes / #makers / #directors）', () => {
        const client = asGuardClient();
        expect(client.isEmptyCollectionConfirmedByPage(collectionPage('series', EMPTY_BOX), 'series')).toBe(true);
        expect(client.isEmptyCollectionConfirmedByPage(collectionPage('codes', EMPTY_BOX), 'labels')).toBe(true);
        expect(client.isEmptyCollectionConfirmedByPage(collectionPage('makers', EMPTY_BOX), 'makers')).toBe(true);
        expect(client.isEmptyCollectionConfirmedByPage(collectionPage('directors', EMPTY_BOX), 'directors')).toBe(true);
        // 认错容器不算证据：番号页不能拿片商容器的空态当自己的证据
        expect(client.isEmptyCollectionConfirmedByPage(collectionPage('makers', EMPTY_BOX), 'codes' as never)).toBe(false);
        expect(client.isEmptyCollectionConfirmedByPage(collectionPage('codes', EMPTY_BOX), 'series')).toBe(false);
    });
});

// ---------------------------------------------------------------------------
// 2. 整替那头：空结果保护 + 既有语义
// ---------------------------------------------------------------------------

describe('收藏整替的空结果保护（replaceCollectionListRecords）', () => {
    const localMaker = { id: 'maker:OLD1', type: 'maker', externalId: 'OLD1', name: '本机原有片商', source: 'javdb' };

    it('0 条 + 有证据 → 照旧整替清空，本机存量被删掉', async () => {
        const client = asGuardClient();
        const calls = stubDb(client, [localMaker]);
        const outcome = await client.replaceCollectionListRecords('maker', [], true);
        expect(outcome.applied).toBe(true);
        expect(calls.filter(c => c.type === 'DB:LISTS_DELETE').map(c => c.payload.id)).toEqual(['maker:OLD1']);
        expect(calls.some(c => c.type === 'DB:LISTS_BULK_PUT')).toBe(false);
    });

    it('0 条 + 无证据 → 一条都不删，并交回一句给人看的话', async () => {
        const client = asGuardClient();
        const calls = stubDb(client, [localMaker]);
        const outcome = await client.replaceCollectionListRecords('maker', [], false);
        expect(outcome.applied).toBe(false);
        expect(calls.some(c => c.type === 'DB:LISTS_DELETE')).toBe(false);
        expect(calls.some(c => c.type === 'DB:LISTS_BULK_PUT')).toBe(false);
        expect(outcome.guardText).toBe('一个片商收藏都没读到，又不能确定账号里真的没有，本机已有的收藏没有动');
        // 那句话不许带内部叫法（同步记录那一格是直接端出去给用户看的）
        expect(outcome.guardText).not.toMatch(/DB|LISTS|幂等|落库|整替|游标|实体/);
        // 也短到那一格装得下整句（syncHistoryModel.ts 的 REASON_LIMIT = 40，超出只进悬浮说明）
        expect(Array.from(outcome.guardText).length).toBeLessThanOrEqual(40);
    });

    it('非 0 条 → 与证据无关，照旧整替（既有语义一字不动：不在新结果里的删，新结果写回）', async () => {
        const client = asGuardClient();
        const calls = stubDb(client, [localMaker]);
        const fresh = { id: 'maker:AEO', type: 'maker', externalId: 'AEO', name: '某片商', source: 'javdb' };
        const outcome = await client.replaceCollectionListRecords('maker', [fresh], false);
        expect(outcome.applied).toBe(true);
        expect(calls.filter(c => c.type === 'DB:LISTS_DELETE').map(c => c.payload.id)).toEqual(['maker:OLD1']);
        const put = calls.find(c => c.type === 'DB:LISTS_BULK_PUT');
        expect(put?.payload.records.map((r: any) => r.id)).toEqual(['maker:AEO']);
    });
});

// ---------------------------------------------------------------------------
// 3. 链头上：四个 syncer 在无证据的 0 条面前一律不许清空
// ---------------------------------------------------------------------------

const CHAIN_CASES: Array<{ method: string; type: string; sectionId: string; noun: string }> = [
    { method: 'syncUserSeries', type: 'series', sectionId: 'series', noun: '系列' },
    { method: 'syncUserLabels', type: 'label', sectionId: 'codes', noun: '番号' },
    { method: 'syncUserMakers', type: 'maker', sectionId: 'makers', noun: '片商' },
    { method: 'syncUserDirectors', type: 'director', sectionId: 'directors', noun: '導演' },
];

/** 装好抓取与 DB 替身的客户端；本机存量固定一条 */
function chainClient(pages: Record<number, string>, existing: Array<Record<string, unknown>>) {
    const client = asGuardClient();
    const fetched: number[] = [];
    client.fetchWithRetry = async (url: string) => {
        const page = Number((url.match(/[?&]page=(\d+)/) || [])[1] ?? '1');
        fetched.push(page);
        return { ok: true, status: 200, text: async () => pages[page] ?? '' } as Response;
    };
    client.delay = async () => {};
    const calls = stubDb(client, existing);
    return { client, calls, fetched };
}

describe('四个收藏 syncer 的整替入口（12-08）', () => {
    for (const item of CHAIN_CASES) {
        it(`${item.noun}：首页 0 条且没有空态证据 → 没跑成、带上原因、一个删除都不发`, async () => {
            const local = { id: `${item.type}:OLD1`, type: item.type, externalId: 'OLD1', name: `本机原有${item.noun}`, source: 'javdb' };
            const { client, calls, fetched } = chainClient({ 1: collectionPage(item.sectionId, DRIFT_BOX) }, [local]);
            const response: any = await client[item.method]({ username: 't', isLoggedIn: true });
            expect(response.success).toBe(false);
            expect(response.message).toBe(`一个${item.noun}收藏都没读到，又不能确定账号里真的没有，本机已有的收藏没有动`);
            expect(response.syncedCount).toBe(0);
            expect(fetched).toEqual([1]);
            // 本机这一型必须一条都没动
            expect(calls.some(c => c.type === 'DB:LISTS_DELETE')).toBe(false);
            expect(calls.some(c => c.type === 'DB:LISTS_BULK_PUT')).toBe(false);
        });
    }

    it('片商：首页 0 条且页面正面写着空态 → 照旧整替，本机存量清掉，仍报跑完', async () => {
        const local = { id: 'maker:OLD1', type: 'maker', externalId: 'OLD1', name: '本机原有片商', source: 'javdb' };
        const { client, calls } = chainClient({ 1: collectionPage('makers', EMPTY_BOX) }, [local]);
        const response: any = await client.syncUserMakers({ username: 't', isLoggedIn: true });
        expect(response.success).toBe(true);
        expect(response.message).toBe('片商同步完成：共 0 个');
        expect(calls.filter(c => c.type === 'DB:LISTS_DELETE').map(c => c.payload.id)).toEqual(['maker:OLD1']);
    });

    it('片商：首页读到条目 → 证据一律不用查，照旧整替（与保护之前逐字相同）', async () => {
        const local = { id: 'maker:OLD1', type: 'maker', externalId: 'OLD1', name: '本机原有片商', source: 'javdb' };
        const { client, calls, fetched } = chainClient({ 1: collectionPage('makers', MAKER_BOX), 2: collectionPage('makers', EMPTY_BOX) }, [local]);
        const response: any = await client.syncUserMakers({ username: 't', isLoggedIn: true });
        expect(response.success).toBe(true);
        expect(response.syncedCount).toBe(1);
        expect(fetched).toEqual([1, 2]);
        expect(calls.filter(c => c.type === 'DB:LISTS_DELETE').map(c => c.payload.id)).toEqual(['maker:OLD1']);
        const put = calls.find(c => c.type === 'DB:LISTS_BULK_PUT');
        expect(put?.payload.records.map((r: any) => r.id)).toEqual(['maker:AEO']);
    });
});

// ---------------------------------------------------------------------------
// 4. 清单那条链的级联不在本次保护范围内：把现有行为钉住
// ---------------------------------------------------------------------------

describe('清单同步的 viewedRecords 级联（行为不变锁）', () => {
    it('账号里读到 0 个清单且用户确认删除 → 级联清引用 + 删清单，一处不少（保护不插手这条链）', async () => {
        const localLists = [
            { id: 'aaa111', type: 'favorite', source: 'javdb', name: '收藏的清单一', moviesCount: 3 },
            { id: 'bbb222', type: 'mine', source: 'javdb', name: '我的清单二', moviesCount: 0 },
        ];
        const client = asGuardClient();
        client.isIDBMigrated = async () => true;
        client.fetchWithRetry = async () => ({
            ok: true,
            status: 200,
            text: async () => '<html><body><ul id="lists"></ul></body></html>',
        }) as Response;
        client.delay = async () => {};
        const calls: Array<{ type: string; payload: any }> = [];
        client.sendDbMessage = async (type: string, payload: any) => {
            calls.push({ type, payload });
            if (type === 'DB:LISTS_GET_ALL_NORMALIZED') return { success: true, records: localLists };
            return { success: true, records: [] };
        };

        const response: any = await client.syncUserLists(
            { username: 't', isLoggedIn: true },
            { mode: 'full', resumeFromProgress: false },
        );

        // 级联：每个要删的清单先清影片引用，再删清单本身，顺序与条数都不许变
        const cascade = calls.filter(c => c.type === 'DB:VIEWED_BULK_PATCH_LIST');
        expect(cascade.map(c => c.payload.listId)).toEqual(['aaa111', 'bbb222']);
        expect(cascade.every(c => c.payload.videoIds === 'all' && c.payload.action === 'remove')).toBe(true);
        const order = calls.filter(c => c.type === 'DB:VIEWED_BULK_PATCH_LIST' || c.type === 'DB:LISTS_DELETE').map(c => c.type);
        expect(order).toEqual(['DB:VIEWED_BULK_PATCH_LIST', 'DB:LISTS_DELETE', 'DB:VIEWED_BULK_PATCH_LIST', 'DB:LISTS_DELETE']);
        expect(response.message).toBe('没有找到任何清单');
        // 这条链不经过收藏整替的保护
        expect(calls.some(c => c.type === 'DB:LISTS_GET_ALL')).toBe(false);
    });
});
