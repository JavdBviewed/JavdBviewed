/**
 * @file javbusDetailStateButtons.test.ts
 * @description 详情页快捷按钮四状态（F8）：四状态读记录渲染开/关；点击写入对应路径
 *              （已看/收藏/已下载走番号库记录、屏蔽走内容过滤黑名单，服务全 mock）；
 *              主开关/子开关关时撤除；与演员备注徽章并存不遮挡。
 * @module tests/dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import { STATE } from '../../apps/extension/src/features/contentState';
import { createDetailStateButtonsController, type DetailStateButtonsController } from '../../apps/extension/src/features/videoDetail/stateButtons';
import { sendRuntimeMessage } from '../../apps/extension/src/platform/browser/runtimeMessages';
import { showToast } from '../../apps/extension/src/platform/browser/toast';
import { getSettings, getValue, saveSettings } from '../../apps/extension/src/utils/storage';
import { contentFilterManager } from '../../apps/extension/src/features/contentFilter';
import { DEFAULT_SETTINGS, STORAGE_KEYS } from '../../apps/extension/src/utils/config';
import type { ExtensionSettings, KeywordFilterRule, VideoRecord } from '../../apps/extension/src/types';

vi.mock('../../apps/extension/src/platform/browser/runtimeMessages', () => ({
  sendRuntimeMessage: vi.fn(),
}));
vi.mock('../../apps/extension/src/platform/browser/toast', () => ({
  showToast: vi.fn(),
}));
vi.mock('../../apps/extension/src/utils/storage', () => ({
  getSettings: vi.fn(),
  getValue: vi.fn(),
  saveSettings: vi.fn(),
}));

const sendRuntimeMessageMock = vi.mocked(sendRuntimeMessage);
const showToastMock = vi.mocked(showToast);
const getSettingsMock = vi.mocked(getSettings);
const getValueMock = vi.mocked(getValue);
const saveSettingsMock = vi.mocked(saveSettings);

const VIDEO_ID = 'SSIS-795';

let settings: ExtensionSettings;
let currentRecord: VideoRecord | undefined;
let controller: DetailStateButtonsController;
let updateKeywordRulesSpy: MockInstance;

/** 微任务队列排空：点击写入与记录异步加载都走 Promise。 */
async function flushAsync(times = 8): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    await Promise.resolve();
  }
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** JavBus 详情夹具：标题行 .container > h3 + 信息区 .movie（与站点适配器声明面同构）。 */
function mountDetailPage(): HTMLElement {
  window.history.pushState({}, '', `/v/${VIDEO_ID}`);
  document.body.innerHTML = `
    <div class="container">
      <h3>${VIDEO_ID} 三上悠亜</h3>
      <div class="row movie">
        <div class="info"><p><span class="header">識別碼:</span> <span>${VIDEO_ID}</span></p></div>
      </div>
    </div>
  `;
  const heading = document.querySelector<HTMLElement>('.container > h3');
  if (!heading) throw new Error('标题行未挂载');
  return heading;
}

function baseRecord(over: Partial<VideoRecord> = {}): VideoRecord {
  return {
    id: VIDEO_ID,
    title: `${VIDEO_ID} 三上悠亜`,
    status: 'browsed',
    tags: [],
    createdAt: 1,
    updatedAt: 1,
    ...over,
  };
}

function buttons(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('.jdb-detail-state-btn'));
}

function button(state: string): HTMLElement | undefined {
  return document.querySelector<HTMLElement>(`.jdb-detail-state-btn[data-state="${state}"]`);
}

function container(): HTMLElement | null {
  return document.getElementById('jdb-detail-state-buttons');
}

/** 屏蔽规则形态断言辅助：当前设置里的黑名单规则集合。 */
function blockRules(): KeywordFilterRule[] {
  const cf = settings.contentFilter as { keywordRules?: KeywordFilterRule[] } | undefined;
  return Array.isArray(cf?.keywordRules) ? cf?.keywordRules ?? [] : [];
}

beforeEach(() => {
  settings = structuredClone(DEFAULT_SETTINGS);
  settings.videoEnhancement = { enabled: true, enableVideoFavoriteRating: true };
  currentRecord = undefined;
  STATE.settings = settings;
  mountDetailPage();

  getSettingsMock.mockImplementation(async () => settings);
  getValueMock.mockImplementation(async (key: string) =>
    (key === STORAGE_KEYS.SETTINGS ? settings : undefined) as never);
  saveSettingsMock.mockImplementation(async (next: ExtensionSettings) => {
    settings = next;
  });
  sendRuntimeMessageMock.mockImplementation(async (message: { type?: string; payload?: { record?: VideoRecord } }) => {
    if (message?.type === 'DB:VIEWED_GET') return { success: true, record: currentRecord };
    if (message?.type === 'DB:VIEWED_PUT') {
      currentRecord = message.payload?.record;
      return { success: true };
    }
    return { success: true };
  });
  updateKeywordRulesSpy = vi.spyOn(contentFilterManager, 'updateKeywordRules');

  controller = createDetailStateButtonsController({ settings });
});

