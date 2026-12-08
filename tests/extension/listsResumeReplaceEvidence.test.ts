/**
 * @file listsResumeReplaceEvidence.test.ts
 * @description 行为锁：接着上次跑的这一趟若在首页读到 0 个清单，不许不经确认就删本机存量
 * @module tests/extension
 *
 * 立约原因（12-08 取证的第三件）：`syncUserLists` 的确认框条件是
 * `if (!_config.resumeFromProgress && (listsToAdd.length > 0 || listsToDelete.length > 0))`——
 * 「接着上次跑」被当成"用户上次已经点过确认"，于是这一趟**跳过确认框**。
 * 可它读到多少条是重新翻页面决定的：首页读到 0 条时，`listsToDelete` 会装下**全部**本机 JavDB 清单，
 * 然后一句人不知鬼不觉地把它们删掉，还顺手对每条发一次 `DB:VIEWED_BULK_PATCH_LIST`（videoIds:'all'）
 * 级联清掉影片上的清单引用。跑完返回 `success:true` +「没有找到任何清单」。
 * 页面改版、被挡、登录掉了任何一种情况，都够把用户攒的清单和它们的引用一次抹光。
 *
 * 12-08 已经给收藏那四型配了"证据不足不清空"（`isEmptyCollectionConfirmedByPage` +
 * `replaceCollectionListRecords`），这一支是同一族里唯一还漏着入口的一条。
 * 本锁复用**同一份**判据（`listsPageDeclaresEmpty` 与 `parseListsFromHTML` 共用一处空态标记），
 * 不另写第二套：首页真读到过清单 → 没出现的那才算被站点删掉；
 * 首页一条没读到 → 只有页面正面写着"就是没有清单"才允许删。
 *
 * 钉四件事：
 * 1. 接着上次跑 + 首页读到 0 条 + 没有空态证据 → 一条不删、引用一条不改、如实报没跑成（这条是主案）；
 * 2. 同样读到 0 条，但页面正面写着空态 → 确认过事实，允许删（不许把这条链锁死）；
 * 3. 非"接着上次跑" → 确认框照旧弹，用户点确认就按用户说的删（既有语义零改动）；
 * 4. 读到过清单时，没出现的那几条照旧删（增量语义不变）。
 */
import { describe, expect, it, vi } from 'vitest';
import { ApiClient } from '../../apps/extension/src/dashboard/dataSync/api';

/** 确认框的答覆（每次 stubbed() 重置）。confirmModal 是被 `await import()` 拉进来的，只能按模块桩掉。 */
const confirmState = { shown: 0, answer: true };
vi.mock('../../apps/extension/src/dashboard/components/confirmModal', () => ({
  showConfirm: async () => { confirmState.shown++; return confirmState.answer; },
}));

type ListsClient = {
  fetchWithRetry(url: string, init?: RequestInit): Promise<Response>;
  delay(ms: number): Promise<void>;
  isIDBMigrated(): Promise<void>;
  sendDbMessage<T>(type: string, payload?: unknown): Promise<T>;
  buildListChangeDetails(add: unknown[], upd: unknown[], del: unknown[]): string;
  syncUserLists(
    userProfile: unknown,
    config: { resumeFromProgress?: boolean; mode?: string },
    onProgress?: (p: unknown) => void,
    abortSignal?: AbortSignal,
  ): Promise<ListsResult>;
};
type ListsResult = { success: boolean; syncedCount: number; message: string };

/** 本机已有两份 JavDB 清单：整替一旦放行，这两条会被删掉并级联清引用。 */
const EXISTING = [
  { id: 'L-mine-1', type: 'mine', name: '我的清单甲', source: 'javdb' },
  { id: 'L-fav-1', type: 'favorite', name: '收藏的清单乙', source: 'javdb' },
];

const WRAPPED = (inner: string) => `<html><head><title>JavDB</title></head><body>
  <div class="section">${inner}</div></body></html>`;

/** 漂移页：这一页读不出任何清单，也没正面写着"没有清单"（容器改名 / 被挡 / 掉了登录都会这副样子）。 */
const driftPage = WRAPPED(`<div class="renamed-lists"><div class="card">改版后的清单卡，既不是 li.list-item 也没有 id="list-..."</div></div>`);
/** 正面写着空的页：JavDB 的空态挂在 .section-container .message 上。 */
const declaredEmptyPage = WRAPPED(`<div class="section-container"><div class="message">還沒有創建清單</div></div>`);
/** 正常页：读得出两份清单。 */
const goodPage = WRAPPED(`<ul id="lists">
  <li class="list-item" id="list-L-mine-1"><a href="/lists/L-mine-1" title="我的清单甲">我的清单甲</a><span class="meta">3 部影片</span></li>
</ul>`);

