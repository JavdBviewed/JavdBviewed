/**
 * @file mediaStateDiagReadout.ts
 * @description 把取证内核的读数拼成界面上那几句话（也是「复制这段」复制走的文本）
 * @module apps/dashboard/pages/media
 *
 * 判定的事实一句都不在这里重写：结论与逐环读数全部来自 `dashboard/mediaStateDiagEntry`。
 * 这里只做拼装，并把内核文案里的实现词换成给人看的说法（mediaStateDiagWords.ts）。
 *
 * 行的顺序就是排查时想问的顺序：这一条现在怎么样 → 卡在第几环、那一环叫什么
 * → 下一步能做什么 → 九环逐条（给我们看趋势）→ 这份读数是怎么来的。
 *
 * 产出的文本里没有凭据：内核的返回值本身就把地址压成「类型:机器名:端口」、
 * 凭据类字段整件丢弃（mediaStateDiagEntry 的 scrub），这里只取其中的结论与计数。
 */
import {
  describeDiagRings,
  describeDiagStoppedRing,
  diagRingNextStep,
  findBannedDiagWords,
  toPlainDiagWords,
} from './mediaStateDiagWords';

/** 面板在页面上的节点标识；唯一出处在这里，页面与用例都引这一个常量。 */
export const MEDIA_STATE_DIAG_PANEL_ID = 'media-state-diag';

/** 一份读数的界面呈现结果。 */
export type MediaStateDiagReadout = {
  /** 第一句：这一条现在是什么情况（内核结论的人话版）。 */
  headline: string;
  /** 结论之外还要画的几行；「复制这段」的文本 = headline + 这些行。 */
  detailLines: string[];
  /** 整段文本（界面与剪贴板共用同一份，保证「看到的」与「复制走的」一字不差）。 */
  text: string;
  /** 拼完仍残留的实现词（正常应为空；不为空说明内核加了新词没配替换）。 */
  leftoverWords: string[];
};

/** 只取拼装需要的字段（内核返回值的子集，避免把整份类型到处传染）。 */
export type MediaStateDiagReadoutInput = {
  input?: { given?: string };
  verdict?: { reading?: string; action?: string };
  join?: {
    requested?: string;
    recordFound?: boolean;
    stoppedAtRing?: number | null;
    rings?: ReadonlyArray<{ ring: number; name: string; passed: boolean; finding: string }>;
    display?: { chip?: string };
  } | null;
};

/** 读数时刻（本机时区，到分钟）：复制出去的文本要能说清是什么时候读的。 */
function formatClock(ms: number): string {
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 这份读数的来历说明（固定一句，界面上的「不改动」承诺也说这一句）。 */
const READOUT_PROVENANCE = '这份读数只看了本机已经存下的名单和设置，没有发任何请求；地址只留机器名和端口，登录信息一个字节都不带。';

/** 把内核读数拼成界面文本。 */
export function buildMediaStateDiagReadout(
  result: MediaStateDiagReadoutInput,
  nowMs: number = Date.now(),
): MediaStateDiagReadout {
  const given = String(result?.input?.given ?? '').trim();
  const join = result?.join ?? null;
  const stoppedAtRing = join?.stoppedAtRing ?? null;

  const headline = toPlainDiagWords(result?.verdict?.reading ?? '这次没读到结论');
  const lines: string[] = [];
  // 第一行就是结论：界面画出来的顺序与复制走的顺序一致。
  lines.push(headline);
  if (given) lines.push(`问的是：${given}`);
  if (nowMs) {
    const clock = formatClock(nowMs);
    if (clock) lines.push(`读数的时间：${clock}`);
  }

  // 内核那句结论里已经带「第 N 环（环名）」，只有它没带上时才补一行，免得同一件事说两遍。
  const stoppedLine = describeDiagStoppedRing(stoppedAtRing);
  const ringNumber = Number(stoppedAtRing);
  const headlineCarriesRing = Number.isFinite(ringNumber) && ringNumber >= 1 && headline.includes(`第 ${ringNumber} 环`);
  // 番号库里压根没这条时，结论那句已经把情况说完了，别再报一个环号把人绕回去。
  if (stoppedLine && !headlineCarriesRing && join?.recordFound !== false) lines.push(stoppedLine);

  // 「下一步」优先用内核那句（它按第几环没过给，与判定同一出处）；
  // 那句里还留着内部说法或在教人敲控制台时，才退到界面自己的一份人话。
  const kernelNextStep = toPlainDiagWords(result?.verdict?.action ?? '');
  const nextStep = kernelNextStep
    && !findBannedDiagWords(kernelNextStep).length
    && !kernelNextStep.includes('window.')
    && !kernelNextStep.includes('控制台')
    ? kernelNextStep
    : diagRingNextStep(stoppedAtRing);
  lines.push(`下一步：${nextStep}`);

  const everyRing = describeDiagRings(join?.rings);
  if (everyRing) lines.push(`九环逐条：${everyRing}`);

  const chip = String(join?.display?.chip ?? '').trim();
  if (chip && !headline.includes('牌子')) lines.push(`界面上现在：挂着「${chip}」这枚牌子`);

  lines.push(READOUT_PROVENANCE);

  // 界面画的是 headline + detailLines；复制走的 text 就是这两份按同一顺序拼起来，
  // 保证「屏幕上看到的」与「复制走的」是同一串字。
  const detailLines = lines.filter((line) => line !== headline);
  const text = [headline, ...detailLines].join('\n');
  return {
    headline,
    detailLines,
    text,
    leftoverWords: findBannedDiagWords(lines.join('\n')),
  };
}