afterEach(() => {
  controller.dispose();
  STATE.settings = null;
  document.body.innerHTML = '';
});

describe('四状态读记录渲染开/关', () => {
  it('记录三维命中 + 屏蔽规则命中时四枚按钮均为开启态（状态色填充白字）', async () => {
    currentRecord = baseRecord({ status: 'viewed', isFavorite: true, downloadedAt: 123 });
    settings.contentFilter = { enabled: true, keywordRules: [{
      id: 'detail-state-block-SSIS-795', name: '隐藏: SSIS-795', keyword: VIDEO_ID,
      isRegex: false, caseSensitive: true, action: 'hide', enabled: true, fields: ['video-code'],
    }] };

    controller.update();
    await flushAsync();

    expect(buttons().map(b => b.dataset.state)).toEqual(['block', 'favorite', 'downloaded', 'viewed']);
    const expectedColors: Record<string, string> = {
      block: 'rgb(204, 0, 0)', favorite: 'rgb(245, 166, 35)', downloaded: 'rgb(46, 125, 50)', viewed: 'rgb(21, 101, 192)',
    };
    for (const [state, color] of Object.entries(expectedColors)) {
      const btn = button(state);
      expect(btn?.classList.contains('is-on'), `${state} 应为开启态`).toBe(true);
      expect(btn?.getAttribute('aria-pressed')).toBe('true');
      expect(btn?.style.background).toBe(color);
      expect(btn?.style.color).toBe('rgb(255, 255, 255)');
    }
  });

  it('无记录且无屏蔽规则时四枚按钮均为关闭态（白底描边墨字）', async () => {
    controller.update();
    await flushAsync();

    for (const state of ['block', 'favorite', 'downloaded', 'viewed']) {
      const btn = button(state);
      expect(btn?.classList.contains('is-on'), `${state} 应为关闭态`).toBe(false);
      expect(btn?.getAttribute('aria-pressed')).toBe('false');
      expect(btn?.style.background).toBe('');
      expect(btn?.style.color).toBe('');
    }
  });
});

describe('点击写入对应路径（mock 服务）', () => {
  it('已看：写入 status=viewed，再点取消回 untracked', async () => {
    controller.update();
    await flushAsync();

    button('viewed')?.click();
    await flushAsync();
    expect(currentRecord?.status).toBe('viewed');
    expect(button('viewed')?.classList.contains('is-on')).toBe(true);
    expect(showToastMock).toHaveBeenCalledWith('已标记为已看', 'success');

    button('viewed')?.click();
    await flushAsync();
    expect(currentRecord?.status).toBe('untracked');
    expect(button('viewed')?.classList.contains('is-on')).toBe(false);
  });

  it('收藏：写入 isFavorite 与 favoritedAt，再点取消', async () => {
    controller.update();
    await flushAsync();

    button('favorite')?.click();
    await flushAsync();
    expect(currentRecord?.isFavorite).toBe(true);
    expect(typeof currentRecord?.favoritedAt).toBe('number');
    expect(button('favorite')?.classList.contains('is-on')).toBe(true);

    button('favorite')?.click();
    await flushAsync();
    expect(currentRecord?.isFavorite).toBe(false);
    expect(button('favorite')?.classList.contains('is-on')).toBe(false);
  });

  it('已下载：写入 downloadedAt 时间戳，再点取消', async () => {
    controller.update();
    await flushAsync();

    button('downloaded')?.click();
    await flushAsync();
    expect(typeof currentRecord?.downloadedAt).toBe('number');
    expect((currentRecord?.downloadedAt ?? 0) > 0).toBe(true);
    expect(button('downloaded')?.classList.contains('is-on')).toBe(true);

    button('downloaded')?.click();
    await flushAsync();
    expect(currentRecord?.downloadedAt).toBeUndefined();
    expect(button('downloaded')?.classList.contains('is-on')).toBe(false);
  });

  it('屏蔽：内容过滤黑名单追加 keyword=番号 的 hide 规则并即时生效，再点移除', async () => {
    controller.update();
    await flushAsync();

    button('block')?.click();
    await flushAsync();
    const rules = blockRules();
    expect(rules.some(r => r.keyword === VIDEO_ID && r.action === 'hide' && r.fields?.[0] === 'video-code')).toBe(true);
    expect(updateKeywordRulesSpy).toHaveBeenCalledWith(rules);
    expect(button('block')?.classList.contains('is-on')).toBe(true);
    expect(showToastMock).toHaveBeenCalledWith(`已屏蔽 ${VIDEO_ID}（列表页隐藏）`, 'success');

    button('block')?.click();
    await flushAsync();
    expect(blockRules().some(r => r.keyword === VIDEO_ID)).toBe(false);
    expect(button('block')?.classList.contains('is-on')).toBe(false);
  });

  it('无记录时点击已看：按标题行文本新建记录（title 取番号+标题）', async () => {
    controller.update();
    await flushAsync();

    button('viewed')?.click();
    await flushAsync();
    expect(currentRecord?.id).toBe(VIDEO_ID);
    expect(currentRecord?.title).toContain(VIDEO_ID);
    expect(currentRecord?.status).toBe('viewed');
    expect(Array.isArray(currentRecord?.tags)).toBe(true);
    expect(typeof currentRecord?.createdAt).toBe('number');
  });
});

