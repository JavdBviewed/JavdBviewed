import { parseSiteFavoritesHash, parseSiteListBrowserHash, siteListBrowserHash, SITE_FAVORITES_SUB_PATH } from '../../shared/utils/siteListNavigation';
import { buildDashboardNavHash } from './navModel';
import type { ListRecord } from '../../types';
import { dbListsPut, dbListsDelete, dbListsGetAllNormalized } from '../dbClient';
import { STATE } from '../state';
import { showMessage } from '../ui/toast';
import { showConfirm } from '../components/confirmModal';
import {
    dedupeCollectionListRecords,
    getCollectionExternalId,
    matchesDirectorRecord,
    matchesLabelRecord,
    matchesMakerRecord,
    matchesSeriesRecord,
} from '../../shared/utils/listRecordHelpers';
import { renderListSourceLinkButton } from './listsSourceLinks';
// 清单页这几枚按钮"画不画 / 点了派发什么 / 空着时怎么说"都只读这一张表（与数据同步页同源）
import {
    LISTS_PAGE_SYNC_EXECUTORS,
    listsPageEmptyTip,
    listsPageSyncExecutorFor,
} from '../../apps/dashboard/pages/dataSync/syncRowExecutors';
import { dashboardTabLifecycle } from './tabLifecycle';
import { clearTabWorkset } from './tabWorkset';
// 「按站点看清单」这一段 12-06 从「来源资料」页搬进收藏中心，12-07 那页整页删除：
// 原先这一页只有清单名字，看不出某份清单装着哪几站的片，也点不到逐条撤出。
import {
    hideSiteListBrowser,
    mountSiteListBrowser,
    unmountSiteListBrowser,
} from '../../apps/dashboard/components/mountSiteListBrowser';
// 「各站收藏」这一类 12-07 补回收藏中心：在各站页面上点过"收藏到拓展"的影片，
// 此前只有随「来源资料」页删掉的那一处汇总能看见，删页后变成只写不读——点得动收藏，
// 却没有任何地方看得到收藏了什么、也没法在那里取消。挂载手法与上面「按站点」同一族。
import {
    hideSiteFavorites,
    mountSiteFavorites,
    unmountSiteFavorites,
} from '../../apps/dashboard/components/mountSiteFavorites';

type SubTab = 'lists' | 'series' | 'labels' | 'makers' | 'directors' | 'sites' | 'favorites';
/** 这一类页签的标识取自地址那侧的同一定义：改了一边，另一边编译期就红。 */
const FAVORITES_SUB_TAB: SubTab = SITE_FAVORITES_SUB_PATH;

export class ListsTab {
    public isInitialized: boolean = false;
    private lists: ListRecord[] = [];
    private renamingId: string | null = null;
    private isCreating: boolean = false;
    private activeSubTab: SubTab = 'lists';
    private active = false;
    private renderGeneration = 0;
    private lastRenderSignature: string | null = null;
    private lifecycleUnregister: (() => void) | null = null;
    /** 「按站点」这一类的地址跟随：同页签内改 hash 也要落到位。 */
    private siteListRouteHandler: (() => void) | null = null;

    async initialize(): Promise<void> {
        if (this.isInitialized) return;
        try {
            this.ensureLifecycle();
            this.bindEvents();
            await this.loadAndRender();
            // 地址里带 #tab-lists/sites/<清单> 时（从「查看全部影片」进来或刷新）直接落到那一类。
            this.applySiteListRoute();
            this.isInitialized = true;
        } catch (e: any) {
            console.error('[ListsTab] initialize failed', e);
            showMessage('初始化收藏中心失败', 'error');
        }
    }

    private ensureLifecycle(): void {
        if (this.lifecycleUnregister) return;
        this.lifecycleUnregister = dashboardTabLifecycle.register('tab-lists', {
            onActive: () => {
                this.active = true;
                this.applySiteListRoute();
            },
            onRestore: () => {
                this.active = true;
                void this.loadAndRender();
                this.applySiteListRoute();
            },
            onHidden: () => {
                this.active = false;
                this.renderGeneration += 1;
                // 切走收藏中心就收掉「按站点」这块：清单读取随组件卸载一起停，回到本页再读最新一份。
                hideSiteListBrowser();
                // 「各站收藏」同理：切走就停掉那次全库收藏扫描，回到本页再读最新一份。
                hideSiteFavorites();
                // 保留 DOM 不清空：二次激活时无需整片重绘，避免每次切回都触发一轮逐帧提交等待。
                // 数据新鲜度由 onRestore -> loadAndRender 的签名比对保证。
            },
            onDispose: () => {
                this.active = false;
                this.renderGeneration += 1;
                clearTabWorkset(document.getElementById('tab-lists'), [
                    '#listsLocalContainer',
                    '#listsMineContainer',
                    '#listsFavContainer',
                    '#listsSeriesContainer',
                    '#listsLabelsContainer',
                    '#listsMakersContainer',
                    '#listsDirectorsContainer',
                ]);
                // 「按站点」与「各站收藏」都由 React 自己维护，不能跟着上面一起清空，否则挂载还留着但节点没了。
                unmountSiteListBrowser();
                unmountSiteFavorites();
                if (this.siteListRouteHandler) {
                    window.removeEventListener('hashchange', this.siteListRouteHandler);
                    this.siteListRouteHandler = null;
                }
                this.lifecycleUnregister?.();
                this.lifecycleUnregister = null;
            },
        });
    }

