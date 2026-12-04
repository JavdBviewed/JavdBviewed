import { automaticMovieStateNotice } from '../automaticMovieStateNotice';
import { sourceWriteExpectation } from '../../../shared/protocols/siteMovie';
/**
 * @file movieStatusPanel.ts
 * @description 正常详情页的拓展状态与明确记录关联，原站收藏不受影响
 * @module features/workMetadata/content
 */
import { createMovieListPicker } from './movieListPicker';
import { createNativeFavoriteSection } from './nativeFavoriteSection';
import { applyPanelLightTheme } from '../../siteSupport/lightPanelTheme';
import { createSharedMovieInfo } from './sharedMovieInfo';
import type { SitePage, MovieSnapshot } from '../../siteSupport';
import type { SiteMovieRef, SiteMovieSingleRequest, SiteMovieView } from '../../../shared/protocols/siteMovie';
import { siteMovieKey } from '../../../shared/protocols/siteMovie';
import { requestLocalMovie } from '../localMovieClient';
import styles from './movieStatusPanel.css?inline';
const labels = { untracked: '未标记', browsed: '已浏览', want: '想看', viewed: '已看' } as const;
/** 可选门控注入：站点能力位之外再受用户开关约束（缺省=只看能力位，存量调用零变化）。 */
export interface MovieStatusControllerOptions {
  isAutoRecordViewedEnabled?: () => boolean;
  /** 本页状态写成功（回包带 statusUpdated）后的跟进回调：驱动本页依赖状态的外观刷新（favicon 等）。缺省=无动作。 */
  onStatusUpdated?: () => void;
}
export function createMovieStatusController(options: MovieStatusControllerOptions = {}) {
  let generation = 0;
  let mounted: { key: string; anchor: Element; host: HTMLElement; refresh: () => void; dispose: () => void; movie: MovieSnapshot } | undefined;
  function clear(): void { generation += 1; mounted?.dispose(); mounted?.host.remove(); mounted = undefined; }
  function update(page: SitePage): void {
    if (page.snapshot.kind !== 'detail') { clear(); return; }
    const movie = page.snapshot.movies[0];
    if (movie.ref.kind !== 'movie') { clear(); return; }
    const binding = page.bindings.movies[0]; const anchor = binding?.badgeHost ?? binding?.root;
    if (!anchor?.isConnected) { clear(); return; }
    const ref: SiteMovieRef = { siteId: movie.ref.siteId, kind: 'movie', externalId: movie.ref.externalId };
    const key = siteMovieKey(ref);
    if (mounted?.key === key && mounted.anchor === anchor && mounted.host.isConnected) { mounted.movie = movie; return; }
    clear(); const token = generation; const pageUrl = page.snapshot.context.url;
    // 站点声明的进入即录入能力；与手动按钮同一消息管道。用户侧「访问录入番号库」开关再收一道。
    const autoRecordViewed = page.snapshot.context.autoRecordViewedOnDetail === true && (options.isAutoRecordViewedEnabled?.() ?? true);
    const host = document.createElement('div'); host.dataset.siteMovieStatus = ''; host.dataset.javdbExtensionOwned = '';
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style'); style.textContent = styles; applyPanelLightTheme(style, page.snapshot.context); shadow.append(style);
    const section = document.createElement('section'); section.setAttribute('aria-label', '拓展影片状态'); shadow.append(section);
    const header = document.createElement('header'); header.textContent = '拓展影片状态'; section.append(header);
    const description = document.createElement('p'); description.textContent = '正在读取…'; section.append(description);
    const sharedInfo = createSharedMovieInfo(document); section.append(sharedInfo.root);
    const actions = document.createElement('div'); actions.className = 'actions'; section.append(actions);
    const favorite = document.createElement('button'); favorite.type = 'button'; favorite.textContent = '收藏到拓展'; favorite.dataset.favorite = ''; favorite.setAttribute('aria-label', '拓展收藏'); actions.append(favorite);
    const listPicker = createMovieListPicker({ ref, ...(movie.title?.value ? { title: movie.title.value } : {}), onSaved: next => { if (valid()) { readSerial += 1; render(next); feedback.textContent = '清单状态已更新'; } } });
    section.append(listPicker.host);
    const nativeSection = createNativeFavoriteSection(page.snapshot.context);
    nativeSection.update(ref);
    section.append(nativeSection.host);
    const feedback = document.createElement('p'); feedback.setAttribute('role', 'status'); feedback.setAttribute('aria-live', 'polite');
    const retry = document.createElement('button'); retry.type = 'button'; retry.textContent = '重新读取'; retry.hidden = true;
    const details = document.createElement('details'); const summary = document.createElement('summary'); summary.textContent = '关联已有记录'; details.append(summary);
    const explanation = document.createElement('p'); explanation.textContent = '选择同一影片的已有记录后，共用它的状态；关联不会覆盖原有状态。'; details.append(explanation);
    const search = document.createElement('form'); const input = document.createElement('input'); input.type = 'search'; input.maxLength = 256;
    input.placeholder = '输入影片番号或标题'; input.setAttribute('aria-label', '查找已有影片记录'); input.value = movie.code?.normalized ?? '';
    const find = document.createElement('button'); find.type = 'submit'; find.textContent = '查找'; search.append(input, find); details.append(search);
    const results = document.createElement('div'); details.append(results);
    const unlink = document.createElement('button'); unlink.type = 'button'; unlink.textContent = '解除关联'; unlink.hidden = true;
    section.append(feedback, retry, unlink, details); anchor.after(host);
    let current: SiteMovieView | undefined; let busy = false; let reading = false; let readSerial = 0; let refreshPending = false; let autoCaptured = false;
    // 一次性旗标：只豁免「本轮写操作自己触发的那次重读」，让它保留刚写出的结果文案。
    // 声明在本面板闭包里，随挂载创建、随卸载丢弃，不跨页、不落存储。
    let keepFeedbackOnNextLoad = false;
    const valid = () => token === generation && host.isConnected && location.origin + location.pathname === pageUrl;
    function setBusy(value: boolean): void {
      busy = value; listPicker.update(current, value);
      shadow.querySelectorAll<HTMLButtonElement>('button').forEach(b => { b.disabled = value; });
      if (!value && (!current || current.authority.kind === 'unavailable')) actions.querySelectorAll<HTMLButtonElement>('button').forEach(b => { b.disabled = true; });
      if (!value && refreshPending && valid()) { refreshPending = false; void load(); }
    }
    function render(view: SiteMovieView): void {
      favorite.textContent = view.isFavorite ? '取消拓展收藏' : '收藏到拓展'; favorite.setAttribute('aria-pressed', String(view.isFavorite === true));
      current = view; listPicker.update(view, busy); retry.hidden = view.authority.kind !== 'legacy' && view.media?.state !== 'unavailable'; sharedInfo.render(view);
      for (const [value, label] of Object.entries(labels)) {
        const button = actions.querySelector<HTMLButtonElement>(`[data-status="${value}"]`);
        button?.setAttribute('aria-pressed', String(view.status === value));
        if (button) button.title = `标记为${label}`;
      }
      description.textContent = view.authority.kind === 'local' ? view.group ? automaticMovieStateNotice(view) : view.identityConflict ? '作品来源对应多条已有记录，暂使用独立状态，请手动确认关联。' : '本机记录' : view.authority.kind === 'legacy'
        ? `${view.authority.via === 'proven-identity' ? '已按作品依据共用记录' : view.authority.via === 'same-source' ? '已按原站页面对应' : '共用已有记录'}：${view.authority.title ?? '影片记录'}` : '关联记录已删除或不可用；解除关联后可继续使用本机记录。';
      if (view.group && view.authority.kind !== 'local') description.textContent += `。${automaticMovieStateNotice(view)}`;
      unlink.hidden = view.authority.kind === 'local' && !view.group;
      unlink.textContent = view.group ? '不再自动关联此来源' : '解除关联';
    }
    async function load(): Promise<void> {
      if (!valid() || busy) return;
      if (reading) { refreshPending = true; return; }
      reading = true;
      const serial = ++readSerial; const blocking = !current;
      // 已显示的操作保留可用；后台仍核验其版本，刷新不能吞掉点击。
      if (blocking) setBusy(true);
      // 本轮写成功后自己排上的那次重读要保留刚写出的结果文案（11-19 回环起，写成功即触发的状态刷新会把它擦掉）；
      // 豁免只此一次，由本函数消费。用户手动「重新读取」、焦点恢复与跨页签失效广播都不在豁免范围内。
      if (keepFeedbackOnNextLoad) keepFeedbackOnNextLoad = false; else feedback.textContent = '';
      try {
        const response = await requestLocalMovie({ type: 'SITE_MOVIE:GET', ref });
        if (!valid() || serial !== readSerial) return;
        if (!response.movie) throw new Error('未能读取影片状态，请重试');
        render(response.movie);
        if (!blocking) setBusy(false);
      } catch (error) {
        if (valid() && serial === readSerial) { feedback.textContent = error instanceof Error ? error.message : '读取失败，请重试'; retry.hidden = false; }
      } finally {
        reading = false;
        if (blocking && valid() && serial === readSerial) { setBusy(false); autoRecordViewedOnce(); }
        else if (refreshPending && !busy && valid()) { refreshPending = false; void load(); }
      }
    }
    async function change(request: SiteMovieSingleRequest): Promise<void> {
      if (!valid() || busy) return;
      // 用户操作先于在途读取，旧读取不能覆盖保存结果或重新启用按钮。
      readSerial += 1;
      setBusy(true); feedback.textContent = '正在保存…';
      try {
        const response = await requestLocalMovie(request);
        if (!valid()) return;
        if (!response.movie) throw new Error('未能确认保存结果，请重新读取');
        render(response.movie); results.replaceChildren(); feedback.textContent = '已保存';
        if (response.statusUpdated) {
          // 写成功回包带的本页跟进信号会排上一次自触发重读；给这一次重读挂上"别擦掉刚写出的结果文案"豁免。
          keepFeedbackOnNextLoad = true;
          options.onStatusUpdated?.();
          // 回环没排上重读（装配层没接、或本页已失效）就立刻撤销豁免，免得把旧提示粘到用户下一次手动重读上。
          if (!refreshPending) keepFeedbackOnNextLoad = false;
        }
      } catch (error) {
        if (valid()) {
          feedback.textContent = error instanceof Error ? error.message : '保存失败，请重试'; retry.hidden = false;
          // 写入在途期间已经排上的那次自触发重读，同样不许把失败原因擦掉：
          // 用户得先看见为什么没生效，再决定点「重新读取」（手动重读仍照旧清提示）。
          if (refreshPending) keepFeedbackOnNextLoad = true;
        }
      } finally { if (valid()) setBusy(false); }
    }
    /** WP-1 类别捎带：详情页 genres 实体 externalId（genre slug）随状态/收藏写入；未解析出类别时不发字段，保留库内旧值。 */
    const detailCategories = (): { categories?: string[] } => {
      const entities = mounted?.movie.genres?.value;
      if (!Array.isArray(entities)) return {};
      const ids = [...new Set(entities.map(entity => entity.ref.externalId))].filter(id => typeof id === 'string' && id.length > 0 && id.length <= 128).slice(0, 256);
      return ids.length ? { categories: ids } : {};
    };
    /** 进入即录入（站点能力位声明）：仅本机持有且从未写过的行（虚拟初始态 updatedAt=0）自动标一次「已浏览」；手动标记过或共用既有记录的来源不动。 */
    function autoRecordViewedOnce(): void {
      if (!autoRecordViewed || autoCaptured) return;
      const view = current;
      if (!view || view.authority.kind !== 'local' || view.updatedAt !== 0) return;
      autoCaptured = true;
      const serial = readSerial;
      const title = mounted?.movie.title?.value;
      // automatic:true 声明这是页面自动录入而非用户手点：服务侧只填从未写过的同组来源，不动已写成员。
      void requestLocalMovie({ type: 'SITE_MOVIE:SET_STATUS', ref, status: 'browsed', automatic: true, ...sourceWriteExpectation(view), expectedBindingRevision: view.bindingRevision,
        ...(title && title.length <= 4096 ? { title } : {}), ...detailCategories() })
        .then(response => { if (valid() && serial === readSerial && response.movie) { render(response.movie); if (response.statusUpdated) options.onStatusUpdated?.(); } })
        .catch(() => { /* 自动录入失败不打扰用户；下次进入本页再判。 */ });
    }
    for (const [value, label] of Object.entries(labels)) {
      const button = document.createElement('button'); button.type = 'button'; button.textContent = label;
      button.dataset.status = value; button.setAttribute('aria-pressed', 'false');
      button.addEventListener('click', () => {
        if (!current) return;
        const title = mounted?.movie.title?.value;
        void change({ type: 'SITE_MOVIE:SET_STATUS', ref, status: value as keyof typeof labels, ...sourceWriteExpectation(current), expectedBindingRevision: current.bindingRevision,
          ...(title && title.length <= 4096 ? { title } : {}), ...detailCategories() });
      }); actions.append(button);
    }
    favorite.addEventListener('click', () => {
      if (!current) return;
      const title = mounted?.movie.title?.value;
      void change({ type: 'SITE_MOVIE:SET_FAVORITE', ref, isFavorite: current.isFavorite !== true, ...sourceWriteExpectation(current), expectedBindingRevision: current.bindingRevision, ...(title && title.length <= 4096 ? { title } : {}), ...detailCategories() });
    });
    retry.addEventListener('click', () => { keepFeedbackOnNextLoad = false; void load(); });
    unlink.addEventListener('click', () => { if (current) void change({ type: 'SITE_MOVIE:UNBIND', ref, ...sourceWriteExpectation(current), expectedBindingRevision: current.bindingRevision }); });
    search.addEventListener('submit', event => {
      event.preventDefault(); if (!valid() || busy || !current) return;
      const query = input.value.trim(); if (!query) { feedback.textContent = '请输入影片番号或标题'; return; }
      const revision = current.bindingRevision; const sourceExpected = sourceWriteExpectation(current); readSerial += 1; setBusy(true); results.replaceChildren(); feedback.textContent = '正在查找…';
      void requestLocalMovie({ type: 'SITE_MOVIE:SEARCH', ref, query }).then(response => {
        if (!valid()) return;
        const candidates = response.candidates ?? []; feedback.textContent = candidates.length ? '请确认影片后再关联' : '没有找到已有记录';
        for (const candidate of candidates) {
          const row = document.createElement('div'); row.className = 'candidate';
          const text = document.createElement('span'); text.textContent = `${candidate.videoCode ? candidate.videoCode + ' · ' : ''}${candidate.title} · ${labels[candidate.status]}`;
          const bind = document.createElement('button'); bind.type = 'button'; bind.textContent = '关联这条记录';
          bind.addEventListener('click', () => { void change({ type: 'SITE_MOVIE:BIND', ref, legacyRecordId: candidate.id, ...sourceExpected, expectedBindingRevision: revision }); });
          row.append(text, bind); results.append(row);
        }
      }).catch(error => { if (valid()) feedback.textContent = error instanceof Error ? error.message : '查找失败，请重试'; })
        .finally(() => { if (valid()) setBusy(false); });
    });
    mounted = { key, anchor, host, dispose: () => { listPicker.dispose(); nativeSection.dispose(); }, refresh: () => { if (busy) refreshPending = true; else void load(); }, movie };
    void load();
  }
  return { update, refresh: () => mounted?.refresh(), dispose: clear };
}
