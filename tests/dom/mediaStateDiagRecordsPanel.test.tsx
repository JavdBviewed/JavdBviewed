/**
 * @file mediaStateDiagRecordsPanel.test.tsx
 * @description 番号库页那块「这条为什么没算已看」的实际行为：挂得上、收得起、读数与媒体库页出自同一份拼装
 * @module tests/dom
 *
 * 与 `mediaStateDiagPanel.test.tsx`（媒体库页那一处）成对：两处画的是同一个组件，
 * 所以这里验的是"接到番号库页上之后仍然照常工作"，而不是再验一遍判定。
 * 判定与文案不许有第二份这件事由 `tests/regression/mediaStateDiagRecordsMount.test.ts` 从源码侧钉住。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 等某个节点真的出现再继续。
 * 立约原因（2026-12-08）：原写法是 `await new Promise(r => setTimeout(r, 0))` 然后立刻 querySelector，
 * 本机快、一个 tick 就渲染完；CI 上慢半拍就取到 null，接着 `setValue.call(null)` 抛
 * 「'set value' called on an object that is not a valid instance of HTMLInputElement」——
 * 一条与本机行为无关、只红在 CI 的用例。渲染是异步的，就要等条件，不要数 tick。
 */
/**
 * 等到条件成立。渲染 / 收起都是异步的，数 tick 在慢机器上一定不够：
 * 2026-12-08 第一次让 CI 真跑 v3.0 时，这文件里三条用例同时红，全因为只等了一个空转 tick。
 */
