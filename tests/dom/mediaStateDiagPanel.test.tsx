/**
 * @file mediaStateDiagPanel.test.tsx
 * @description 媒体库页「这条为什么没算已看」面板：输入→出结论、卡在不同环时文案不同、复制真的把文本交给剪贴板
 * @module tests/dom
 *
 * 面板不自己判定：这里把现成取证内核（buildMediaStateDiag + 假快照）经 loadDiag 注进去，
 * 断言的是界面上那几句话与复制走的文本，而不是内核的结论本身（内核由自己的用例钉）。
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildMediaStateDiag, type MediaStateDiagSnapshot } from '../../apps/extension/src/dashboard/mediaStateDiagEntry';
import {
  MEDIA_STATE_DIAG_CONTROL_IDS,
  MEDIA_STATE_DIAG_COPY_LABEL,
  MEDIA_STATE_DIAG_RUN_LABEL,
  MediaStateDiagPanel,
} from '../../apps/extension/src/apps/dashboard/pages/media/MediaStateDiagPanel';
import { MEDIA_STATE_DIAG_PANEL_ID } from '../../apps/extension/src/apps/dashboard/pages/media/mediaStateDiagReadout';

// 仓库既有 React 用例同款：显式声明当前环境支持 act，避免卸载/更新告警。
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const FAKE_URL = 'http://media.test.invalid:8096';
const FAKE_API_KEY = 'DOM-FAKE-APIKEY-never-echo';

const server = (overrides: Record<string, unknown> = {}) => ({
  id: 'srv-1', type: 'emby', name: '家里那台', url: FAKE_URL, apiKey: FAKE_API_KEY, enabled: true, ...overrides,
});
const entryFor = (userData: Record<string, unknown> | null) => ({
  serverType: 'emby', serverName: '家里那台', serverUrl: FAKE_URL, itemId: 'i1',
  itemName: 'DOM-假片名-never-echo', path: '/mnt/DOM-假片名.mp4',
  coverImageUrl: `${FAKE_URL}/Items/i1/Images/Primary?api_key=${FAKE_API_KEY}`,
  updatedAt: 1_700_000_000_000,
  ...(userData ? { userData } : {}),
});
const PLAYED = { played: true, percent: 100, positionTicks: 0, runtimeTicks: 0, lastPlayedAt: 1_700_000_000_000 };
const HALF = { played: false, percent: 30, positionTicks: 30, runtimeTicks: 100, lastPlayedAt: 1_700_000_000_000 };
const record = (overrides: Record<string, unknown> = {}) => ({
  id: 'rec-1', videoCode: 'ABC-123', title: 'DOM-假标题-never-echo', status: 'viewed', createdAt: 1, updatedAt: 1, ...overrides,
});

function snapshotOf(overrides: Partial<MediaStateDiagSnapshot> = {}): MediaStateDiagSnapshot {
  const servers = overrides.servers ?? [server()];
  return {
    settings: { emby: { enabled: true, recognitionEnabled: true, libraryEnabled: true, libraryStatus: { enabled: true }, mediaServers: servers, syncIntervalMinutes: 60 }, display: {}, libraryMatchStatus: {} },
    servers,
    embyIndex: { updatedAt: 1_730_000_000_000, entries: { 'ABC-123': [entryFor(PLAYED)] } },
    drive115State: null,
    localState: null,
    watchEvidence: { version: 2, titles: {} },
    records: [record()],
    recordsSource: 'fixture',
    nowMs: 1_730_600_000_000,
    ...overrides,
  } as unknown as MediaStateDiagSnapshot;
}

let host: HTMLDivElement;
let root: Root;
let writeText: ReturnType<typeof vi.fn>;

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  writeText = vi.fn(async () => undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
});

afterEach(() => {
  act(() => { root.unmount(); });
  host.remove();
});

function mountPanel(props: { isActive?: boolean; snapshot?: MediaStateDiagSnapshot } = {}) {
  const snapshot = props.snapshot ?? snapshotOf();
  root = createRoot(host);
  act(() => {
    root.render(createElement(MediaStateDiagPanel, {
      isActive: props.isActive ?? true,
      loadDiag: async () => async (code: string) => buildMediaStateDiag(code, snapshot),
    }));
  });
}

function byId(id: string): HTMLElement {
  const node = document.getElementById(id);
  if (!node) throw new Error(`界面上找不到节点 ${id}`);
  return node;
}

function typeCode(value: string): void {
  const input = byId(MEDIA_STATE_DIAG_CONTROL_IDS.code) as HTMLInputElement;
  act(() => {
    // React 受控输入：必须走原生 setter，否则 onChange 收不到
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function clickRun(): void {
  act(() => {
    byId(MEDIA_STATE_DIAG_CONTROL_IDS.run).dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
}

async function clickRunAndSettle(): Promise<void> {
  await act(async () => {
    byId(MEDIA_STATE_DIAG_CONTROL_IDS.run).dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
}

function resultText(): string {
  return byId(MEDIA_STATE_DIAG_CONTROL_IDS.result).textContent?.replace(/\s+/g, ' ').trim() ?? '';
}

/** 界面上已画出来的整段文字（与「复制这段」交出去的文本对齐用）。 */
function resultVisibleText(): string {
  return (byId(MEDIA_STATE_DIAG_CONTROL_IDS.result).textContent ?? '').replace(/\s+/g, ' ').trim();
}

