/** @file visitRecordingGateCaptureMissav.test.ts @description G2.4 复现锁（MissAV 镜像）：访问录入主开关关闭后来源资料 capture 零写入 @module tests/dom */
// @vitest-environment-options {"url": "https://missav.ws/cn"}
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startSiteContent } from '../../apps/extension/src/apps/content/siteContent';
import { selectContentRuntime } from '../../apps/extension/src/apps/content/contentSiteRouting';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
import { getSettings } from '../../apps/extension/src/utils/storage';
import { missavDetail as detail } from '../fixtures/missav';
vi.mock('../../apps/extension/src/utils/storage', () => ({ getSettings: vi.fn() }));

const EXTERNAL_ID = 'abc-001-uncensored-leak';

let settings: typeof DEFAULT_SETTINGS;
let dispose: (() => void) | undefined;
const panel = () => document.querySelector('[data-site-movie-source]')?.shadowRoot;
const captureCalls = () => vi.mocked(chrome.runtime.sendMessage).mock.calls.filter(([m]) => (m as { type: string }).type === 'SOURCE_MOVIE:CAPTURE');
const statusCalls = () => vi.mocked(chrome.runtime.sendMessage).mock.calls.filter(([m]) => (m as { type: string }).type === 'SITE_MOVIE:SET_STATUS');
async function tick() { await vi.advanceTimersByTimeAsync(20); }
function start() {
  history.replaceState(null, '', `/dm75/cn/${EXTERNAL_ID}`);
  document.body.innerHTML = detail(location.href);
  const target = selectContentRuntime(settings, { url: location.href, document, pageInstanceId: 'gate-missav' });
  if (target.kind !== 'site') throw new Error('Expected MissAV content');
  dispose = startSiteContent(settings, target);
}

beforeEach(() => {
  vi.useFakeTimers();
  document.head.innerHTML = ''; document.documentElement.lang = 'zh-Hans';
  settings = structuredClone(DEFAULT_SETTINGS);
  settings.userExperience.enableSourceInfoPanel = true; // 2026-11-22 面板默认关；本文件锁访问录入主开关粒度，显式开面板
  settings.routes.missav = { primary: 'https://missav.ws', alternatives: [] };
  settings.routes.javdb = { primary: 'https://javdb.com', alternatives: [] };
  settings.emby.recognitionEnabled = false;
  vi.mocked(getSettings).mockImplementation(async () => settings);
  vi.mocked(chrome.runtime.sendMessage).mockImplementation((message, callback) => {
    const m = message as { type: string; ref?: { externalId: string }; movies?: Array<Record<string, unknown>> };
    if (m.type === 'SOURCE_MOVIE:CAPTURE') callback?.({ success: true, heads: (m.movies ?? []).map(input => ({ ...input, revision: 1, observedAt: 1 })) });
    else if (m.type === 'SITE_MOVIE:GET') callback?.({ success: true, movie: { ref: m.ref, status: 'untracked', isFavorite: false, bindingRevision: 0, authority: { kind: 'local' }, updatedAt: 0 } });
    else callback?.({ success: true });
  });
});
afterEach(() => {
  dispose?.(); dispose = undefined; vi.useRealTimers();
  document.body.replaceChildren(); document.head.innerHTML = '';
  history.replaceState(null, '', '/cn');
});

describe('访问录入主开关 × 来源资料 capture（MissAV）', () => {
  it('主开默认开：MissAV 详情 capture、面板、状态行照录（零变化硬闸基线）', async () => {
    start(); await tick();
    expect(captureCalls()).toHaveLength(1);
    expect(panel()?.textContent).toContain('已保存');
    expect(statusCalls()).toHaveLength(1);
  });

  it('主开关闭：MissAV 详情零 capture、不注入面板、状态行不写', async () => {
    settings.userExperience.enableVisitRecording = false;
    start(); await tick();
    expect(captureCalls()).toHaveLength(0);
    expect(panel()).toBeUndefined();
    expect(statusCalls()).toHaveLength(0);
  });
});
