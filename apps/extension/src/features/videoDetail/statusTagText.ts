/**
 * @file statusTagText.ts
 * @description 站点状态标签的文字判定（简繁双语）：只认"意思"，不认某一套字形
 * @module features/videoDetail
 *
 * 背景（issue #60，2026-12-09）：JavDB 加了简体中文之后，页面标签从「我看過這部影片」
 * 变成「我看过这部电影」一类的写法。此前多处按繁体字面量或按整串正则匹配，
 * 简体下一律不命中 —— 表现是"点了看过，扩展这边状态还是已浏览，也没有任何提示"。
 *
 * 判定口径：先去掉空白与标点，再按"包含关系"认三件事：
 *   - 看过：含「我看过」/「我看過」，或开头是「已看过」/「已看過」
 *   - 想看：含「我想看」
 * 不做整串相等比较：站点随时会加字（"这部电影" / "此影片" / "了"），整串相等必然再坏一次。
 */

/** 去空白与常见标点，只留字。 */
function normalize(text: string): string {
  return String(text ?? '').replace(/[\s\u3000·・.,，。:：;；!！?？、"'“”‘’()（）[\]【】—–-]/g, '');
}

/** 这段文字表示「看过」吗（简繁皆认）。 */
export function isViewedStatusText(text: string): boolean {
  const t = normalize(text);
  if (!t) return false;
  return t.includes('我看过') || t.includes('我看過') || t.startsWith('已看过') || t.startsWith('已看過');
}

/** 这段文字表示「想看」吗（简繁皆认）。 */
export function isWantStatusText(text: string): boolean {
  const t = normalize(text);
  if (!t) return false;
  return t.includes('我想看') || t.includes('我想看這') || t.includes('我想看这');
}

/** 把一段标签文字判成状态；认不出返回 null。 */
export function matchStatusTagText(text: string): 'viewed' | 'want' | null {
  if (isViewedStatusText(text)) return 'viewed';
  if (isWantStatusText(text)) return 'want';
  return null;
}