    /**
     * 把清单页每一屏那枚「重新拉一遍」接到现成的派发通道上。
     *
     * 只走 `sync-requested{type}` 这一条既有通道，不新增消息类型；派发什么由
     * `syncRowExecutors.ts` 那张表判（查不到执行者就不该有这枚按钮，这里也不绑）。
     */
    private bindSyncEntryButtons(): void {
        for (const executor of LISTS_PAGE_SYNC_EXECUTORS) {
            const btn = document.querySelector(
                `[data-lists-sync-panel="${executor.panel}"]`,
            ) as HTMLButtonElement | null;
            if (!btn) continue;
            btn.addEventListener('click', () => { void this.dispatchCollectionSync(executor.panel); });
        }
    }

    /** 派发某一屏那一份收藏索引的重新拉取。 */
    private async dispatchCollectionSync(panel: string): Promise<void> {
        const executor = listsPageSyncExecutorFor(panel);
        if (!executor) {
            // 表里没登记 = 这一屏没有现成的一次可做，界面本就不该画这枚按钮
            showMessage('这一份还没有单独重拉的现成流程', 'warn');
            return;
        }
        if (!(await this.ensureSyncReceiverReady())) {
            showMessage('数据同步那一页暂时接不上，稍后再试一次', 'error');
            return;
        }
        document.dispatchEvent(new CustomEvent('sync-requested', { detail: { type: executor.syncType } }));
        // 进度条、结果条与取消按钮都长在数据同步页那一侧，跨页看不见（12-08 真浏览器实测），
        // 所以这里不装成本页能显示进度：说清去哪儿看，并且直接把人带过去。
        showMessage(`已把「${executor.noun}」交给数据同步重拉，进度与取消都在那一页`, 'info');
        location.hash = buildDashboardNavHash({ tabId: 'tab-sync' });
    }

    /**
     * 让 `sync-requested` 有人听、让进度条有地方画：按需把数据同步页接上。
     *
     * 立约原因（12-08 实测）：`bindSyncEvents()` 只在 `initDataSyncSection()` 里绑，
     * 而它只被 `SyncTab.initSyncTab()` 调；用户从没进过数据同步页时，
     * 在清单页派发 `sync-requested` 一个人都叫不到——页面零反应，连一句提示都没有。
     * 进度节点 `#syncProgress` / 取消按钮 `#cancelSyncBtn` 同样在 sync.html 里，没挂就没有。
     * 这里用的还是那两个现成入口（`mountTabIfNeeded` 与 `initDataSyncSection`），都幂等；
     * 顺序必须是先挂节点再 init，否则 `SyncUI` 的一次性绑定时机会错过。
     */
    private async ensureSyncReceiverReady(): Promise<boolean> {
        try {
            const [{ mountTabIfNeeded }, dataSync] = await Promise.all([
                import('./mount'),
                import('../dataSync'),
            ]);
            await mountTabIfNeeded('tab-sync');
            await dataSync.initDataSyncSection();
            return true;
        } catch (e) {
            console.warn('[ListsTab] 接数据同步接收端失败', e);
            return false;
        }
    }

