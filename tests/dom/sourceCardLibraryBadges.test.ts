/**
 * @file sourceCardLibraryBadges.test.ts
 * @description 源站列表卡片入库状态胶囊 DOM 行为：三态、开关、高亮、链接、重复渲染
 * @module tests/dom
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { STATE } from '../../apps/extension/src/features/contentState';
import { renderLibraryStatusBadges } from '../../apps/extension/src/features/embyLibrary/content/statusBadges';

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
});
