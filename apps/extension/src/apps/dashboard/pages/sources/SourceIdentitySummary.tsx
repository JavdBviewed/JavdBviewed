import type { ReactElement } from 'react';
import type { SourceIdentityResolution } from '../../../../shared/protocols/sourceIdentity';
/** Explain the available evidence without claiming a cross-site merge has taken place. */
export function SourceIdentitySummary({ identity }: { identity: SourceIdentityResolution }): ReactElement {
  const label = identity.status === 'proven'
    ? identity.edition === 'catalog-censored' ? '有码' : identity.edition === 'catalog-uncensored' ? '无码' : '已确认分类'
    : '';
  return <section className="border-t border-[var(--color-border)] pt-3" aria-label="跨站识别依据">
    <h3 className="m-0 text-sm font-semibold">跨站识别依据</h3>
    <p className="mb-0 text-xs leading-6 text-[var(--color-fg-muted)]">{identity.status === 'proven'
      ? `已确认此来源的影片分类：${label}。其他站点也需独立确认，才能按同一作品对应。`
      : identity.status === 'conflict'
        ? '已保存页面的番号或分类不一致，暂不自动关联。各份来源资料会保留。'
        : '当前信息不足以确认跨站对应。正常浏览详情页时会继续补充依据。'}</p>
  </section>;
}