    private bindEvents(): void {
        const refreshBtn = document.getElementById('listsRefreshBtn') as HTMLButtonElement | null;
        const searchInput = document.getElementById('listsSearchInput') as HTMLInputElement | null;
        const createBtn = document.getElementById('listsCreateBtn') as HTMLButtonElement | null;

        refreshBtn?.addEventListener('click', async () => { await this.loadAndRender(); });
        // 12-08 之前这里只把 hash 指到 #tab-sync——那一页早已没有对应按钮，等于把人送进空屋。
        // 现在这一枚与四个说明条里那几枚走同一个出口：按面板查表，查到才派发。
        this.bindSyncEntryButtons();
        searchInput?.addEventListener('input', () => { this.render(); });

        // 新建清单：展开内嵌输入行
        createBtn?.addEventListener('click', () => {
            if (this.isCreating) return;
            this.isCreating = true;
            this.renamingId = null;
            this.render();
            setTimeout(() => {
                const input = document.getElementById('listsInlineCreateInput') as HTMLInputElement | null;
                input?.focus();
            }, 30);
        });

        // Sub-tab 切换
        document.querySelectorAll('.lists-subtab').forEach(btn => {
            btn.addEventListener('click', () => {
                const subtab = (btn as HTMLElement).getAttribute('data-subtab') as SubTab | null;
                if (subtab) this.switchSubTab(subtab);
            });
        });

        // 我的清单 / 收藏清单 点击跳转
        const mine = document.getElementById('listsMineContainer');
        const fav = document.getElementById('listsFavContainer');
        const onClickNav = (e: Event) => {
            const target = e.target as HTMLElement | null;
            if (this.handleSourceLinkClick(e, target)) return;
            const item = target?.closest('.lists-item') as HTMLElement | null;
            if (!item) return;
            const id = item.getAttribute('data-list-id') || '';
            if (!id) return;
            this.navigateToRecordsWithList(id);
        };
        mine?.addEventListener('click', onClickNav);
        fav?.addEventListener('click', onClickNav);

        // 本地清单：事件委托
        const localContainer = document.getElementById('listsLocalContainer');
        localContainer?.addEventListener('click', (e: Event) => {
            const target = e.target as HTMLElement | null;
            if (this.handleSourceLinkClick(e, target)) return;

            const allMovies = target?.closest('[data-source-list-open]') as HTMLElement | null;
            if (allMovies) {
                // 「查看全部影片」不再往已撤下入口的那页指：本页的「按站点」就是它的落点，
                // 地址带上清单标识，刷新后仍停在同一份清单上。
                this.openSiteListView(allMovies.getAttribute('data-source-list-open') || '');
                return;
            }
            const renameConfirmBtn = target?.closest('.list-rename-confirm-btn') as HTMLElement | null;
            if (renameConfirmBtn) {
                this.commitRename(renameConfirmBtn.getAttribute('data-list-id') || '');
                return;
            }
            const renameCancelBtn = target?.closest('.list-rename-cancel-btn') as HTMLElement | null;
            if (renameCancelBtn) { this.renamingId = null; this.render(); return; }

            const renameBtn = target?.closest('.list-rename-btn') as HTMLElement | null;
            if (renameBtn) {
                const listId = renameBtn.getAttribute('data-list-id') || '';
                this.renamingId = listId;
                this.isCreating = false;
                this.render();
                setTimeout(() => {
                    const input = document.getElementById(`listsRenameInput_${listId}`) as HTMLInputElement | null;
                    input?.focus(); input?.select();
                }, 30);
                return;
            }

            const deleteBtn = target?.closest('.list-delete-btn') as HTMLElement | null;
            if (deleteBtn) {
                const list = this.lists.find(l => String(l.id) === deleteBtn.getAttribute('data-list-id'));
                if (list) this.deleteLocalList(list);
                return;
            }

            const createConfirmBtn = target?.closest('.list-create-confirm-btn') as HTMLElement | null;
            if (createConfirmBtn) { this.commitCreate(); return; }

            const createCancelBtn = target?.closest('.list-create-cancel-btn') as HTMLElement | null;
            if (createCancelBtn) { this.isCreating = false; this.render(); return; }

            const item = target?.closest('.lists-item') as HTMLElement | null;
            if (!item || item.classList.contains('lists-item-editing')) return;
            const id = item.getAttribute('data-list-id') || '';
            if (id) this.navigateToRecordsWithList(id);
        });

        // 键盘：Enter/Escape
        localContainer?.addEventListener('keydown', (e: KeyboardEvent) => {
            const target = e.target as HTMLElement | null;
            if (target?.id === 'listsInlineCreateInput') {
                if (e.key === 'Enter') { e.preventDefault(); this.commitCreate(); }
                if (e.key === 'Escape') { this.isCreating = false; this.render(); }
            }
            if (target?.id?.startsWith('listsRenameInput_')) {
                const listId = target.id.replace('listsRenameInput_', '');
                if (e.key === 'Enter') { e.preventDefault(); this.commitRename(listId); }
                if (e.key === 'Escape') { this.renamingId = null; this.render(); }
            }
        });

        // 系列 panel 点击跳转
        document.getElementById('listsSeriesContainer')?.addEventListener('click', (e: Event) => {
            const target = e.target as HTMLElement | null;
            if (this.handleSourceLinkClick(e, target)) return;
            const item = target?.closest('.lists-item') as HTMLElement | null;
            if (!item) return;
            const id = item.getAttribute('data-filter-id') || '';
            if (id) this.navigateToRecordsWithFilter(`series:${id}`);
        });

        // 番号 panel 点击跳转
        document.getElementById('listsLabelsContainer')?.addEventListener('click', (e: Event) => {
            const target = e.target as HTMLElement | null;
            if (this.handleSourceLinkClick(e, target)) return;
            const item = target?.closest('.lists-item') as HTMLElement | null;
            if (!item) return;
            const id = item.getAttribute('data-filter-id') || '';
            if (id) this.navigateToRecordsWithFilter(`label:${id}`);
        });

        // 片商 panel 点击跳转
        document.getElementById('listsMakersContainer')?.addEventListener('click', (e: Event) => {
            const target = e.target as HTMLElement | null;
            if (this.handleSourceLinkClick(e, target)) return;
            const item = target?.closest('.lists-item') as HTMLElement | null;
            if (!item) return;
            const id = item.getAttribute('data-filter-id') || '';
            if (id) this.navigateToRecordsWithFilter(`maker:${id}`);
        });

        // 導演 panel 点击跳转
        document.getElementById('listsDirectorsContainer')?.addEventListener('click', (e: Event) => {
            const target = e.target as HTMLElement | null;
            if (this.handleSourceLinkClick(e, target)) return;
            const item = target?.closest('.lists-item') as HTMLElement | null;
            if (!item) return;
            const id = item.getAttribute('data-filter-id') || '';
            if (id) this.navigateToRecordsWithFilter(`director:${id}`);
        });

        // 同页签内的地址变化也要落到「按站点」：例如从「上次的页面」回到 #tab-lists/sites/<清单>。
        if (!this.siteListRouteHandler) {
            this.siteListRouteHandler = () => { this.applySiteListRoute(); };
            window.addEventListener('hashchange', this.siteListRouteHandler);
        }
    }

