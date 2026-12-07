/**
 * @file siteSourceBindingPanel.test.ts
 * @description 原站详情页面板「并到另一站的同一片」：先选后确认、令牌照带、非本机记录不给入口、失败不假成功
 * @module tests/dom
 *
 * 立约原因（12-07 补回缺口一）：这段选择器原先在「来源资料」页详情的操作区里
 * （pages/sources/SourceMovieActions.tsx 的 [data-source-binding-picker]），随整页删除一起没了，
 * 于是"JavBus 这条和 MissAV 那条是同一部片"这句话再也没有地方能说——
 * 站点身份认不出或认成几条冲突、两站番号写法不同、那站没有可靠依据时，自动并组拿不到这条边。
 * 现在接回原站详情页面板，用的仍是同两条消息 SITE_MOVIE:SEARCH_SOURCES 与 SITE_MOVIE:BIND_SOURCE，
 * 一个字段都没新增。
 *
 * 本文件逐条接住随界面删掉的 `tests/dom/sourceMovieActions.test.tsx` 里的判据：
 * 挑一条不等于写库、必须再点确认（原 requires confirmation of an exact saved source and its target revision）；
 * 确认时带的是当时看到的那两份版本与这一组的令牌（原 shows automatic group scope … carries its read token）；
 * 已经并好时要看得见并能从面板原有那颗按钮解除（原 lets users unlink a missing legacy target …）；
 * 后台拒了就说原因，不把没成功的结果画成已生效（原 retains the saved status on failed writes …）；
 * 查找在途锁住输入（原 keeps the search query stable while its candidate lookup is pending）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMovieStatusController } from '../../apps/extension/src/features/workMetadata/content/movieStatusPanel';
import { createSiteRegistry, javbusAdapter } from '../../apps/extension/src/features/siteSupport';
import { requestLocalMovie } from '../../apps/extension/src/features/workMetadata/localMovieClient';
import type { SiteMovieView, SiteMovieRequest } from '../../apps/extension/src/shared/protocols/siteMovie';

vi.mock('../../apps/extension/src/features/workMetadata/localMovieClient', () => ({ requestLocalMovie: vi.fn() }));
const request = vi.mocked(requestLocalMovie);

/** JavBus 详情结构：与 javbusPanelLightTheme.test.ts 同一份合成页（識別碼 + 發行日期）。 */
const detailHtml = '<div class="container"><h3>ABC-001 Synthetic detail</h3><div class="row movie">'
  + '<div class="screencap"><a class="bigImage" href="/pics/cover/example.jpg"><img src="/pics/cover/example.jpg"></a></div>'
  + '<div class="info"><p><span class="header">識別碼:</span> <span>ABC-001</span></p><p><span class="header">發行日期:</span> 2026-01-01</p></div>'
  + '</div></div>';

const ref = { siteId: 'javbus', kind: 'movie' as const, externalId: 'ABC-001' };
const baseView: SiteMovieView = { ref, status: 'want', isFavorite: false, listIds: [], updatedAt: 1, bindingRevision: 2, authority: { kind: 'local' } };
const groupToken = 'a'.repeat(64);
const candidate = { ref: { siteId: 'missav', kind: 'movie' as const, externalId: 'abc-001-variant' }, title: 'Target source', bindingRevision: 3 };

type Answer = { type: SiteMovieRequest['type']; value?: Record<string, unknown>; error?: string };
let script: Answer[] = [];
let currentView: SiteMovieView = baseView;
let controller: ReturnType<typeof createMovieStatusController> | undefined;

beforeEach(() => {
  script = [];
  /** 面板自带一段"原站收藏"区，会读本机写日志：与并组无关，固定回空。 */
  request.mockImplementation(async (message: SiteMovieRequest) => {
    if (message.type === 'SITE_MOVIE:READ_NATIVE_JOURNAL') return { nativeJournal: [] };
    if (message.type === 'SITE_MOVIE:GET') return { movie: currentView };
    const index = script.findIndex(answer => answer.type === message.type);
    if (index < 0) throw new Error(`用例没有为 ${message.type} 预备结果`);
    const [answer] = script.splice(index, 1);
    if (answer.error) throw new Error(answer.error);
    return answer.value ?? {};
  });
});

