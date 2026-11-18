/**
 * @file titleTranslationRuntime.test.ts
 * @description WP-B2 #14 智能标题翻译装配闸：titleTranslation installer 在 JavBus/MissAV 详情页
 *              以 binding 标题宿主（JavBus .container>h3 / MissAV h1）为注入点，
 *              翻译服务沿用 JavDB 口径（traditional=translateText / ai=translateTextWithAI，均为 mock，零外联）；
 *              append/replace 显示模式、缓存幂等、currentTitle 子闸、AI 前置校验、总闸关闭撤销逐一锁定。
 *              JavDB 侧由遗留 videoDetail/enhancer 链路承担（assembleOn 排除，装配序由 siteContentAssemblyLock 锁定）。
 * @module tests/dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startSiteContent } from '../../apps/extension/src/apps/content/siteContent';
import { createContentSiteRegistry } from '../../apps/extension/src/apps/shared/siteRegistry';
import { DEFAULT_SETTINGS } from '../../apps/extension/src/utils/config';
import { getSettings } from '../../apps/extension/src/utils/storage';
import { showToast } from '../../apps/extension/src/platform/browser/toast';
// 整模块替换：真实 features/dataAggregator 单例在 jsdom 装配链会拉起重型初始化（AIService/log controller），
// 与 fake timers 交织导致 worker 收集阶段偶发挂死；测试目标是 installer 的调用协议，模块 mock 更干净且零外联。
vi.mock('../../apps/extension/src/features/dataAggregator', () => ({
  defaultDataAggregator: {
    translateText: vi.fn(),
    translateTextWithAI: vi.fn(),
    updateConfig: vi.fn(),
    updateAITranslatorConfig: vi.fn(),
  },
}));
import { defaultDataAggregator } from '../../apps/extension/src/features/dataAggregator';

vi.mock('../../apps/extension/src/utils/storage', () => ({ getSettings: vi.fn() }));
vi.mock('../../apps/extension/src/platform/browser/toast', () => ({ showToast: vi.fn() }));

const TRANSLATED = '中文标题译文';
const NODE = '.enhanced-translation';

const javbusDetailMarkup = (code = 'ABC-001', title = 'Test Title') => `<div class="container"><h3>${code} ${title}</h3><div class="movie"><div class="info"><p><span class="header">識別碼:</span> <span>${code}</span></p><p><span class="header">發行日期:</span> 2026-01-01</p></div></div></div>`;
const javbusListMarkup = '<div id="waterfall"><div class="item"><a class="movie-box" href="/ABC-001"><div class="photo-info"><date>ABC-001</date></div></a></div></div>';

function missavDetailMarkup(path: string) {
  const canonical = `${window.location.origin}${path}`;
  const rows = [
    '<div class="text-secondary"><span>发行日期:</span><time datetime="2025-01-02">2025-01-02</time></div>',
    '<div class="text-secondary"><span>番号:</span><span class="font-medium">ABC-001</span></div>',
    '<div class="text-secondary"><span>标题:</span><span class="font-medium">Synthetic title</span></div>',
  ].join('');
  return `<link rel="canonical" href="${canonical}"><meta property="og:type" content="video.other"><meta property="og:image" content="https://fourhoi.com/sample/cover.jpg"><div class="flex"><div class="flex-1 order-first"><video data-poster="https://fourhoi.com/sample/cover.jpg"></video><div class="mt-4"><h1 class="text-base lg:text-lg text-nord6">ABC-001 Synthetic title</h1></div><div class="space-y-2">${rows}</div></div></div>`;
}

let current: any;
let dispose: (() => void) | undefined;
const agg = defaultDataAggregator as unknown as {
  translateText: ReturnType<typeof vi.fn>;
  translateTextWithAI: ReturnType<typeof vi.fn>;
  updateConfig: ReturnType<typeof vi.fn>;
  updateAITranslatorConfig: ReturnType<typeof vi.fn>;
};

function buildSettings(site: 'javbus' | 'missav', mutate?: (s: any) => void) {
  const value = structuredClone(DEFAULT_SETTINGS);
  const origin = window.location.origin;
  const hosts: Record<string, string> = { javbus: 'https://www.javbus.com', javdb: 'https://javdb.com', missav: 'https://missav.ws' };
  for (const key of ['javbus', 'javdb', 'missav'] as const) {
    value.routes[key] = { primary: key === site ? origin : hosts[key], alternatives: [] };
  }
  value.dataEnhancement.enableTranslation = true;
  mutate?.(value);
  return value;
}

async function start(site: 'javbus' | 'missav', path: string, markup: string, settings?: any) {
  dispose?.(); dispose = undefined;
  history.replaceState(null, '', path);
  document.body.innerHTML = markup;
  current = settings ?? buildSettings(site);
  vi.mocked(getSettings).mockResolvedValue(current);
  const page = createContentSiteRegistry(current).parse({ url: location.href, document, pageInstanceId: `tt-${site}-${path}` });
  expect(page.snapshot.kind).toBe('detail');
  dispose = startSiteContent(current, { kind: 'site', page });
  await vi.advanceTimersByTimeAsync(0);
}

async function sendSettingsUpdated(next: any) {
  current = next;
  vi.mocked(getSettings).mockResolvedValue(next);
  listener?.({ type: 'settings-updated' });
  await vi.advanceTimersByTimeAsync(0);
}

let listener: ((message: { type?: string }) => void) | undefined;

describe('titleTranslation runtime (WP-B2 #14 智能标题翻译)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    listener = undefined;
    vi.mocked(chrome.runtime.onMessage.addListener).mockImplementation((fn) => { listener = fn as never; return true; });
    vi.mocked(showToast).mockReset();
    agg.translateText.mockReset().mockImplementation(async (text: string) => ({ success: true, source: 'mock', data: { translatedText: `译:${text}` } }));
    agg.translateTextWithAI.mockReset().mockImplementation(async (text: string) => ({ success: true, source: 'mock', data: { translatedText: `AI译:${text}` } }));
    agg.updateConfig.mockReset().mockImplementation(() => undefined);
    agg.updateAITranslatorConfig.mockReset().mockImplementation(() => undefined);
  });
  afterEach(() => {
    dispose?.(); dispose = undefined;
    vi.useRealTimers();
    document.body.replaceChildren();
    history.replaceState(null, '', '/');
  });

  it('javbus 详情 traditional：装配即按设置配翻译服务；译文以 append 契约挂 h3 之后，原文取去番号标题', async () => {
    await start('javbus', '/ABC-001', javbusDetailMarkup('ABC-001', 'Test Title'));
    const cfg = vi.mocked(agg.updateConfig).mock.calls.at(-1)?.[0] as any;
    expect(cfg.sources.translator.enabled).toBe(true);
    expect(cfg.sources.translator.service).toBe('google');
    expect(cfg.sources.blogJav.enabled).toBe(false);
    expect(agg.translateText).toHaveBeenCalledWith('Test Title');
    const node = document.querySelector<HTMLElement>('.container ' + NODE);
    expect(node).toBeTruthy();
    expect(node!.querySelector('[data-translation-label]')?.textContent).toBe('中文翻译');
    expect(node!.querySelector('[data-translation-content]')?.textContent).toBe('译:Test Title');
    expect(node!.getAttribute('data-original-title')).toBe('Test Title');
    const h3 = document.querySelector('.container > h3');
    expect(Array.from(h3!.parentElement!.children).indexOf(node!)).toBe(Array.from(h3!.parentElement!.children).indexOf(h3!) + 1);
  });

  it('缓存与幂等：同题二次装配只出一次节点；重复 settings-updated 不重复请求', async () => {
    await start('javbus', '/ABC-001', javbusDetailMarkup('ABC-001', 'Dup Title'));
    expect(document.querySelectorAll(NODE)).toHaveLength(1);
    await sendSettingsUpdated(buildSettings('javbus'));
    await sendSettingsUpdated(buildSettings('javbus'));
    expect(document.querySelectorAll(NODE)).toHaveLength(1);
    expect(agg.translateText).toHaveBeenCalledTimes(1);
  });

  it('replace 模式：标题宿主换为「番号 译文」；总闸关闭撤销恢复原文', async () => {
    await start('javbus', '/ABC-001', javbusDetailMarkup('ABC-001', 'Rep Title'), buildSettings('javbus', s => { s.translation.displayMode = 'replace'; }));
    const h3 = document.querySelector('.container > h3')!;
    expect(h3.textContent).toBe('ABC-001 译:Rep Title');
    expect(document.querySelector(NODE)).toBeFalsy();
    // 自我回声防护：注入触发的 pageObservation 重 parse 不得把译文当原文再译（否则无限循环）
    expect(h3.getAttribute('data-jdb-title-translated')).toBe('译:Rep Title');
    await vi.advanceTimersByTimeAsync(1000);
    expect(agg.translateText).toHaveBeenCalledTimes(1);
    expect(h3.textContent).toBe('ABC-001 译:Rep Title');
    await sendSettingsUpdated(buildSettings('javbus', s => { s.translation.displayMode = 'replace'; s.dataEnhancement.enableTranslation = false; }));
    expect(h3.textContent).toBe('ABC-001 Rep Title');
    expect(h3.getAttribute('data-jdb-title-translated')).toBeNull();
  });

  it('missav 详情：注入挂 h1 之后（.mt-4 内），原文取标题字段', async () => {
    await start('missav', '/dm75/cn/abc-001', missavDetailMarkup('/dm75/cn/abc-001'));
    expect(agg.translateText).toHaveBeenCalledWith('Synthetic title');
    const node = document.querySelector<HTMLElement>('.mt-4 ' + NODE);
    expect(node?.querySelector('[data-translation-content]')?.textContent).toBe('译:Synthetic title');
    const h1 = document.querySelector('.mt-4 > h1');
    expect(h1!.nextElementSibling).toBe(node);
  });

  it('子闸 currentTitle=false 不注入；ai provider 缺 AI 前置条件时不请求并提示（沿用 JavDB 文案）', async () => {
    await start('javbus', '/ABC-001', javbusDetailMarkup('ABC-001', 'Off Title'), buildSettings('javbus', s => { s.translation.targets.currentTitle = false; }));
    expect(document.querySelector(NODE)).toBeFalsy();
    expect(agg.translateText).not.toHaveBeenCalled();

    await start('javbus', '/ABC-002', javbusDetailMarkup('ABC-002', 'Ai Title'), buildSettings('javbus', s => { s.translation.provider = 'ai'; }));
    expect(agg.translateTextWithAI).not.toHaveBeenCalled();
    expect(document.querySelector(NODE)).toBeFalsy();
    expect(vi.mocked(showToast)).toHaveBeenCalledWith('标题翻译失败：AI 功能未启用，请在"AI 设置"中开启', 'error');
    // 配置层逐字跟 JavDB 口径（provider==='ai'&&enableTranslation 即 enabled:true），差异全在渲染端前置校验拦截
    expect((agg.updateAITranslatorConfig.mock.calls.at(-1)?.[0] as any)?.enabled).toBe(true);

    await start('javbus', '/ABC-003', javbusDetailMarkup('ABC-003', 'Ai Ok'), buildSettings('javbus', s => {
      s.translation.provider = 'ai';
      s.ai = { ...s.ai, enabled: true, apiKey: 'sk-test', selectedModel: 'gpt-test' };
    }));
    expect(agg.translateTextWithAI).toHaveBeenCalledWith('Ai Ok');
    expect(document.querySelector('[data-translation-content]')?.textContent).toBe('AI译:Ai Ok');
  });

  it('默认（enableTranslation=false）零注入零配置副作用之外的请求；列表页不装配；dispose 撤销注入', async () => {
    await start('javbus', '/ABC-001', javbusDetailMarkup('ABC-001', 'Base'), (() => { const s = buildSettings('javbus'); s.dataEnhancement.enableTranslation = false; return s; })());
    expect(document.querySelector(NODE)).toBeFalsy();
    expect(agg.translateText).not.toHaveBeenCalled();

    dispose?.(); dispose = undefined;
    history.replaceState(null, '', '/');
    document.body.innerHTML = javbusListMarkup;
    const listSettings = buildSettings('javbus');
    vi.mocked(getSettings).mockResolvedValue(listSettings);
    const page = createContentSiteRegistry(listSettings).parse({ url: location.href, document, pageInstanceId: 'tt-list' });
    expect(page.snapshot.kind).toBe('list');
    dispose = startSiteContent(listSettings, { kind: 'site', page });
    await vi.advanceTimersByTimeAsync(0);
    expect(document.querySelector(NODE)).toBeFalsy();

    await start('javbus', '/ABC-001', javbusDetailMarkup('ABC-001', 'Clean Title'));
    expect(document.querySelectorAll(NODE)).toHaveLength(1);
    dispose?.(); dispose = undefined;
    expect(document.querySelector(NODE)).toBeFalsy();
  });
});