    /** 打开「按站点」这一类，并把要看的那份清单写进地址（刷新后仍停在同一份清单上）。 */
    private openSiteListView(listId: string): void {
        location.hash = siteListBrowserHash(listId);
        this.switchSubTab('sites');
    }

    /**
     * 按地址决定要不要停在「按站点」：带 #tab-lists/sites/<清单> 就切过去并挂上那块，
     * 不带就收掉它，别在别的分类下面空占一次清单读取。
     */
    private applySiteListRoute(): void {
        if (!this.active) return;
        if (parseSiteListBrowserHash(location.hash)) {
            this.switchSubTab('sites');
            return;
        }
        // 旧收藏地址由导航模型改写成 #tab-lists/favorites 后落在这儿：
        // 直接停在「各站收藏」这一类，而不是让人对着清单列表找收藏。
        if (parseSiteFavoritesHash(location.hash)) {
            this.switchSubTab(FAVORITES_SUB_TAB);
            return;
        }
        if (this.activeSubTab === 'sites') return;
        if (this.activeSubTab === FAVORITES_SUB_TAB) return;
        // 地址里既没有「按站点」也没有「各站收藏」：两块都收掉，谁都不在后台空转读取。
        hideSiteListBrowser();
        hideSiteFavorites();
    }

    private handleSourceLinkClick(e: Event, target: HTMLElement | null): boolean {
        const button = target?.closest('.list-source-link-btn') as HTMLButtonElement | null;
        if (!button) return false;

        e.preventDefault();
        e.stopPropagation();
        const sourceUrl = String(button.getAttribute('data-source-url') || '').trim();
        if (!sourceUrl) return true;
        try {
            window.open(sourceUrl, '_blank', 'noopener,noreferrer');
        } catch (error) {
            console.error('[ListsTab] open source url failed', error);
            showMessage('打开源站页面失败', 'error');
        }
        return true;
    }

    private switchSubTab(tab: SubTab): void {
        this.activeSubTab = tab;

        // 更新 pill 激活态
        document.querySelectorAll('.lists-subtab').forEach(btn => {
            const t = (btn as HTMLElement).getAttribute('data-subtab');
            btn.classList.toggle('active', t === tab);
        });

        // 显示/隐藏 panel
        const panels: Record<SubTab, string> = {
            lists: 'lists-panel-lists',
            series: 'lists-panel-series',
            labels: 'lists-panel-labels',
            makers: 'lists-panel-makers',
            directors: 'lists-panel-directors',
            sites: 'lists-panel-sites',
            favorites: 'lists-panel-favorites',
        };
        Object.entries(panels).forEach(([key, id]) => {
            document.getElementById(id)?.classList.toggle('lists-panel--hidden', key !== tab);
        });

        // 新建按钮只在清单 tab 可见
        const createBtn = document.getElementById('listsCreateBtn') as HTMLElement | null;
        if (createBtn) createBtn.style.display = tab === 'lists' ? '' : 'none';

        // 搜索框 placeholder
        const searchInput = document.getElementById('listsSearchInput') as HTMLInputElement | null;
        if (searchInput) {
            const placeholders: Record<SubTab, string> = {
                lists: '搜索清单名称 / ID…',
                series: '搜索系列名称…',
                labels: '搜索番号前缀…',
                makers: '搜索片商名称…',
                directors: '搜索導演名称…',
                sites: '搜索清单名称 / ID…',
                favorites: '搜索清单名称 / ID…',
            };
            searchInput.placeholder = placeholders[tab];
        }
        // 「按站点」与「各站收藏」都不吃顶部搜索框（前者自己带清单选择器，后者是各站收藏的流水）：收起来，别留一个不动的框。
        const searchRow = searchInput?.closest('.lists-search-row') as HTMLElement | null;
        if (searchRow) searchRow.style.display = tab === 'sites' || tab === FAVORITES_SUB_TAB ? 'none' : '';

        // 「按站点」那块由 React 挂载：进这一类才挂，离开就收掉，别在别的分类下面空占一次清单读取。
        if (tab === 'sites') mountSiteListBrowser(); else hideSiteListBrowser();
        // 「各站收藏」同一处理：进这一类才读，离开就停，别在别的分类下面空扫一遍收藏。
        if (tab === FAVORITES_SUB_TAB) mountSiteFavorites(); else hideSiteFavorites();

        this.render();
    }

