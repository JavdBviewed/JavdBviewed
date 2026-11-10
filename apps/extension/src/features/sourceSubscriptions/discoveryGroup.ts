/** 只投影已确认成员的逐维选择；身份由事务内的关系读取决定。 */
import type { SourceDiscoveredWork } from '../../shared/protocols/sourceSubscription';
import { readDiscoveryChoices } from './state';
export function projectDiscoveryState(works: SourceDiscoveredWork[]) {
  const choices = works.map(readDiscoveryChoices);
  const dimension = (field: 'isRead' | 'isHidden') => {
    const yes = choices.some(choice => choice[field] === true);
    const no = choices.some(choice => choice[field] === false);
    return { value: yes && !no, conflict: yes && no };
  };
  const read = dimension('isRead'); const hidden = dimension('isHidden');
  return { isRead: read.value, isHidden: hidden.value, conflicts: { isRead: read.conflict, isHidden: hidden.conflict } };
}
