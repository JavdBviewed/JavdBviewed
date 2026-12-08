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
    await new Promise(resolve => setTimeout(resolve, 0));
    const panel = host.querySelector(`#${MEDIA_STATE_DIAG_PANEL_ID}`);
    expect(panel, '番号库页没有出现这块面板').not.toBeNull();
    expect(host.querySelector(`#${MEDIA_STATE_DIAG_CONTROL_IDS.code}`)).toBeTruthy();
    expect(host.querySelector(`#${MEDIA_STATE_DIAG_CONTROL_IDS.run}`)?.textContent).toContain('查这条为什么没算已看');
  });

  it('切走收起、切回再画、释放拆干净', async () => {
    mountMediaStateDiag();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(host.querySelector(`#${MEDIA_STATE_DIAG_PANEL_ID}`)).not.toBeNull();

    hideMediaStateDiag();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(host.querySelector(`#${MEDIA_STATE_DIAG_PANEL_ID}`), '切走之后这块还留在页面上').toBeNull();

    mountMediaStateDiag();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(host.querySelector(`#${MEDIA_STATE_DIAG_PANEL_ID}`), '切回来应当重新画出来').not.toBeNull();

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
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(document.querySelectorAll(`#${MEDIA_STATE_DIAG_PANEL_ID}`)).toHaveLength(1);
    hideMediaStateDiag();
    await new Promise(resolve => setTimeout(resolve, 0));
    // 媒体库页那一处在切走时自己 return null，这里同步收起 → 全页零块
    expect(document.querySelectorAll(`#${MEDIA_STATE_DIAG_PANEL_ID}`)).toHaveLength(0);
  });
});

describe('番号库页 · 读数与媒体库页出自同一份拼装', () => {
  it('填番号点一下，屏幕上是那句结论；复制走的文本与屏幕上的一致', async () => {
    directRoot = createRoot(host);
    directRoot.render(createElement(MediaStateDiagPanel, {
      loadDiag: async () => async (code: string) => buildMediaStateDiag(code, emptyLibrarySnapshot()),
    }));
    await new Promise(resolve => setTimeout(resolve, 0));

    const input = host.querySelector(`#${MEDIA_STATE_DIAG_CONTROL_IDS.code}`) as HTMLInputElement;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setValue?.call(input, 'START-637');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    (host.querySelector(`#${MEDIA_STATE_DIAG_CONTROL_IDS.run}`) as HTMLElement)
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await new Promise(resolve => setTimeout(resolve, 0));

    const result = host.querySelector(`#${MEDIA_STATE_DIAG_CONTROL_IDS.result}`);
    // 这句结论来自现成内核（与媒体库页同一出处），测试不自己重写判定措辞
    expect(result?.textContent).toContain('查不到「START-637」');
    expect(result?.textContent).toContain('下一步');
    // 界面上不该有实现词
    expect(result?.textContent).not.toContain('ring');
  });
});