    private async loadAndRender(): Promise<void> {
        const generation = ++this.renderGeneration;
        let loaded: ListRecord[];
        try {
            loaded = await dbListsGetAllNormalized();
        } catch (e) {
            loaded = [];
        }
        if (!this.active || generation !== this.renderGeneration) return;
        this.lists = dedupeCollectionListRecords(loaded);
        const signature = this.buildRenderSignature(loaded);
        if (signature === this.lastRenderSignature) {
            // 数据未变化：保留现有 DOM，跳过整片重绘（清单页二次激活卡顿的来源）。
            return;
        }
        this.lastRenderSignature = signature;
        this.render();
    }

    /**
     * 渲染签名：清单数据（按 id 排序后取渲染相关字段）+ 视频记录指纹。
     * 记录指纹覆盖 series/label 面板「已入库 N 部」计数依赖的 STATE.records 变化。
     */
    private buildRenderSignature(loaded: ListRecord[]): string {
        const byId = [...loaded].sort((a, b) => String(a.id).localeCompare(String(b.id)));
        const listSig = byId.map(l => [
            l.source ?? '',
            l.type ?? '',
            l.id ?? '',
            l.name ?? '',
            l.externalId ?? '',
            l.url ?? '',
            l.moviesCount ?? '',
            l.updatedAt ?? '',
        ].join('\u0001')).join('\u0002');
        return `${listSig}\u0003${this.recordsFingerprint()}`;
    }

    /** 双 32 位 FNV 风格哈希，O(n) 扫描记录 id+updatedAt，2w 条约 2-4ms */
    private recordsFingerprint(): string {
        const records = Array.isArray(STATE.records) ? STATE.records : [];
        let h1 = (0x811c9dc5 ^ records.length) >>> 0;
        let h2 = (0x1000193 ^ records.length) >>> 0;
        for (let i = 0; i < records.length; i++) {
            const r = records[i];
            if (!r) continue;
            const s = `${r.id ?? ''}:${r.updatedAt ?? 0}`;
            for (let j = 0; j < s.length; j++) {
                const c = s.charCodeAt(j);
                h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
                h2 = Math.imul(h2 ^ c, 0x01000193) >>> 0;
            }
        }
        return `${h1.toString(16)}:${h2.toString(16)}`;
    }

    private render(): void {
        switch (this.activeSubTab) {
            case 'lists':   this.renderListsPanel(); break;
            case 'series':  this.renderSeriesPanel(); break;
            case 'labels':  this.renderLabelsPanel(); break;
            case 'makers':  this.renderMakersPanel(); break;
            case 'directors': this.renderDirectorsPanel(); break;
            case 'sites':   this.renderSiteListPanel(); break;
            case 'favorites': this.renderSiteFavoritesPanel(); break;
        }
    }

    /**
     * 「各站收藏」这一类里没有任何脚本要写的东西：收藏列表与翻页都由
     * apps/dashboard/components/SiteFavorites.tsx 自己读、自己画（同一条 SITE_MOVIE:QUERY_FAVORITES），
     * 这里只把顶部那条"去同步"提示收掉，别让它在收藏列表上面说一堆不相干的话。
     */
    private renderSiteFavoritesPanel(): void {
        const emptyTip = document.getElementById('listsEmptyTip') as HTMLElement | null;
        if (emptyTip) emptyTip.style.display = 'none';
    }

    /**
     * 「按站点」这一类里只补一个数：能挑的本地清单有几份。
     * 清单里的影片由 apps/dashboard/components/SourceLists.tsx 自己读、自己画（同一批消息，
     * 不再在 Vanilla 这边抄一遍查询），所以这里不碰 #site-list-browser 的内容。
     */
    private renderSiteListPanel(): void {
        const countEl = document.getElementById('listsSitesCount') as HTMLElement | null;
        const emptyTip = document.getElementById('listsEmptyTip') as HTMLElement | null;
        const localCount = this.lists.filter(l => l?.source === 'local').length;
        if (countEl) countEl.textContent = String(localCount);
        // 这块的空态由 React 那侧说明（没挑清单 / 清单没影片），顶部那条"去同步"提示不该盖在上面。
        if (emptyTip) emptyTip.style.display = 'none';
    }

