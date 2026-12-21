/**
 * @file failureMessage.ts
 * @description 页内播放失败文案：解析阶段按真实原因显示，只有播放阶段的 401/403/黑屏才提示防盗链
 * @module features/inlinePlayer
 */
import type { InlinePlayResolveResult } from './types';

const UNREACHABLE_REASON_RE = /不可达|网络错误|超时/;
const SEARCH_EMPTY_REASON_RE = /搜索无结果/;

/** 解析阶段全源失败标题（未找到可播放源 / 源页面不可达 / 搜索无结果） */
export function resolutionFailureHeadline(result: InlinePlayResolveResult | null): string {
  const attempts = result && result.status === 'fail' ? result.attempts : [];
  const reasons = attempts.filter((attempt) => !attempt.ok).map((attempt) => attempt.reason);
  if (reasons.length === 0) return '未找到可播放源';
  if (reasons.every((reason) => UNREACHABLE_REASON_RE.test(reason))) return '源页面不可达';
  if (reasons.every((reason) => SEARCH_EMPTY_REASON_RE.test(reason))) return '搜索无结果';
  return '未找到可播放源';
}

export const RESOLUTION_FAILURE_HINT = '可以换下一个源或重试；也可复制直链或用 PotPlayer 打开。';

export interface PlaybackFailurePresentation {
  title: string;
  hint: string;
}

/** 播放阶段失败文案：403/401 或黑屏拦截才提防盗链与换源 */
export function playbackFailurePresentation(reason: string): PlaybackFailurePresentation {
  const blocked = /403|401|防盗链|黑屏/.test(reason);
  if (blocked) {
    return {
      title: '播放失败（被防盗链拦截）',
      hint: '当前源在播放阶段被拦截（403/黑屏），建议换下一个源；PotPlayer 会挑不校验 Referer 的源，通常能直接放。',
    };
  }
  return {
    title: '播放失败（当前源无法起播）',
    hint: '当前源播放失败，建议换下一个源重试；PotPlayer 会挑不校验 Referer 的源，通常能直接放。',
  };
}