/** 把面板挂到合成详情页上，并等首次读取画完。写入类结果由 script 逐条排。 */
async function mount(view: SiteMovieView = baseView): Promise<ShadowRoot> {
  controller?.dispose();
  currentView = view;
  history.replaceState(null, '', '/ABC-001');
  document.body.innerHTML = detailHtml;
  controller = createMovieStatusController();
  const page = createSiteRegistry([{ adapter: javbusAdapter, origins: [location.origin] }]).parse({ url: location.href, document, pageInstanceId: 'source-binding' });
  if (page.snapshot.kind === 'unsupported') throw new Error(`合成详情页解析失败：${page.snapshot.reason}`);
  controller.update(page);
  let root: ShadowRoot | undefined;
  await vi.waitFor(() => {
    const mounted = document.querySelector<HTMLElement>('[data-site-movie-status]');
    const shadow = mounted?.shadowRoot;
    if (!shadow?.querySelector('[data-status="viewed"]') || !shadow.querySelector('[data-source-binding-picker]')) throw new Error('面板未挂载');
    if (!shadow.querySelector('section > p[role="status"]')) throw new Error('面板还没开始回话');
    root = shadow;
  });
  if (!root) throw new Error('面板没有 shadowRoot');
  return root;
}

function picker(root: ShadowRoot): HTMLElement {
  const found = root.querySelector<HTMLElement>('[data-source-binding-picker]');
  if (!found) throw new Error('面板里没有「并到另一站的同一片」这段');
  return found;
}
/** 面板那条给用户看结果的提示区（`:scope >` 排掉并组段里那句常驻说明）。 */
function status(root: ShadowRoot): HTMLElement {
  const found = root.querySelector<HTMLElement>('section > p[role="status"]');
  if (!found) throw new Error('面板没有结果提示区');
  return found;
}
function buttonIn(scope: ParentNode, text: string): HTMLButtonElement {
  const found = [...scope.querySelectorAll('button')].find(item => item.textContent === text);
  if (!found) throw new Error(`找不到按钮：${text}`);
  return found;
}
async function flush(): Promise<void> {
  for (let i = 0; i < 25; i += 1) await Promise.resolve();
}
async function click(element: HTMLElement): Promise<void> {
  element.dispatchEvent(new Event('click', { bubbles: true }));
  await flush();
}
/** 填一句查询再交出去：内容脚本侧没有受控输入，直接改值再派发事件。 */
async function search(root: ShadowRoot, query: string): Promise<void> {
  const area = picker(root);
  const input = area.querySelector('input');
  if (!input) throw new Error('并组段没有输入框');
  input.value = query;
  const form = area.querySelector('form');
  if (!form) throw new Error('并组段没有查找表单');
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await flush();
}

afterEach(() => {
  controller?.dispose();
  controller = undefined;
  document.body.replaceChildren();
  history.replaceState(null, '', '/');
  vi.resetAllMocks();
});