    private renderListsPanel(): void {
        const localEl = document.getElementById('listsLocalContainer') as HTMLElement | null;
        const mineEl = document.getElementById('listsMineContainer') as HTMLElement | null;
        const favEl = document.getElementById('listsFavContainer') as HTMLElement | null;
        const localCountEl = document.getElementById('listsLocalCount') as HTMLElement | null;
        const mineCountEl = document.getElementById('listsMineCount') as HTMLElement | null;
        const favCountEl = document.getElementById('listsFavCount') as HTMLElement | null;
        const emptyTip = document.getElementById('listsEmptyTip') as HTMLElement | null;
        const searchInput = document.getElementById('listsSearchInput') as HTMLInputElement | null;
        if (!mineEl || !favEl) return;

        const q = String(searchInput?.value || '').trim().toLowerCase();
        const match = (l: ListRecord) => !q ||
            String(l.name || '').toLowerCase().includes(q) ||
            String(l.id || '').toLowerCase().includes(q) ||
            String(l.externalId || '').toLowerCase().includes(q);

        const local = this.lists.filter(l => l?.source === 'local' && match(l)).sort((a, b) => String(a.name).localeCompare(String(b.name)));
        const mine  = this.lists.filter(l => l?.source !== 'local' && l?.type === 'mine' && match(l)).sort((a, b) => String(a.name).localeCompare(String(b.name)));
        const fav   = this.lists.filter(l => l?.source !== 'local' && l?.type === 'favorite' && match(l)).sort((a, b) => String(a.name).localeCompare(String(b.name)));

        if (localEl) {
            const items = local.map(l => this.renderItem(l)).join('');
            const createRow = this.isCreating ? this.renderCreateRow() : '';
            localEl.innerHTML = items + createRow || '<div class="lists-empty">暂无本地清单</div>';
        }
        mineEl.innerHTML = mine.map(l => this.renderItem(l)).join('') || '<div class="lists-empty">暂无</div>';
        favEl.innerHTML  = fav.map(l => this.renderItem(l)).join('') || '<div class="lists-empty">暂无</div>';

        if (localCountEl) localCountEl.textContent = String(local.length);
        if (mineCountEl)  mineCountEl.textContent  = String(mine.length);
        if (favCountEl)   favCountEl.textContent   = String(fav.length);

        const listTotal = local.length + mine.length + fav.length;
        if (emptyTip) {
            emptyTip.style.display = listTotal === 0 && !this.isCreating ? '' : 'none';
            if (listTotal === 0 && !this.isCreating)
                emptyTip.textContent = listsPageEmptyTip('lists');
        }
    }

    private renderSeriesPanel(): void {
        const el = document.getElementById('listsSeriesContainer') as HTMLElement | null;
        const countEl = document.getElementById('listsSeriesCount') as HTMLElement | null;
        const emptyTip = document.getElementById('listsEmptyTip') as HTMLElement | null;
        const searchInput = document.getElementById('listsSearchInput') as HTMLInputElement | null;
        if (!el) return;

        const q = String(searchInput?.value || '').trim().toLowerCase();
        const items = this.lists
            .filter(l => l?.type === 'series' && (!q ||
                String(l.name || '').toLowerCase().includes(q) ||
                String(l.id || '').toLowerCase().includes(q) ||
                String(getCollectionExternalId(l)).toLowerCase().includes(q)))
            .sort((a, b) => String(a.name).localeCompare(String(b.name)));

        el.innerHTML = items.map(l => this.renderCollectionItem(l, 'series', this.computeSeriesLocalCount(l))).join('') ||
            '<div class="lists-empty">' + listsPageEmptyTip('series') + '</div>';
        if (countEl) countEl.textContent = String(items.length);
        if (emptyTip) emptyTip.style.display = 'none';
    }

    private renderLabelsPanel(): void {
        const el = document.getElementById('listsLabelsContainer') as HTMLElement | null;
        const countEl = document.getElementById('listsLabelsCount') as HTMLElement | null;
        const emptyTip = document.getElementById('listsEmptyTip') as HTMLElement | null;
        const searchInput = document.getElementById('listsSearchInput') as HTMLInputElement | null;
        if (!el) return;

        const q = String(searchInput?.value || '').trim().toLowerCase();
        const items = this.lists
            .filter(l => l?.type === 'label' && (!q ||
                String(l.name || '').toLowerCase().includes(q) ||
                String(l.id || '').toLowerCase().includes(q) ||
                String(getCollectionExternalId(l)).toLowerCase().includes(q)))
            .sort((a, b) => String(a.id).localeCompare(String(b.id)));

        el.innerHTML = items.map(l => this.renderCollectionItem(l, 'label', this.computeLabelLocalCount(l))).join('') ||
            '<div class="lists-empty">' + listsPageEmptyTip('labels') + '</div>';
        if (countEl) countEl.textContent = String(items.length);
        if (emptyTip) emptyTip.style.display = 'none';
    }

    private renderMakersPanel(): void {
        const el = document.getElementById('listsMakersContainer') as HTMLElement | null;
        const countEl = document.getElementById('listsMakersCount') as HTMLElement | null;
        const emptyTip = document.getElementById('listsEmptyTip') as HTMLElement | null;
        const searchInput = document.getElementById('listsSearchInput') as HTMLInputElement | null;
        if (!el) return;

        const q = String(searchInput?.value || '').trim().toLowerCase();
        const items = this.lists
            .filter(l => l?.type === 'maker' && (!q ||
                String(l.name || '').toLowerCase().includes(q) ||
                String(l.id || '').toLowerCase().includes(q) ||
                String(getCollectionExternalId(l)).toLowerCase().includes(q)))
            .sort((a, b) => String(a.name).localeCompare(String(b.name)));

        el.innerHTML = items.map(l => this.renderCollectionItem(l, 'maker', this.computeMakerLocalCount(l))).join('') ||
            '<div class="lists-empty">' + listsPageEmptyTip('makers') + '</div>';
        if (countEl) countEl.textContent = String(items.length);
        if (emptyTip) emptyTip.style.display = 'none';
    }

