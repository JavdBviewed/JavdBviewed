import { SimpleActorAvatar } from '../../../components/SimpleActorAvatar';
import type { ActorPagedSearchResult, ActorRecord } from '../../../types';
import { buildActorSiteEmptyHint, DEFAULT_ACTOR_SITE_FILTER, type ActorSiteFilter } from './actorSiteFilterModel';
import { buildActorCardHtml } from './cardViewModel';

export interface ActorListRuntimeOptions {
  currentQuery: string;
  currentViewMode: 'list' | 'card';
  selectedActorIds: Set<string>;
  subscribedActorIds: Set<string>;
  showBlacklistBadge: boolean;
  /** 当前类别（jp-av / av-live）；决定空列表怎么说 */
  siteFilter?: ActorSiteFilter;
  openActorWorks(actorId: string): void;
  selectActor(actorId: string, isSelected: boolean): void;
  setupActorCard(actor: ActorRecord): void;
  updateBatchUi(): void;
}

export function renderActorListRuntime(
  container: HTMLElement,
  result: ActorPagedSearchResult,
  options: ActorListRuntimeOptions,
): void {
  if (result.actors.length === 0) {
    const hintText = options.siteFilter
      ? buildActorSiteEmptyHint(options.siteFilter, !!options.currentQuery)
      : (options.currentQuery ? '未找到匹配的演员' : '暂无演员数据');
    // 只有默认类别（JP-AV）才提示"点同步按钮"，AV-LIVE 没有这条路径
    const hintTip = options.siteFilter && options.siteFilter !== DEFAULT_ACTOR_SITE_FILTER
      ? ''
      : (!options.currentQuery ? '<div class="no-actors-hint">点击同步按钮从JavDB同步演员数据</div>' : '');
    container.innerHTML = `
                <div class="no-actors">
                    <div class="no-actors-icon">👤</div>
                    <div class="no-actors-text">
                        ${hintText}
                    </div>
                    ${hintTip}
                </div>
            `;
    return;
  }

  const actorCards = result.actors
    .map(actor => buildActorCardHtml(actor, {
      viewMode: options.currentViewMode,
      isSubscribed: options.subscribedActorIds.has(actor.id),
      showBlacklistBadge: options.showBlacklistBadge,
      query: options.currentQuery,
    }))
    .join('');

  const containerClass = options.currentViewMode === 'card' ? 'actor-grid' : 'actor-list';
  container.innerHTML = `<div class="${containerClass}">${actorCards}</div>`;

  if (options.currentViewMode === 'list') {
    container.classList.add('list-view');
  } else {
    container.classList.remove('list-view');
  }

  result.actors.forEach(actor => {
    const actorCard = container.querySelector(`[data-actor-id="${actor.id}"].actor-card`) as HTMLElement | null;
    // actor.id 可能是 `site:username` 这类带冒号的值，不能直接拼进 #id 选择器；按 id 精确取。
    const avatarContainer = document.getElementById(`actor-avatar-${actor.id}`) as HTMLElement | null;

    if (options.selectedActorIds.has(actor.id)) {
      actorCard?.classList.add('selected');
    }

    if (actorCard) {
      if (actor.avatarUrl) {
        actorCard.setAttribute('data-has-avatar', 'true');
        actorCard.style.setProperty('--avatar-bg', `url("${actor.avatarUrl}")`);
      }

      actorCard.addEventListener('click', event => {
        if ((event.target as HTMLElement).closest('button, a, .actor-social-link')) {
          return;
        }

        const isSelected = options.selectedActorIds.has(actor.id);
        options.selectActor(actor.id, !isSelected);
      });
    }

    if (avatarContainer) {
      // 根据视图模式设置头像大小
      const avatarSize = options.currentViewMode === 'card' ? 'large' : 'small';
      const avatarElement = SimpleActorAvatar.create(
        actor.id,
        actor.avatarUrl,
        actor.gender,
        avatarSize,
        actorId => options.openActorWorks(actorId),
      );
      avatarContainer.appendChild(avatarElement);
    }

    options.setupActorCard(actor);
  });

  options.updateBatchUi();
}