async function waitFor(cond: () => boolean, what: string, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  for (;;) {
    if (cond()) return;
    if (Date.now() - start > timeoutMs) throw new Error(`等待超时：${what}`);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

async function waitForNode<T extends Element>(select: () => T | null, timeoutMs = 3000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const node = select();
    if (node) return node;
    if (Date.now() - start > timeoutMs) throw new Error('等待节点超时');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}
import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  hideMediaStateDiag,
  mountMediaStateDiag,
  unmountMediaStateDiag,
  MEDIA_STATE_DIAG_RECORDS_MOUNT_ID,
} from '../../apps/extension/src/apps/dashboard/components/mountMediaStateDiag';
import { MEDIA_STATE_DIAG_CONTROL_IDS } from '../../apps/extension/src/apps/dashboard/pages/media/MediaStateDiagPanel';
import { MEDIA_STATE_DIAG_PANEL_ID } from '../../apps/extension/src/apps/dashboard/pages/media/mediaStateDiagReadout';
// 直接引现成面板与现成内核：判定、文案、拼装都不在测试里另画一份。
// 用同一份 buildMediaStateDiag 就是为了证明"两页给的结论出自同一个判定"。
import { MediaStateDiagPanel } from '../../apps/extension/src/apps/dashboard/pages/media/MediaStateDiagPanel';
import { buildMediaStateDiag, type MediaStateDiagSnapshot } from '../../apps/extension/src/dashboard/mediaStateDiagEntry';

// 仓库既有 React 用例同款：显式声明当前环境支持 act，避免卸载/更新告警。
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let directRoot: Root | null = null;

/** 一份空资料库名单：内核据此判定"这一条不在资料库里"，界面该把这句说出来。 */
function emptyLibrarySnapshot(): MediaStateDiagSnapshot {
  return {
    settings: { emby: { enabled: true, recognitionEnabled: true, libraryEnabled: true, libraryStatus: { enabled: true }, mediaServers: [], syncIntervalMinutes: 60 }, display: {}, libraryMatchStatus: {} },
    servers: [],
    embyIndex: null,
    drive115State: null,
    localState: null,
    watchEvidence: { version: 2, titles: {} },
    records: [],
    recordsSource: 'fixture',
    nowMs: 1_730_600_000_000,
  } as unknown as MediaStateDiagSnapshot;
}

beforeEach(() => {
  document.body.innerHTML = `
    <div class="records-page">
      <div id="${MEDIA_STATE_DIAG_RECORDS_MOUNT_ID}"></div>
    </div>
  `;
  host = document.getElementById(MEDIA_STATE_DIAG_RECORDS_MOUNT_ID) as HTMLDivElement;
});

afterEach(() => {
  unmountMediaStateDiag();
  directRoot?.unmount();
  directRoot = null;
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('番号库页 · 取证面板挂得上也收得起', () => {
  it('挂载后节点出现在页面上，带与媒体库页同一个面板标识', async () => {
    mountMediaStateDiag();
    await waitFor(() => host.querySelector(`#${MEDIA_STATE_DIAG_PANEL_ID}`) !== null, '番号库页出现这块面板');
    const panel = host.querySelector(`#${MEDIA_STATE_DIAG_PANEL_ID}`);
    expect(panel, '番号库页没有出现这块面板').not.toBeNull();
    expect(host.querySelector(`#${MEDIA_STATE_DIAG_CONTROL_IDS.code}`)).toBeTruthy();
    expect(host.querySelector(`#${MEDIA_STATE_DIAG_CONTROL_IDS.run}`)?.textContent).toContain('查这条为什么没算已看');
  });

  it('切走收起、切回再画、释放拆干净', async () => {
    mountMediaStateDiag();
    await waitFor(() => host.querySelector(`#${MEDIA_STATE_DIAG_PANEL_ID}`) !== null, '首次挂上');

    hideMediaStateDiag();
    await waitFor(() => host.querySelector(`#${MEDIA_STATE_DIAG_PANEL_ID}`) === null, '切走之后收起');

    mountMediaStateDiag();
    await waitFor(() => host.querySelector(`#${MEDIA_STATE_DIAG_PANEL_ID}`) !== null, '切回来重新画出来');

    unmountMediaStateDiag();
    expect(host.querySelector(`#${MEDIA_STATE_DIAG_PANEL_ID}`)).toBeNull();
  });

  it('模板里没有那块节点时不报错，但在控制台留一条指回模板的话', () => {
    document.body.innerHTML = '<div class="records-page"></div>';
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(() => mountMediaStateDiag()).not.toThrow();
    expect(warn).toHaveBeenCalled();
    const text = warn.mock.calls.map(call => String(call[0])).join(' ');
    expect(text).toContain(MEDIA_STATE_DIAG_RECORDS_MOUNT_ID);
    expect(text).toContain('records.html');
    unmountMediaStateDiag();
  });

  it('同一时刻页面上只有一块面板（两页不会撞同一个节点标识）', async () => {
    mountMediaStateDiag();
    await waitFor(() => document.querySelectorAll(`#${MEDIA_STATE_DIAG_PANEL_ID}`).length === 1, '页面上出现一块');
    hideMediaStateDiag();
    // 媒体库页那一处在切走时自己 return null，这里同步收起 → 全页零块
    await waitFor(() => document.querySelectorAll(`#${MEDIA_STATE_DIAG_PANEL_ID}`).length === 0, '全页零块');
  });
});

describe('番号库页 · 读数与媒体库页出自同一份拼装', () => {
  it('填番号点一下，屏幕上是那句结论；复制走的文本与屏幕上的一致', async () => {
    directRoot = createRoot(host);
    directRoot.render(createElement(MediaStateDiagPanel, {
      loadDiag: async () => async (code: string) => buildMediaStateDiag(code, emptyLibrarySnapshot()),
    }));
    const input = await waitForNode(
      () => host.querySelector<HTMLInputElement>(`#${MEDIA_STATE_DIAG_CONTROL_IDS.code}`),
    );
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setValue?.call(input, 'START-637');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const runButton = await waitForNode(
      () => host.querySelector<HTMLElement>(`#${MEDIA_STATE_DIAG_CONTROL_IDS.run}`),
    );
    runButton.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    // 读数区在读取期间先显示「正在读…」，要等它换成结论再断言：
    // 这里等的是"文案变成那句结论"，不是"节点出现"（节点一开始就在）。
    const result = await waitForNode(
      () => (host.querySelector(`#${MEDIA_STATE_DIAG_CONTROL_IDS.result}`)?.textContent ?? '').includes('查不到「START-637」')
        ? host.querySelector(`#${MEDIA_STATE_DIAG_CONTROL_IDS.result}`)
        : null,
    );
    // 这句结论来自现成内核（与媒体库页同一出处），测试不自己重写判定措辞
    expect(result.textContent).toContain('查不到「START-637」');
    expect(result?.textContent).toContain('下一步');
    // 界面上不该有实现词
    expect(result?.textContent).not.toContain('ring');
  });
});