    private renderDirectorsPanel(): void {
        const el = document.getElementById('listsDirectorsContainer') as HTMLElement | null;
        const countEl = document.getElementById('listsDirectorsCount') as HTMLElement | null;
        const emptyTip = document.getElementById('listsEmptyTip') as HTMLElement | null;
        const searchInput = document.getElementById('listsSearchInput') as HTMLInputElement | null;
        if (!el) return;

        const q = String(searchInput?.value || '').trim().toLowerCase();
        const items = this.lists
            .filter(l => l?.type === 'director' && (!q ||
                String(l.name || '').toLowerCase().includes(q) ||
                String(l.id || '').toLowerCase().includes(q) ||
                String(getCollectionExternalId(l)).toLowerCase().includes(q)))
            .sort((a, b) => String(a.name).localeCompare(String(b.name)));

        el.innerHTML = items.map(l => this.renderCollectionItem(l, 'director', this.computeDirectorLocalCount(l))).join('') ||
            '<div class="lists-empty">' + listsPageEmptyTip('directors') + '</div>';
        if (countEl) countEl.textContent = String(items.length);
        if (emptyTip) emptyTip.style.display = 'none';
    }

    /** 渲染系列 / 番号 / 片商 / 導演条目（只读，无编辑操作） */
    private renderCollectionItem(l: ListRecord, variant: 'series' | 'label' | 'maker' | 'director', localCount?: number): string {
        const safeName = this.escapeHtml(String(l.name || l.id));
        const safeId   = this.escapeHtml(String(l.id));
        const safeFilterId = this.escapeHtml(getCollectionExternalId(l));
        const javdbCount = typeof l.moviesCount === 'number' ? l.moviesCount : undefined;
        const sourceLinkButton = renderListSourceLinkButton(l);

        const parts: string[] = [];
        if (typeof localCount === 'number') parts.push(`已入库 <b>${localCount}</b> 部`);
        if (javdbCount !== undefined) parts.push(`共 ${javdbCount} 部`);
        const metaHtml = parts.join(' / ');

        let tip: string;
        switch (variant) {
            case 'series': tip = `点击筛选系列：${safeName}`; break;
            case 'label': tip = `点击筛选番号：${safeName}`; break;
            case 'maker': tip = `点击筛选片商：${safeName}`; break;
            default: tip = `点击筛选導演：${safeName}`; break;
        }
        return `
            <div class="lists-item lists-item--${variant}" data-list-id="${safeId}" data-filter-id="${safeFilterId}" title="${tip}">
                <div class="lists-item-title"><span class="lists-item-name">${safeName}</span></div>
                <div class="lists-item-meta">${metaHtml}</div>
                ${sourceLinkButton}
            </div>
        `;
    }

    private computeSeriesLocalCount(series: ListRecord): number {
        const records = Array.isArray(STATE.records) ? STATE.records : [];
        return records.filter(r => matchesSeriesRecord(r, series)).length;
    }

    private computeLabelLocalCount(label: ListRecord): number {
        const records = Array.isArray(STATE.records) ? STATE.records : [];
        return records.filter(r => matchesLabelRecord(r, label)).length;
    }

    private computeMakerLocalCount(maker: ListRecord): number {
        const records = Array.isArray(STATE.records) ? STATE.records : [];
        return records.filter(r => matchesMakerRecord(r, maker)).length;
    }

    private computeDirectorLocalCount(director: ListRecord): number {
        const records = Array.isArray(STATE.records) ? STATE.records : [];
        return records.filter(r => matchesDirectorRecord(r, director)).length;
    }

    /** 渲染内嵌新建输入行 */
    private renderCreateRow(): string {
        return `
            <div class="lists-item lists-item-inline-edit">
                <input id="listsInlineCreateInput" class="lists-inline-input" type="text" placeholder="输入清单名称" maxlength="50" />
                <div class="list-inline-actions">
                    <button class="list-create-confirm-btn list-inline-btn list-inline-confirm" title="确认"><i class="fas fa-check"></i></button>
                    <button class="list-create-cancel-btn list-inline-btn list-inline-cancel" title="取消"><i class="fas fa-times"></i></button>
                </div>
            </div>
        `;
    }

