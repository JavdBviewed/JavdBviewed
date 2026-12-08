/**
 * @file mediaStateDiagWords.ts
 * @description 把「这条为什么没算已看」的取证读数说成人话：只换说法，不改判断
 * @module apps/dashboard/pages/media
 *
 * 判定全部来自 `dashboard/mediaStateDiagEntry`：同一套九环读数、同一份脱敏，这一层不做任何判断。
 * 它只负责两件事：
 * 1. 把内核文案里的实现词换成给人看的说法（见 PLAIN_WORD_RULES 与 toPlainDiagWords）；
 * 2. 把「这一环叫什么、下一步能做什么」按第几环列出来——这两句在界面上出现，控制台那份不动。
 *
 * 为什么要这一层：取证入口原先只能在控制台里调用，输出按控制台口径写；
 * 搬上界面后同一句话要给用户读，实现词就得换掉
 * （口径见 .trellis/spec/shared/user-status-reports.md 第 5 节）。
 * 界面用例与 tests/regression/mediaStateDiagPanelMount.test.ts 一起钉住：
 * 渲染出来的文本里不许出现 BANNED_DIAG_WORDS 中的任何一个词，也不许出现任何凭据。
 */

/** 九环各自叫什么（第 N 环 → 给人看的一句话），与取证内核的九环一一对应。 */
export const DIAG_RING_NAMES: readonly string[] = [
  '资料库同步的开关',
  '哪一台服务器算数',
  '本机有没有拿到资料库名单',
  '这条的番号能不能拿去查',
  '番号在名单里对上了没有',
  '对上的那一条算不算已看',
  '本机记没记住你看过它',
  '同一条存了几种写法时用了哪一种',
  '界面拿不拿得到这一条',
];

/** 每一环没过时，用户下一步能做的事（界面文案，不参与判定）。 */
export const DIAG_RING_NEXT_STEPS: readonly string[] = [
  '在设置里把媒体库同步打开，再同步一次',
  '检查设置里那台服务器：地址写法（大小写、端口、路径都算）、有没有被停用、登录信息填没填',
  '先点一次「同步资料库」，让本机拿到名单',
  '把这条记录的番号补全成 ABC-123 这种完整写法',
  '对那台服务器重新同步一次；或者确认名单里这个番号到底存成什么写法',
  '在资料库里把它标成已看，或者把进度看到 90% 以上，再同步一次',
  '在那台服务器上重新播一次（新的播放时间会盖过那次取消已看）；或者在编辑里手工标成已看',
  '把番号补成完整写法，让第一次就能对上',
  '回番号库用本机数据刷新一次（列表直接走服务器时不挂牌子）；并确认这条没在回收站里',
];

/**
 * 界面上不许出现的实现词。用例拿这份名单扫渲染结果：
 * 命中任何一个就是红——所以往内核里加新词时，要么在这儿配好替换，要么别上界面。
 */
export const BANNED_DIAG_WORDS: readonly string[] = [
  '判定链',
  '归一',
  '候选',
  '遮蔽',
  '两维',
  '命中表',
  '主键',
  '令牌',
  '口径',
  '兜底',
  '闭环',
  '落库',
  '幂等',
  '收口',
  '投影',
  '来源依据',
  '墓碑',
  '出件',
  '拉齐',
  '软删除',
  'LWW',
  'dry-run',
];

/** 实现词 → 人话；先长串后短串，避免替换到一半被短串截断。 */
const PLAIN_WORD_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/await window\.__JAVDB_MEDIA_STATE_DIAG__\([^)]*\)/g, '把这段读数整段发给我们'],
  [/（emby\.libraryEnabled）/g, '（设置里媒体库同步那一项）'],
  [/（enabled=false）/g, '（这台被关掉了）'],
  [/都是 false/g, '两项都不算'],
  [/归一不出/g, '整理不出能拿去查的'],
  [/归一后是/g, '整理成标准写法是'],
  [/归一后的/g, '标准写法下的'],
  [/归一后/g, '按标准写法'],
  [/归一键/g, '标准写法键'],
  [/归一/g, '整理成标准写法'],
  [/候选键/g, '要试的几种写法'],
  [/候选顺序/g, '几种写法的先后'],
  [/个候选/g, '种写法'],
  [/候选/g, '几种写法'],
  [/没有遮蔽/g, '没有被挡住'],
  [/遮蔽/g, '被前面的写法挡住'],
  [/判定链/g, '这条判断'],
  [/命中表/g, '判定结果'],
  [/主键/g, '记录编号'],
  [/两维/g, '「已入库」和「已看」两项'],
  [/videoCode=/g, '番号（存档里写的）'],
  [/\bid=/g, '记录编号='],
  [/登录令牌/g, '登录用的口令'],
  [/令牌/g, '口令'],
  [/口径/g, '判断标准'],
  [/兜底/g, '再试另一种写法'],
  [/闭环/g, '走通'],
  [/落库/g, '存进本机'],
  [/幂等/g, '重复点也一样'],
  [/收口/g, '收尾'],
  [/投影/g, '换算'],
  [/来源依据/g, '依据'],
  [/墓碑/g, '已删除记录'],
  [/出件/g, '打包'],
  [/拉齐/g, '数量对上'],
  [/软删除/g, '先记一笔已删除'],
  [/LWW/g, '谁的时间戳新听谁的'],
  [/dry-run/g, '只报数不改动'],
];

/** 把一段实现口径的文本换成给人读的说法（不改事实、不改判定）。 */
export function toPlainDiagWords(text: unknown): string {
  let out = String(text ?? '');
  for (const [from, to] of PLAIN_WORD_RULES) {
    out = out.replace(from, to);
  }
  return out.trim();
}

/** 第几环没过的那句话；全过了返回空串。 */
export function describeDiagStoppedRing(stoppedAtRing: unknown): string {
  const ring = Number(stoppedAtRing);
  if (!Number.isFinite(ring) || ring < 1) return '';
  const name = DIAG_RING_NAMES[ring - 1] || `第 ${ring} 环说的内容`;
  return `卡在第 ${ring} 环：${name}`;
}

/** 第几环没过时下一步能做什么；对不上号就给一句通用收尾。 */
export function diagRingNextStep(stoppedAtRing: unknown): string {
  const ring = Number(stoppedAtRing);
  if (!Number.isFinite(ring) || ring < 1) {
    return '还是没看到牌子的话，把这段读数整段发给我们';
  }
  return DIAG_RING_NEXT_STEPS[ring - 1] || '还是没看到牌子的话，把这段读数整段发给我们';
}

/** 九环逐条：`1 过了 · 2 过了 · 3 没过 · …`（顺序按内核给的环号）。 */
export function describeDiagRings(
  rings: ReadonlyArray<{ ring: number; passed: boolean }> | null | undefined,
): string {
  if (!Array.isArray(rings)) return '';
  return rings
    .map((row) => `${row.ring} ${row.passed ? '过了' : '没过'}`)
    .join(' · ');
}

/** 扫一段文本里还残留哪些实现词（用例与界面自检共用）。 */
export function findBannedDiagWords(text: string): string[] {
  const source = String(text ?? '');
  return BANNED_DIAG_WORDS.filter((word) => source.includes(word));
}