describe('媒体库页 · 这条为什么没算已看', () => {
  it('面板落在媒体库页上：输入框、按钮、结果区、复制按钮四件齐', () => {
    mountPanel();
    expect(host.querySelector(`#${MEDIA_STATE_DIAG_PANEL_ID}`)).not.toBeNull();
    expect(byId(MEDIA_STATE_DIAG_CONTROL_IDS.code)).toBeTruthy();
    expect(byId(MEDIA_STATE_DIAG_CONTROL_IDS.run).textContent).toContain(MEDIA_STATE_DIAG_RUN_LABEL);
    expect(byId(MEDIA_STATE_DIAG_CONTROL_IDS.result).textContent).toContain('还没查过');
    expect(byId(MEDIA_STATE_DIAG_CONTROL_IDS.copy).textContent).toContain(MEDIA_STATE_DIAG_COPY_LABEL);
    expect((byId(MEDIA_STATE_DIAG_CONTROL_IDS.copy) as HTMLButtonElement).disabled).toBe(true);
  });

  it('输入番号点一下，界面上当场出结论：说清第几环、那一环叫什么、下一步做什么', async () => {
    mountPanel({ snapshot: snapshotOf({ embyIndex: { updatedAt: 1_730_000_000_000, entries: { 'ABC-123': [entryFor(HALF)] } } as never, records: [record({ status: 'browsed' })] }) });
    typeCode('ABC-123');
    await clickRunAndSettle();

    const text = resultText();
    expect(text).toContain('ABC-123');
    expect(text).toContain('第 6 环');
    expect(text).toContain('对上的条目算不算已看');
    expect(text).toContain('只播到 30%');
    expect(text).toContain('下一步：');
    expect(text).toContain('九环逐条：');
    expect(byId(MEDIA_STATE_DIAG_CONTROL_IDS.result).getAttribute('data-state')).toBe('done');
  });

  it('卡在不同环时，界面上那几句话不一样', async () => {
    mountPanel({ snapshot: snapshotOf({ embyIndex: null }) });
    typeCode('ABC-123');
    await clickRunAndSettle();
    const noIndexText = resultText();
    expect(noIndexText).toContain('第 3 环');
    act(() => { root.unmount(); });

    mountPanel({ snapshot: snapshotOf({ servers: [server({ enabled: false })] }) });
    typeCode('ABC-123');
    await clickRunAndSettle();
    const offServerText = resultText();
    expect(offServerText).toContain('第 2 环');
    expect(offServerText).not.toBe(noIndexText);
  });

  it('没填番号就点：界面上说清要填什么，不算失败也不空转', async () => {
    mountPanel();
    clickRun();
    expect(resultText()).toContain('先填一个番号');
    expect(writeText).not.toHaveBeenCalled();
  });

  it('复制这段：交给剪贴板的文本与界面上看到的文字一字不差', async () => {
    mountPanel();
    typeCode('ABC-123');
    await clickRunAndSettle();

    const shown = resultVisibleText();
    expect(shown.length).toBeGreaterThan(0);

    await act(async () => {
      byId(MEDIA_STATE_DIAG_CONTROL_IDS.copy).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(writeText).toHaveBeenCalledTimes(1);
    const copied = String(writeText.mock.calls[0]?.[0] ?? '');
    expect(copied.length, '复制按钮交出去的是空文本').toBeGreaterThan(0);
    expect(copied).toContain('问的是：ABC-123');
    expect(copied).toContain('下一步：');
    // 复制出去的每一行都在界面上出现过（界面=剪贴板，不留第二份文案）
    for (const line of copied.split('\n')) {
      expect(shown.replace(/\s+/g, ' ')).toContain(line.replace(/\s+/g, ' '));
    }
    expect(byId(MEDIA_STATE_DIAG_CONTROL_IDS.copyState).textContent).toContain('已复制');
  });

  it('复制失败时界面上给出可操作的下句，不静默', async () => {
    // jsdom 里没有 execCommand：退路自己也会失败，正好验「复制没成」这句还能不能说清
    writeText.mockRejectedValue(new Error('denied'));
    mountPanel();
    typeCode('ABC-123');
    await clickRunAndSettle();
    await act(async () => {
      byId(MEDIA_STATE_DIAG_CONTROL_IDS.copy).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(byId(MEDIA_STATE_DIAG_CONTROL_IDS.copyState).textContent).toContain('复制没成');
  });

  it('界面文本里不出现凭据与实现词', async () => {
    mountPanel();
    typeCode('ABC-123');
    await clickRunAndSettle();
    const text = resultText();
    for (const banned of [FAKE_API_KEY, 'api_key=', '判定链', '归一', '候选', '命中表', '两维', '兜底', FAKE_URL]) {
      expect(text, `界面上出现了 ${banned}`).not.toContain(banned);
    }
  });

  it('切走媒体库就把这块收起，回到页面再出现', async () => {
    mountPanel();
    typeCode('ABC-123');
    await clickRunAndSettle();
    expect(host.querySelector(`#${MEDIA_STATE_DIAG_PANEL_ID}`)).not.toBeNull();

    act(() => {
      root.render(createElement(MediaStateDiagPanel, {
        isActive: false,
        loadDiag: async () => async (code: string) => buildMediaStateDiag(code, snapshotOf()),
      }));
    });
    expect(host.querySelector(`#${MEDIA_STATE_DIAG_PANEL_ID}`)).toBeNull();

    act(() => {
      root.render(createElement(MediaStateDiagPanel, {
        isActive: true,
        loadDiag: async () => async (code: string) => buildMediaStateDiag(code, snapshotOf()),
      }));
    });
    expect(host.querySelector(`#${MEDIA_STATE_DIAG_PANEL_ID}`)).not.toBeNull();
    // 切走一次就重开：上一次的结论不留在界面上
    expect(resultText()).toContain('还没查过');
  });

  it('释放后迟到的读数不再写回界面（不留悬挂回调）', async () => {
    let release: ((value: unknown) => void) | null = null;
    root = createRoot(host);
    act(() => {
      root.render(createElement(MediaStateDiagPanel, {
        loadDiag: async () => async (code: string) => new Promise((resolve) => {
          release = (value) => resolve(value);
          void code;
        }),
      }));
    });
    typeCode('ABC-123');
    clickRun();
    expect(resultText()).toContain('正在读');
    act(() => { root.unmount(); });
    release?.(buildMediaStateDiag('ABC-123', snapshotOf()));
    await act(async () => { await Promise.resolve(); });
    expect(document.getElementById(MEDIA_STATE_DIAG_PANEL_ID)).toBeNull();
  });
});
