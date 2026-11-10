/** 后台单实例串行保存本机自动检查授权，恢复入口不导入此键。 */
import { SOURCE_SCHEDULING_KEY, parseSourceSchedulingState, type SourceSchedulingState } from '../../shared/protocols/sourceSubscriptionScheduling';
let pending: Promise<unknown> = Promise.resolve();
async function readStored(): Promise<SourceSchedulingState> {
  return parseSourceSchedulingState((await chrome.storage.local.get(SOURCE_SCHEDULING_KEY))[SOURCE_SCHEDULING_KEY]);
}
export async function readSourceSchedulingState(): Promise<SourceSchedulingState> {
  await pending.catch(() => {});
  return readStored();
}
export function updateSourceSchedulingState(mutate: (state: SourceSchedulingState) => SourceSchedulingState): Promise<SourceSchedulingState> {
  const operation = pending.catch(() => {}).then(async () => {
    const next = parseSourceSchedulingState(mutate(await readStored()));
    await chrome.storage.local.set({ [SOURCE_SCHEDULING_KEY]: next });
    return next;
  });
  pending = operation;
  return operation;
}