/**
 * 造替身。
 * `pages` 按 URL 片段决定返回哪份 HTML；`confirmAnswer` 决定确认框点"确认"还是"取消"
 * （确认框的文案生成也一并桩掉，避免把 modal 组件拉进这条链）。
 */
function stubbed(opts: {
  html: string;
  resumeFromProgress: boolean;
  confirmAnswer?: boolean;
}) {
  const client = new ApiClient() as unknown as ListsClient;
  client.isIDBMigrated = async () => {};
  client.delay = async () => {};
  client.fetchWithRetry = async () => ({ ok: true, status: 200, text: async () => opts.html } as Response);
  client.buildListChangeDetails = () => '变更详情（桩）';

  const db: Array<{ type: string; payload: unknown }> = [];
  (client as Record<string, unknown>).sendDbMessage = async (type: string, payload?: unknown): Promise<unknown> => {
    db.push({ type, payload });
    if (type === 'DB:LISTS_GET_ALL_NORMALIZED') return { success: true, records: EXISTING };
    return { success: true };
  };

  confirmState.shown = 0;
  confirmState.answer = opts.confirmAnswer !== false;
  return { client, db, confirmShownRef: () => confirmState.shown };
}

describe('清单同步「接着上次跑」的删除证据（12-08 第三件）', () => {
  it('接着上次跑 + 首页读到 0 条 + 没有空态证据 → 一条不删、引用不改、如实报没跑成', async () => {
    const { client, db } = stubbed({ html: driftPage, resumeFromProgress: true });
    const result = await client.syncUserLists(
      { username: 'probe', isLoggedIn: true, email: 'probe@test.invalid' },
      { resumeFromProgress: true, mode: 'full' },
    );

    expect(result.success, '什么都没做成却被记成跑完了').toBe(false);
    expect(result.message).toContain('没有动');

    const deletes = db.filter(d => d.type === 'DB:LISTS_DELETE');
    const cascades = db.filter(d => d.type === 'DB:VIEWED_BULK_PATCH_LIST');
    expect(deletes, '这一趟经确认删了本机清单').toEqual([]);
    expect(cascades, '这一趟经确认级联清了影片上的清单引用').toEqual([]);
  });

  it('同样读到 0 条，但页面正面写着空态 → 事实确认过，允许删（别把这条链锁死）', async () => {
    const { client, db } = stubbed({ html: declaredEmptyPage, resumeFromProgress: true });
    const result = await client.syncUserLists(
      { username: 'probe', isLoggedIn: true, email: 'probe@test.invalid' },
      { resumeFromProgress: true, mode: 'full' },
    );
    expect(result.success).toBe(true);
    const deletes = db.filter(d => d.type === 'DB:LISTS_DELETE').map(d => (d.payload as { id: string }).id);
    expect(deletes.sort(), '页面正面写了没有清单，这两条该删').toEqual(['L-fav-1', 'L-mine-1']);
  });

  it('非"接着上次跑"：确认框照旧弹，用户点确认才删（既有语义零改动）', async () => {
    const { client, db, confirmShownRef } = stubbed({
      html: driftPage, resumeFromProgress: false, confirmAnswer: true,
    });
    const result = await client.syncUserLists(
      { username: 'probe', isLoggedIn: true, email: 'probe@test.invalid' },
      { resumeFromProgress: false, mode: 'full' },
    );
    expect(confirmShownRef(), '不接着跑时确认框没弹出来').toBe(1);
    expect(result.success).toBe(true);
    expect(db.filter(d => d.type === 'DB:LISTS_DELETE')).toHaveLength(2);
  });

  it('非"接着上次跑" + 用户在确认框点取消 → 报没跑成（第二件里那条谎的源头）', async () => {
    const { client, db } = stubbed({ html: goodPage, resumeFromProgress: false, confirmAnswer: false });
    const result = await client.syncUserLists(
      { username: 'probe', isLoggedIn: true, email: 'probe@test.invalid' },
      { resumeFromProgress: false, mode: 'full' },
    );
    expect(result.success, '用户点了取消，内核必须报 success:false').toBe(false);
    expect(result.message).toContain('取消');
    expect(db.filter(d => d.type === 'DB:LISTS_DELETE')).toHaveLength(0);
  });

  it('首页读到过清单：没出现的那几条照旧删，增量语义不变', async () => {
    const { client, db } = stubbed({ html: goodPage, resumeFromProgress: true });
    await client.syncUserLists(
      { username: 'probe', isLoggedIn: true, email: 'probe@test.invalid' },
      { resumeFromProgress: true, mode: 'full' },
    );
    const deletes = db.filter(d => d.type === 'DB:LISTS_DELETE').map(d => (d.payload as { id: string }).id);
    expect(deletes, '读到过 L-mine-1，没出现的 L-fav-1 该被删掉').toEqual(['L-fav-1']);
    expect(deletes).not.toContain('L-mine-1');
  });
});
