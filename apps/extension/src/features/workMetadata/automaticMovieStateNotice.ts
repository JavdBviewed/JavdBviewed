import type { SiteMovieView } from '../../shared/protocols/siteMovie';
export function automaticMovieStateNotice(view: SiteMovieView): string {
  if (!view.group) return '';
  const { count, conflicts } = view.group;
  const fields = [conflicts.status && '观看状态', conflicts.favorite && '收藏', conflicts.lists.length > 0 && '清单'].filter(Boolean);
  if (view.group?.basis === 'explicit-source') return `已手动关联 ${count} 个来源，共用目标作品的拓展状态；各来源原有选择保留。`;
  return `已识别 ${count} 个同作品来源，共享拓展内状态。${fields.length ? `${fields.join('、')}存在不同选择，` : ''}本次选择会应用到这组来源。`;
}
