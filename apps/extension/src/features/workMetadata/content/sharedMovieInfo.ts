/** @file sharedMovieInfo.ts @description 明确关联记录的只读展示；状态与播放标记分开 @module features/workMetadata */
import type { SiteMovieMedia, SiteMovieView } from '../../../shared/protocols/siteMovie';
export function mediaBadges(media: SiteMovieMedia | undefined): string[] {
  if (!media) return [];
  const badges: string[] = [];
  const inLibrary = media.pinned?.inLibrary ?? (media.state === 'ready' && media.inLibrary);
  const watched = media.pinned?.realWatched ?? (media.state === 'ready' && media.realWatched);
  if (inLibrary) badges.push(media.pinned?.inLibrary === true ? '已入库（手动）' : '已入库');
  if (watched) badges.push(media.pinned?.realWatched === true ? '真实已看（手动）' : '真实已看');
  return badges;
}
export function createSharedMovieInfo(document: Document) {
  const root = document.createElement('div'); root.className = 'shared-info'; root.hidden = true;
  const media = document.createElement('p'); media.dataset.siteMovieMedia = ''; media.setAttribute('aria-live', 'polite');
  const details = document.createElement('details');
  const summary = document.createElement('summary'); summary.textContent = '已有记录资料';
  const values = document.createElement('dl'); details.append(summary, values); root.append(media, details);
  function row(label: string, value: string) {
    if (!value) return;
    const wrapper = document.createElement('div'); const term = document.createElement('dt'); const content = document.createElement('dd');
    term.textContent = label; content.textContent = value; wrapper.append(term, content); values.append(wrapper);
  }
  return { root, render(view: SiteMovieView): void {
    root.hidden = view.authority.kind !== 'legacy'; media.textContent = ''; values.replaceChildren();
    if (root.hidden) return;
    const state = view.media;
    const labels = mediaBadges(state);
    if (state?.state === 'unavailable') labels.push('媒体状态暂时无法读取，可重新读取');
    if (state?.state === 'ready' && !state.inLibrary && state.pinned?.inLibrary !== false) labels.push('当前未命中媒体库');
    if (state?.pinned?.inLibrary === false) labels.push('入库标记已手动关闭');
    if (state?.pinned?.realWatched === false) labels.push('真实已看标记已手动关闭');
    media.textContent = labels.join(' · ');
    const shared = view.shared; details.hidden = !shared;
    if (!shared) return;
    row('拓展收藏', shared.isFavorite ? '已收藏' : '未收藏');
    row('标签', shared.tags.join('、')); row('个人标签', shared.userTags.join('、'));
    if (shared.userRating !== undefined) row('个人评分', String(shared.userRating));
    row('备注', shared.notes ?? ''); row('个人短评', shared.userNotes ?? '');
  } };
}