describe('原站详情页面板 · 并到另一站的同一片', () => {
  it('选一条不写库，确认那一刻才发 BIND_SOURCE 并带上当时看到的两份版本', async () => {
    const root = await mount();
    script.push({ type: 'SITE_MOVIE:SEARCH_SOURCES', value: { sourceCandidates: [candidate] } });
    await search(root, 'abc-001');
    expect(status(root).textContent).toContain('请选择要并进去的那一条');
    const area = picker(root);
    // 候选给用户看的是站名 + 编号 + 片名，不是内部站点标识。
    expect([...area.querySelectorAll('.candidate span')].map(item => item.textContent)).toEqual(['MissAV · abc-001-variant · Target source']);
    await click(buttonIn(area, '选这条'));
    expect(request.mock.calls.some(call => call[0].type === 'SITE_MOVIE:BIND_SOURCE')).toBe(false);
    const confirm = area.querySelector('[role="group"][aria-label="确认并到一起"]');
    if (!confirm) throw new Error('挑中之后没有出现确认区');
    expect(confirm.textContent).toContain('各站自己原来的选择都留着');
    currentView = { ...baseView, bindingRevision: 3, group: { token: groupToken, count: 2, basis: 'explicit-source', conflicts: { status: false, favorite: false, lists: [] } } };
    script.push({ type: 'SITE_MOVIE:BIND_SOURCE', value: { movie: currentView } });
    await click(buttonIn(confirm, '确认并到一起'));
    expect(request.mock.calls.at(-1)?.[0]).toMatchObject({
      type: 'SITE_MOVIE:BIND_SOURCE', targetRef: candidate.ref, expectedTargetBindingRevision: 3, expectedBindingRevision: 2,
    });
    // 确认之后不留一个还能再点一次的确认区（免得顺手重复并组）。
    expect(area.querySelector('[role="group"][aria-label="确认并到一起"]')).toBeNull();
    // 并好之后这一段要看得见"已经并好"，并指得出该点哪颗分开。
    expect(area.textContent).toContain('已经并好');
  });

  it('本页已经并过组时，并站写请求照带这一组的令牌', async () => {
    const shared: SiteMovieView = { ...baseView, bindingRevision: 0, group: { token: groupToken, count: 2, basis: 'explicit-source', conflicts: { status: false, favorite: false, lists: [] } } };
    const root = await mount(shared);
    expect(picker(root).textContent).toContain('已经并好');
    script.push({ type: 'SITE_MOVIE:SEARCH_SOURCES', value: { sourceCandidates: [candidate] } });
    await search(root, 'abc-001');
    await click(buttonIn(picker(root), '选这条'));
    script.push({ type: 'SITE_MOVIE:BIND_SOURCE', value: { movie: shared } });
    await click(buttonIn(picker(root), '确认并到一起'));
    expect(request.mock.calls.at(-1)?.[0]).toMatchObject({ type: 'SITE_MOVIE:BIND_SOURCE', expectedGroupToken: groupToken, expectedBindingRevision: 0 });
  });

  it('共用的是旧库记录或那条记录没了时，不给这段并站入口', async () => {
    const legacy: SiteMovieView = { ...baseView, authority: { kind: 'legacy', legacyRecordId: 'old', via: 'same-source', title: 'Old movie' } };
    const root = await mount(legacy);
    expect(picker(root).hidden).toBe(true);
    const missing: SiteMovieView = { ...baseView, authority: { kind: 'unavailable', legacyRecordId: 'gone' } };
    const second = await mount(missing);
    expect(picker(second).hidden).toBe(true);
  });

  it('没找到可并进来的记录时只说没有，不摆出确认区', async () => {
    const root = await mount();
    script.push({ type: 'SITE_MOVIE:SEARCH_SOURCES', value: { sourceCandidates: [] } });
    await search(root, 'abc-001');
    expect(status(root).textContent).toContain('没找到可以并进来的记录');
    expect(picker(root).querySelectorAll('button')).toHaveLength(1); // 只剩那颗「查找」
    expect(request.mock.calls.some(call => call[0].type === 'SITE_MOVIE:BIND_SOURCE')).toBe(false);
  });

  it('空的输入框不去查库', async () => {
    const root = await mount();
    await search(root, '   ');
    expect(status(root).textContent).toContain('请输入另一站的番号或片名');
    expect(request.mock.calls.some(call => call[0].type === 'SITE_MOVIE:SEARCH_SOURCES')).toBe(false);
  });

  it('并组被后台拒时把原因说出来，不把旧结果画成已生效', async () => {
    const root = await mount();
    script.push({ type: 'SITE_MOVIE:SEARCH_SOURCES', value: { sourceCandidates: [candidate] } });
    await search(root, 'abc-001');
    await click(buttonIn(picker(root), '选这条'));
    script.push({ type: 'SITE_MOVIE:BIND_SOURCE', error: '目标来源关联已变化，请重新选择' });
    await click(buttonIn(picker(root), '确认并到一起'));
    expect(status(root).textContent).toContain('目标来源关联已变化，请重新选择');
    // 「想看」仍是按下状态：失败之后页面上没换过一份视图。
    expect(buttonIn(root, '想看').getAttribute('aria-pressed')).toBe('true');
  });

  it('查找在途时锁住输入框，回来再放开', async () => {
    const root = await mount();
    let finish: (value: unknown) => void = () => {};
    request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await search(root, 'abc-001');
    const input = picker(root).querySelector('input');
    if (!input) throw new Error('并组段没有输入框');
    expect(input.disabled).toBe(true);
    finish({ sourceCandidates: [] });
    await flush();
    expect(input.disabled).toBe(false);
  });

  it('自动认出来的一组要说明白，解除走面板原有那颗按钮并带上这一组的令牌', async () => {
    const shared: SiteMovieView = { ...baseView, bindingRevision: 1, group: { token: groupToken, count: 3, conflicts: { status: true, favorite: false, lists: [] } } };
    const root = await mount(shared);
    expect(picker(root).textContent).toContain('这几站的这一片是自动认出来的');
    script.push({ type: 'SITE_MOVIE:UNBIND', value: { movie: { ...baseView, bindingRevision: 2 } } });
    await click(buttonIn(root, '不再自动关联此来源'));
    expect(request.mock.calls.at(-1)?.[0]).toMatchObject({ type: 'SITE_MOVIE:UNBIND', expectedGroupToken: groupToken, expectedBindingRevision: 1 });
  });
});