    private renderItem(l: ListRecord): string {
        const count = typeof l.moviesCount === 'number' ? l.moviesCount : undefined;
        const meta = count !== undefined ? `${l.source === 'local' ? '番号库 ' : ''}${count} 部` : '';
        const safeName = this.escapeHtml(String(l.name || l.id));
        const safeMeta = this.escapeHtml(meta);
        const safeId   = this.escapeHtml(String(l.id));

        let sourceBadge = '';
        if (l.source === 'javdb') {
            sourceBadge = `<span class="list-source-badge list-source-javdb">JavDB</span>`;
        } else if (l.source === 'local') {
            sourceBadge = `<span class="list-source-badge list-source-local">本地</span>`;
        }

        if (l.source === 'local' && this.renamingId === String(l.id)) {
            return `
                <div class="lists-item lists-item-inline-edit lists-item-editing" data-list-id="${safeId}">
                    <input id="listsRenameInput_${safeId}" class="lists-inline-input" type="text" value="${safeName}" maxlength="50" />
                    <div class="list-inline-actions">
                        <button class="list-rename-confirm-btn list-inline-btn list-inline-confirm" data-list-id="${safeId}" title="确认"><i class="fas fa-check"></i></button>
                        <button class="list-rename-cancel-btn list-inline-btn list-inline-cancel" title="取消"><i class="fas fa-times"></i></button>
                    </div>
                </div>
            `;
        }

        let actionBtns = renderListSourceLinkButton(l);
        if (l.source === 'local') {
            actionBtns = `
                <div class="list-item-actions">
                    <button class="list-members-btn" data-source-list-open="${safeId}" title="查看全部影片" aria-label="查看全部影片 ${safeName}"><i class="fas fa-film"></i></button>
                    <button class="list-rename-btn" data-list-id="${safeId}" title="重命名"><i class="fas fa-pen"></i></button>
                    <button class="list-delete-btn" data-list-id="${safeId}" title="删除"><i class="fas fa-trash"></i></button>
                </div>`;
        }

        return `
            <div class="lists-item" data-list-id="${safeId}" title="点击筛选番号库：${safeName}">
                <div class="lists-item-title"><span class="lists-item-name">${safeName}</span>${sourceBadge}</div>
                <div class="lists-item-meta">${safeMeta}</div>
                ${actionBtns}
            </div>
        `;
    }

    private escapeHtml(s: string): string {
        return String(s)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    validateName(name: string, excludeId?: string): string | null {
        if (name.trim() === '') return '清单名称不能为空';
        const duplicate = this.lists.some(l => {
            if (excludeId && String(l.id) === String(excludeId)) return false;
            return String(l.name) === name.trim();
        });
        if (duplicate) return '清单名称已存在';
        return null;
    }

    private async commitCreate(): Promise<void> {
        const input = document.getElementById('listsInlineCreateInput') as HTMLInputElement | null;
        const name = (input?.value || '').trim();
        const error = this.validateName(name);
        if (error) { showMessage(error, 'warning'); input?.focus(); return; }
        const record: ListRecord = {
            id: 'local_' + Date.now(),
            name,
            type: 'mine',
            source: 'local',
            createdAt: Date.now(),
            updatedAt: Date.now(),
        };
        try {
            await dbListsPut(record);
            this.isCreating = false;
            await this.loadAndRender();
            showMessage(`清单"${name}"创建成功`, 'success');
        } catch (e) {
            console.error('[ListsTab] commitCreate failed', e);
            showMessage('创建清单失败', 'error');
        }
    }

    private async commitRename(id: string): Promise<void> {
        const input = document.getElementById(`listsRenameInput_${id}`) as HTMLInputElement | null;
        const name = (input?.value || '').trim();
        const error = this.validateName(name, id);
        if (error) { showMessage(error, 'warning'); input?.focus(); return; }
        const list = this.lists.find(l => String(l.id) === id);
        if (!list) return;
        try {
            await dbListsPut({ ...list, name, updatedAt: Date.now() });
            this.renamingId = null;
            await this.loadAndRender();
        } catch (e) {
            console.error('[ListsTab] commitRename failed', e);
            showMessage('重命名失败', 'error');
        }
    }

    private async deleteLocalList(list: ListRecord): Promise<void> {
        const confirmed = await showConfirm({
            title: '删除清单',
            message: `确定要删除清单"${list.name}"吗？删除清单不会删除番号库中的视频。`,
            confirmText: '删除',
            cancelText: '取消',
            type: 'danger',
        });
        if (!confirmed) return;
        try {
            await dbListsDelete(String(list.id));
            await this.loadAndRender();
            showMessage(`清单"${list.name}"已删除`, 'success');
        } catch (e) {
            console.error('[ListsTab] deleteLocalList failed', e);
            showMessage('删除清单失败', 'error');
        }
    }

    private async navigateToRecordsWithList(listId: string): Promise<void> {
        const list = this.lists.find(l => String(l.id) === String(listId));
        if (list && typeof list.moviesCount === 'number' && list.moviesCount === 0) {
            showMessage('该清单为空，无需跳转', 'info');
            return;
        }
        await this.navigateToRecordsWithFilter(`listid:${listId}`);
    }

    private async navigateToRecordsWithFilter(filterString: string): Promise<void> {
        location.hash = buildDashboardNavHash({ tabId: 'tab-records' });
        for (let i = 0; i < 40; i++) {
            await new Promise((r) => setTimeout(r, 80));
            const tab   = document.getElementById('tab-records') as HTMLElement | null;
            const input = document.getElementById('searchInput') as HTMLInputElement | null;
            if (!tab || !tab.classList.contains('active') || !input) continue;
            input.value = filterString;
            input.dispatchEvent(new Event('input', { bubbles: true }));
            try { input.focus(); } catch {}
            break;
        }
    }
}

export const listsTab = new ListsTab();
