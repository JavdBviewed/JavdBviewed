/** 一张发现卡保留所有原始来源；冲突由用户明确选择，不静默吞掉false。 */
import type { ReactElement } from 'react';
import { Button } from '../../../../ui/primitives/Button/Button';
import type { SourceDiscoveryGroup, SourceDiscoveryGroupRequest } from '../../../../shared/protocols/sourceDiscoveryGroup';
type StateAction = Extract<SourceDiscoveryGroupRequest, { type: 'SOURCE_SUBSCRIPTION:GROUP_STATE' }>;
export function SourceDiscoveryCard({ group, disabled, onAction }: { group: SourceDiscoveryGroup; disabled: boolean; onAction: (action: StateAction) => void }): ReactElement {
  const first = group.works[0];
  const title = typeof first.movie.fields.title?.value === 'string' ? first.movie.fields.title.value : first.movie.ref.externalId;
  const prefix = group.works.length > 1 ? '整组' : '';
  const label = (field: 'isRead' | 'isHidden', value: boolean) => prefix + (field === 'isRead' ? value ? '标为已读' : '标为未读' : value ? '隐藏' : '恢复显示');
  const apply = (field: 'isRead' | 'isHidden', value: boolean) => onAction({ type: 'SOURCE_SUBSCRIPTION:GROUP_STATE', key: group.key, field, value, expectedMembers: group.members, ...(group.token ? { expectedGroupToken: group.token } : {}) });
  return <article data-source-discovery-group className="min-w-0 rounded-[var(--radius-2)] border border-[var(--color-border)] p-3">
    <h3 className="m-0 break-words text-sm font-semibold">{title}</h3>
    <p className="my-2 text-xs text-[var(--color-fg-muted)]">{group.isRead ? '已读' : '未读'} · {group.works.length} 个影片来源{group.basis === 'proven-identity' ? ' · 已按作品依据自动关联' : group.basis === 'explicit-source' ? ' · 已关联到作品目标' : group.basis === 'explicit-legacy' ? ' · 已手动关联' : ''}</p>
    <ul className="my-3 list-none space-y-2 p-0 text-xs">
      {group.works.map(work => <li key={work.key} className="break-words">
        <a href={work.movie.sourceUrl} target="_blank" rel="noopener noreferrer">{work.movie.ref.siteId} · {typeof work.movie.fields.code?.value === 'string' ? work.movie.fields.code.value : work.movie.ref.externalId}</a>
        <span className="text-[var(--color-fg-muted)]"> · 来源：{work.sources.map(source => source.name).join('、')}</span>
      </li>)}
    </ul>
    {(group.conflicts.isRead || group.conflicts.isHidden) && <p className="text-xs leading-6" role="status">
      {group.conflicts.isRead && '已读状态不一致，暂按未读显示。'}{group.conflicts.isHidden && '隐藏状态不一致，暂保持可见。'}可以选择下面的操作统一状态。
    </p>}
    <div className="flex flex-wrap gap-2">
      {(['isRead', 'isHidden'] as const).flatMap(field => (group.conflicts[field] ? [true, false] : [!group[field]]).map(value =>
        <Button key={`${field}-${value}`} size="sm" variant="secondary" disabled={disabled} onClick={() => apply(field, value)}>{label(field, value)}</Button>))}
    </div>
  </article>;
}