describe('主开关/子开关关时撤除', () => {
  it('主开关 videoEnhancement.enabled 关闭 → 按钮撤除；恢复后重新渲染', async () => {
    controller.update();
    await flushAsync();
    expect(container()).not.toBeNull();

    STATE.settings = { ...settings, videoEnhancement: { enabled: false, enableVideoFavoriteRating: true } };
    controller.update();
    await flushAsync();
    expect(container()).toBeNull();

    STATE.settings = settings;
    controller.update();
    await flushAsync();
    expect(container()).not.toBeNull();
  });

  it('子开关 enableVideoFavoriteRating 关闭 → 按钮撤除（configure 与 update 两路径）', async () => {
    controller.update();
    await flushAsync();
    expect(container()).not.toBeNull();

    // 路径一：installer reconfigure 送达新代际（设置变更先于页面更新到达）。
    controller.configure({ ...settings, videoEnhancement: { enabled: true, enableVideoFavoriteRating: false } });
    expect(container()).toBeNull();

    // 路径二：子开关关时页面更新——STATE.settings 为活源，update 以其为准。
    STATE.settings = { ...settings, videoEnhancement: { enabled: true, enableVideoFavoriteRating: false } };
    controller.update();
    await flushAsync();
    expect(container()).toBeNull();

    controller.configure(settings);
    expect(container()).not.toBeNull();
  });
});

describe('与演员备注徽章并存不遮挡', () => {
  it('徽章与按钮同宿主时类名不冲突、按钮为常规文档流（非绝对定位）、且插在标题行之后', async () => {
    const heading = document.querySelector<HTMLElement>('.container > h3');
    if (!heading) throw new Error('标题行未挂载');
    // 演员备注徽章：与按钮同挂标题行宿主（.container），模拟共存场景。
    const badge = document.createElement('span');
    badge.className = 'jdb-actor-remarks-inline';
    badge.textContent = '备注';
    heading.parentElement?.insertBefore(badge, heading.nextSibling);

    controller.update();
    await flushAsync();

    const row = container();
    expect(row).not.toBeNull();
    expect(document.querySelector('.jdb-actor-remarks-inline')).not.toBeNull();
    // 插入位置：标题行之后（徽章被顺次推开，两者同为块级/行内流，互不覆盖）。
    expect(heading.nextSibling).toBe(row);
    // 类名不冲突：按钮行类名集合与徽章类名无交集。
    const rowClasses = row?.classList.value.split(/\s+/).filter(Boolean) ?? [];
    expect(rowClasses.some(cls => cls === 'jdb-actor-remarks-inline')).toBe(false);
    // 定位不遮挡：按钮行为常规文档流，不落绝对/固定/粘附定位（jsdom 未声明时为空串）。
    const position = row ? window.getComputedStyle(row).position : '';
    expect(['absolute', 'fixed', 'sticky'].includes(position)).toBe(false);
  });
});

describe('宿主锚点', () => {
  it('无绑定页时按 DOM 兜底找到 JavBus 标题行并插在其后', async () => {
    const heading = document.querySelector<HTMLElement>('.container > h3');
    if (!heading) throw new Error('标题行未挂载');
    controller.update();
    await flushAsync();

    const row = container();
    expect(row).not.toBeNull();
    expect(heading.nextSibling).toBe(row);
    expect(row?.parentElement?.classList.contains('container')).toBe(true);
  });
});
