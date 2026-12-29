/**
 * @file sourceCardLibraryBadges.test.ts
 * @description 源站列表卡片入库状态胶囊 DOM 行为：三态、开关、高亮、链接、重复渲染
 * @module tests/dom
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { STATE } from '../../apps/extension/src/features/contentState';
import {
  clearLibraryStatusBadges,
  renderLibraryStatusBadges,
} from '../../apps/extension/src/features/embyLibrary/content/statusBadges';

const BADGE_CSS_PATH = path.join(
  __dirname,
  '../../apps/extension/src/features/embyLibrary/content/libraryStatusBadges.css',
);

const embyServer = {
  id: 'emby-main',
  type: 'emby',
  name: 'Main Emby',
  url: 'http://emby.local:8096',
  apiKey: 'secret',
  enabled: true,
};

const jellyfinServer = {
  id: 'jf-main',
  type: 'jellyfin',
  name: 'Main Jellyfin',
  url: 'http://jellyfin.local:8096',
  apiKey: 'secret',
  enabled: true,
};

function embyEntry(code: string): Record<string, unknown> {
  return {
    serverType: 'emby',
    serverName: 'Main Emby',
    serverUrl: 'http://emby.local:8096',
    itemId: `emby-${code}`,
    serverId: 'emby-server',
    itemName: `${code}.mkv`,
    updatedAt: 100,
  };
}

function jellyfinEntry(code: string): Record<string, unknown> {
  return {
    serverType: 'jellyfin',
    serverName: 'Main Jellyfin',
    serverUrl: 'http://jellyfin.local:8096',
    itemId: `jf-${code}`,
    serverId: 'jf-server',
    itemName: `${code}.mkv`,
    updatedAt: 100,
  };
}

function makeContainer(): HTMLElement {
  const container = document.createElement('div');
  container.className = 'tags has-addons';
  document.body.appendChild(container);
  return container;
}

function render(container: HTMLElement, code: string): void {
  renderLibraryStatusBadges(container, code, 'list');
}

describe('源站列表卡片入库状态胶囊', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    STATE.settings = {
      emby: {
        mediaServers: [embyServer, jellyfinServer],
        libraryStatus: { enabled: true, showOnList: true, showOnDetail: true },
      },
    } as any;
    STATE.embyLibraryState = {
      entries: {
        'ABC-001': [embyEntry('ABC-001')],
        'ABC-002': [jellyfinEntry('ABC-002')],
      },
      updatedAt: 100,
    } as any;
  });

  it('按服务器配置与索引渲染 已入库 / 未入库，未配置类型渲染 未添加', () => {
    const inLibrary = makeContainer();
    render(inLibrary, 'ABC-001');
    const inPills = Array.from(inLibrary.querySelectorAll<HTMLElement>('.emby-library-status-tag'));
    expect(inPills.map((pill) => pill.textContent)).toEqual(['Emby已入库', 'Jellyfin未入库']);
    expect(inPills[0].classList.contains('emby-library-state-in_library')).toBe(true);
    expect(inPills[0].dataset.libraryState).toBe('in_library');
    expect(inPills[0].tagName).toBe('A');
    expect((inPills[0] as HTMLAnchorElement).href)
      .toBe('http://emby.local:8096/web/index.html#!/item?id=emby-ABC-001&serverId=emby-server');
    expect(inPills[1].classList.contains('emby-library-state-not_in_library')).toBe(true);
    expect(inPills[1].tagName).toBe('SPAN');

    (STATE.settings as any).emby.mediaServers = [embyServer];
    const withNotAdded = makeContainer();
    render(withNotAdded, 'ABC-003');
    const notAddedPills = Array.from(withNotAdded.querySelectorAll<HTMLElement>('.emby-library-status-tag'));
    expect(notAddedPills.map((pill) => pill.textContent)).toEqual(['Emby未入库', 'Jellyfin未添加']);
    expect(notAddedPills[1].classList.contains('emby-library-state-not_added')).toBe(true);
    expect(notAddedPills[1].dataset.libraryState).toBe('not_added');
  });

  it('已入库命中高亮态：类名 + 跳转链接 + 数据标记', () => {
    const container = makeContainer();
    render(container, 'ABC-002');
    const jf = container.querySelector<HTMLAnchorElement>('.emby-library-status-jellyfin');
    expect(jf?.textContent).toBe('Jellyfin已入库');
    expect(jf?.classList.contains('emby-library-state-in_library')).toBe(true);
    expect(jf?.dataset.embyLibraryServerType).toBe('jellyfin');
    expect(jf?.href)
      .toBe('http://jellyfin.local:8096/web/index.html#!/details?id=jf-ABC-002&serverId=jf-server');
  });

  it('胶囊显示 Emby / Jellyfin 官方品牌 Logo 字形', () => {
    const container = makeContainer();
    render(container, 'ABC-001');
    const embyIcon = container.querySelector('.emby-library-status-emby .emby-library-state-icon');
    const jfIcon = container.querySelector('.emby-library-status-jellyfin .emby-library-state-icon');
    expect(embyIcon?.getAttribute('viewBox')).toBe('0 0 24 24');
    expect(jfIcon?.getAttribute('viewBox')).toBe('0 0 24 24');
    expect(embyIcon?.querySelector('path')?.getAttribute('d')).toContain('M11.041 0');
    expect(jfIcon?.querySelector('path')?.getAttribute('d')).toContain('M12 .002');
  });

  it('开关关闭（总开关 / 列表页开关）时清空且不渲染', () => {
    const container = makeContainer();
    render(container, 'ABC-001');
    expect(container.querySelectorAll('.emby-library-status-tag')).toHaveLength(2);

    (STATE.settings as any).emby.libraryStatus.enabled = false;
    render(container, 'ABC-001');
    expect(container.querySelector('.emby-library-status-tag')).toBeNull();

    (STATE.settings as any).emby.libraryStatus = { enabled: true, showOnList: false };
    (STATE.settings as any).libraryMatchStatus = { enabled: true, sources: { emby: true } };
    render(container, 'ABC-001');
    expect(container.querySelector('.emby-library-status-tag')).toBeNull();
  });

  it('聚合开关关闭 Emby 来源时不渲染', () => {
    (STATE.settings as any).emby.libraryStatus = { enabled: false, showOnList: true };
    (STATE.settings as any).libraryMatchStatus = {
      enabled: true,
      sources: { emby: false, drive115: true },
    };
    const container = makeContainer();
    render(container, 'ABC-001');
    expect(container.querySelector('.emby-library-status-tag')).toBeNull();
  });

  it('重复处理不重复渲染；索引更新后同容器刷新为新状态', () => {
    const container = makeContainer();
    render(container, 'ABC-001');
    render(container, 'ABC-001');
    render(container, 'ABC-001');
    expect(container.querySelectorAll('.emby-library-status-tag')).toHaveLength(2);

    // 原先 Jellyfin 未入库；索引刷新后命中 → 同容器从 未入库 变为 已入库
    const before = container.querySelector('.emby-library-status-jellyfin');
    expect(before?.textContent).toBe('Jellyfin未入库');
    (STATE.embyLibraryState as any).entries['ABC-001'].push(jellyfinEntry('ABC-001'));
    render(container, 'ABC-001');
    const after = container.querySelectorAll<HTMLElement>('.emby-library-status-tag');
    expect(after).toHaveLength(2);
    expect(after[1].textContent).toBe('Jellyfin已入库');
    expect(after[1].classList.contains('emby-library-state-in_library')).toBe(true);
  });

  it('仅显示已入库开启且未命中：不渲染任何胶囊（未入库与未添加都不出）', () => {
    (STATE.settings as any).emby.libraryStatus.onlyShowInLibraryOnList = true;

    // 两台均已配置但索引未命中 → 未入库也不显示
    const missContainer = makeContainer();
    render(missContainer, 'ABC-003');
    expect(missContainer.querySelector('.emby-library-status-tag')).toBeNull();

    // 只配置 Emby，Jellyfin 为未添加 → 同样不显示
    (STATE.settings as any).emby.mediaServers = [embyServer];
    const notAddedContainer = makeContainer();
    render(notAddedContainer, 'ABC-003');
    expect(notAddedContainer.querySelector('.emby-library-status-tag')).toBeNull();
  });

  it('仅显示已入库开启且命中 Emby：只出 Emby已入库 胶囊，保留链接与数据标记', () => {
    (STATE.settings as any).emby.libraryStatus.onlyShowInLibraryOnList = true;
    const container = makeContainer();
    render(container, 'ABC-001');

    const pills = Array.from(container.querySelectorAll<HTMLElement>('.emby-library-status-tag'));
    expect(pills).toHaveLength(1);
    const emby = pills[0] as HTMLAnchorElement;
    expect(emby.textContent).toBe('Emby已入库');
    expect(emby.tagName).toBe('A');
    expect(emby.classList.contains('emby-library-state-in_library')).toBe(true);
    expect(emby.classList.contains('emby-library-status-emby')).toBe(true);
    expect(emby.dataset.libraryState).toBe('in_library');
    expect(emby.dataset.embyLibraryServerType).toBe('emby');
    expect(emby.dataset.embyLibraryItemId).toBe('emby-ABC-001');
    expect(emby.href)
      .toBe('http://emby.local:8096/web/index.html#!/item?id=emby-ABC-001&serverId=emby-server');
    expect(container.querySelector('.emby-library-status-jellyfin')).toBeNull();
  });

  it('仅显示已入库开启时保留已入库条目的观看徽标与顺序', () => {
    (STATE.settings as any).emby.libraryStatus.onlyShowInLibraryOnList = true;
    (STATE.embyLibraryState as any).entries['ABC-001'][0].userData = {
      played: false,
      positionTicks: 100,
      runtimeTicks: 1000,
      percent: 50,
      lastPlayedAt: 100,
    };
    const container = makeContainer();
    render(container, 'ABC-001');

    const tags = Array.from(container.querySelectorAll<HTMLElement>('.emby-library-status-tag'));
    expect(tags.map((tag) => tag.textContent)).toEqual(['Emby已入库', '在看 50%']);
    expect(tags[1].dataset.embyLibraryWatchState).toBe('in_progress');
    expect(container.querySelector('.emby-library-status-jellyfin')).toBeNull();
  });

  it('仅显示已入库为 false / undefined 时恢复完整三态', () => {
    (STATE.settings as any).emby.libraryStatus.onlyShowInLibraryOnList = false;
    const offContainer = makeContainer();
    render(offContainer, 'ABC-001');
    expect(Array.from(offContainer.querySelectorAll('.emby-library-status-tag'))
      .map((pill) => pill.textContent)).toEqual(['Emby已入库', 'Jellyfin未入库']);

    delete (STATE.settings as any).emby.libraryStatus.onlyShowInLibraryOnList;
    const undefinedContainer = makeContainer();
    render(undefinedContainer, 'ABC-001');
    expect(Array.from(undefinedContainer.querySelectorAll('.emby-library-status-tag'))
      .map((pill) => pill.textContent)).toEqual(['Emby已入库', 'Jellyfin未入库']);
  });

  it('仅显示已入库开启时重复渲染不重复，索引更新后按新状态刷新', () => {
    (STATE.settings as any).emby.libraryStatus.onlyShowInLibraryOnList = true;
    const container = makeContainer();
    render(container, 'ABC-001');
    render(container, 'ABC-001');
    expect(container.querySelectorAll('.emby-library-status-tag')).toHaveLength(1);

    // 原先 Jellyfin 未入库（被过滤），索引刷新后命中 → 出现 Jellyfin已入库
    (STATE.embyLibraryState as any).entries['ABC-001'].push(jellyfinEntry('ABC-001'));
    render(container, 'ABC-001');
    const pills = Array.from(container.querySelectorAll('.emby-library-status-tag'));
    expect(pills.map((pill) => pill.textContent)).toEqual(['Emby已入库', 'Jellyfin已入库']);
  });

  it('两枚入库胶囊包进同一个组，原生标签留在组外且排在组前面', () => {
    const container = makeContainer();
    container.innerHTML = '<span class="tag is-success">含磁鏈</span><span class="tag is-info">今日新種</span>';
    render(container, 'ABC-001');

    const groups = Array.from(container.querySelectorAll<HTMLElement>('.emby-library-status-group'));
    expect(groups).toHaveLength(1);
    const group = groups[0];
    expect(group.tagName).toBe('SPAN');
    // 组是 .tags 的最后一个子节点，紧跟在原生标签之后；原生标签不在组内
    expect(container.lastElementChild).toBe(group);
    expect(group.previousElementSibling?.textContent).toBe('今日新種');
    expect(Array.from(container.children).map((el) => el.textContent))
      .toEqual(['含磁鏈', '今日新種', 'Emby已入库Jellyfin未入库']);
    const nativeInsideGroup = Array.from(group.querySelectorAll('.tag'))
      .filter((el) => !el.classList.contains('emby-library-status-tag'));
    expect(nativeInsideGroup).toHaveLength(0);
    // 两枚胶囊是组的直接子节点（组内同一行左到右排布）
    expect(Array.from(group.children).map((el) => el.textContent))
      .toEqual(['Emby已入库', 'Jellyfin未入库']);
    expect(group.children).toHaveLength(2);
  });

  it('重复渲染不重复建组；关闭开关后胶囊和组包装一起清空，重新开启恢复', () => {
    const container = makeContainer();
    container.innerHTML = '<span class="tag is-success">含磁鏈</span><span class="tag is-info">今日新種</span>';

    render(container, 'ABC-001');
    render(container, 'ABC-001');
    render(container, 'ABC-001');
    expect(container.querySelectorAll('.emby-library-status-group')).toHaveLength(1);
    expect(container.querySelectorAll('.emby-library-status-tag')).toHaveLength(2);

    // 列表页开关关闭：胶囊与组包装一起移除，原生标签保留，不留空组
    (STATE.settings as any).emby.libraryStatus.showOnList = false;
    render(container, 'ABC-001');
    expect(container.querySelector('.emby-library-status-tag')).toBeNull();
    expect(container.querySelector('.emby-library-status-group')).toBeNull();
    expect(Array.from(container.children).map((el) => el.textContent)).toEqual(['含磁鏈', '今日新種']);

    // 总开关关闭也不留组
    (STATE.settings as any).emby.libraryStatus = { enabled: false, showOnList: true };
    render(container, 'ABC-001');
    expect(container.querySelector('.emby-library-status-group')).toBeNull();

    // 重新开启：恢复为一个组、两枚胶囊
    (STATE.settings as any).emby.libraryStatus = { enabled: true, showOnList: true, showOnDetail: true };
    render(container, 'ABC-001');
    expect(container.querySelectorAll('.emby-library-status-group')).toHaveLength(1);
    expect(container.querySelectorAll('.emby-library-status-group > .emby-library-status-tag')).toHaveLength(2);
  });

  it('仅显示已入库且未命中时不建空组', () => {
    (STATE.settings as any).emby.libraryStatus.onlyShowInLibraryOnList = true;
    const container = makeContainer();
    render(container, 'ABC-003');
    expect(container.querySelector('.emby-library-status-tag')).toBeNull();
    expect(container.querySelector('.emby-library-status-group')).toBeNull();
  });

  it('真实观看徽标留在组外（组的下一个兄弟节点），关闭开关后一并清空', () => {
    (STATE.embyLibraryState as any).entries['ABC-001'][0].userData = {
      played: false,
      positionTicks: 100,
      runtimeTicks: 1000,
      percent: 50,
      lastPlayedAt: 100,
    };
    const container = makeContainer();
    render(container, 'ABC-001');

    const group = container.querySelector<HTMLElement>('.emby-library-status-group');
    if (!group) throw new Error('library status group is missing');
    // 组内只有两枚入库状态胶囊：真实观看徽标不挤进组里拆散胶囊
    expect(Array.from(group.querySelectorAll('.emby-library-status-tag')).map((tag) => tag.textContent))
      .toEqual(['Emby已入库', 'Jellyfin未入库']);
    const watch = container.querySelector('.emby-library-watch-progress');
    expect(watch?.textContent).toBe('在看 50%');
    expect(watch?.parentElement).toBe(container);
    expect(group.nextElementSibling).toBe(watch);

    (STATE.settings as any).emby.libraryStatus.enabled = false;
    render(container, 'ABC-001');
    expect(container.querySelector('.emby-library-status-group')).toBeNull();
    expect(container.querySelector('.emby-library-status-tag')).toBeNull();
  });

  it('clearLibraryStatusBadges 清掉旧版散落胶囊与组包装，不动原生标签和 115 徽标', () => {
    const container = makeContainer();
    container.innerHTML = [
      '<span class="tag">含字幕</span>',
      '<a class="tag emby-library-status-tag">旧散落胶囊</a>',
      '<span class="emby-library-status-group"><span class="emby-library-status-tag">旧组内胶囊</span></span>',
      '<span class="tag drive115-library-status-tag">115 已有</span>',
    ].join('');

    clearLibraryStatusBadges(container);

    expect(container.querySelector('.emby-library-status-group')).toBeNull();
    expect(container.querySelector('.emby-library-status-tag')).toBeNull();
    expect(Array.from(container.querySelectorAll('.tag')).map((tag) => tag.textContent))
      .toEqual(['含字幕', '115 已有']);
  });

  it('样式契约：组自身可换行且限宽，组内胶囊以更高特异性重置站点 has-addons 的去圆角/去间距', () => {
    const css = readFileSync(BADGE_CSS_PATH, 'utf8');
    const groupRule = css.match(/\.emby-library-status-group\s*\{([^}]*)\}/);
    expect(groupRule).not.toBeNull();
    const groupBody = groupRule?.[1] ?? '';
    // 组在 .tags（flex-wrap:wrap）里是单个 flex item：整组换行 + 组内可再换行 + 不溢出卡片
    expect(groupBody).toContain('display: inline-flex');
    expect(groupBody).toContain('flex-wrap: wrap');
    expect(groupBody).toContain('align-items: center');
    expect(groupBody).toContain('flex: 0 1 auto');
    expect(groupBody).toContain('min-width: 0');
    expect(groupBody).toContain('max-width: 100%');
    // 组内胶囊的圆角/外边距重置必须压过站点 `.tags.has-addons .tag:not(:first-child)`（0,4,0）
    expect(css).toContain('.tags.has-addons .emby-library-status-group > .emby-library-status-tag:not(:first-child)');
    expect(css).toContain('.tags.has-addons .emby-library-status-group > .emby-library-status-tag:not(:last-child)');
    const resetRule = css.match(
      /\.tags\.has-addons \.emby-library-status-group > \.emby-library-status-tag:not\(:first-child\)[\s\S]*?\{([^}]*)\}/,
    );
    expect(resetRule?.[1]).toContain('margin: 0');
    expect(resetRule?.[1]).toContain('border-radius: 999px');
    expect(resetRule?.[1]).toContain('min-width: 0');
    expect(resetRule?.[1]).toContain('max-width: 100%');
  });
});
