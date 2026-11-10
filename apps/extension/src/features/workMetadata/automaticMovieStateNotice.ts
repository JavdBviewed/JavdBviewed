import type { SiteMovieView } from '../../shared/protocols/siteMovie';
export function automaticMovieStateNotice(view: SiteMovieView): string {
  if (!view.group) return '';
  const { count, conflicts } = view.group;
  const fields = [conflicts.status && '观看状态', conflicts.favorite && '收藏', conflicts.lists.length > 0 && '清单'].filter(Boolean);
  return `已识别 ${count} 个同作品来源，共享拓展内状态。${fields.length ? `${fields.join('、')}存在不同选择，` : ''}本次选择会应用到这组来源。`;
}
