/**
 * @file scheduler.ts
 * @description 月度洞察月报生成定时器 + WebDAV 自动同步闹钟
 * @module apps/background
 */
import { insViewsRange, insReportsGet, insReportsPut } from '../../platform/storage/indexedDb';
import { aggregateMonthly, buildInsightsVisualFields, generateReportHTML } from '../../features/insights';
import { getSettings } from '../../utils/storage';
import { triggerWebDAVAutoUpload } from '../../features/webdavSync/background/controller';
import { publishLocalMessage } from '../../features/messageCenter/application/localMessages';

export const INSIGHTS_ALARM = "insights-monthly";    // 月度洞察月报的 chrome.alarms 名称
export const WEBDAV_SYNC_ALARM = 'webdav-auto-sync';  // WebDAV 自动同步闹钟名称

export interface SchedulerSettings {
  enabled: boolean;                                    // 是否启用定时月报
  minuteOfDay: number;                                 // 每月1号的触发分钟偏移（0-1439）
}

function ym(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;  // 返回 "YYYY-MM" 格式
}

/**
 * 计算某月份的起止日期：start = 当月1日，end = 当月最后一天
 */

function monthStartEnd(month: string): { start: string; end: string } {
  const [y, m] = month.split('-').map(v => Number(v));
  const start = `${y}-${String(m).padStart(2,'0')}-01`;
  const end = new Date(y, m, 0).toISOString().slice(0, 10);
  return { start, end };
}

/**
 * 加载月报 HTML 模板
 */
async function loadTemplate(): Promise<string> {
  try {
    const url = chrome.runtime.getURL('assets/templates/insights-report.html');
    const res = await fetch(url);
    return await res.text();
  } catch {
    return '<!doctype html><html><body><p>模板加载失败</p></body></html>';
  }
}

/**
 * 确保某月份有最终版本月报，若没有则生成
 * @returns 是否生成了新月报（false = 已存在最终版本）
 */
async function ensureReportForMonth(month: string): Promise<boolean> {
  const exists = await insReportsGet(month);
  if (exists && exists.status === 'final') return false;
  const { start, end } = monthStartEnd(month);
  const days = await insViewsRange(start, end);
  // 读取聚合参数设置
  const settings = await getSettings();
  const ins = settings?.insights || {};
  // 读取上月范围
  try {
    const [y, m] = month.split('-').map(v => Number(v));
    let py = y, pm = m - 1; if (pm <= 0) { py -= 1; pm = 12; }
    const pStart = `${py}-${String(pm).padStart(2,'0')}-01`;
    const pEnd = new Date(py, pm, 0).toISOString().slice(0, 10);
    const prevDays = await insViewsRange(pStart, pEnd);
    var stats = aggregateMonthly(days, {
      topN: ins.topN ?? 10,
      previousDays: prevDays,
      changeThresholdRatio: ins.changeThresholdRatio,
      minTagCount: ins.minTagCount,
      risingLimit: ins.risingLimit,
      fallingLimit: ins.fallingLimit,
    });
  } catch {
    var stats = aggregateMonthly(days, {
      topN: ins.topN ?? 10,
      changeThresholdRatio: ins.changeThresholdRatio,
      minTagCount: ins.minTagCount,
      risingLimit: ins.risingLimit,
      fallingLimit: ins.fallingLimit,
    });
  }
  const tpl = await loadTemplate();
  const topBrief = (stats.tagsTop || []).slice(0, 5).map(t => `${t.name}(${t.count})`).join('、');
  const changeIns: string[] = [];
  try {
    const ch = stats?.changes || { newTags: [], rising: [], falling: [] } as any;
    if (Array.isArray(ch.newTags) && ch.newTags.length) changeIns.push(`新出现标签：${ch.newTags.slice(0,5).join('、')}`);
    if (Array.isArray(ch.rising) && ch.rising.length) changeIns.push(`明显上升：${ch.rising.slice(0,5).join('、')}`);
    if (Array.isArray(ch.falling) && ch.falling.length) changeIns.push(`明显下降：${ch.falling.slice(0,5).join('、')}`);
  } catch {}
  const metrics = (stats as any)?.metrics || {};
  const top3 = typeof metrics.concentrationTop3 === 'number' && isFinite(metrics.concentrationTop3) ? (metrics.concentrationTop3 * 100).toFixed(1) + '%' : '-';
  const hhi = typeof metrics.hhi === 'number' && isFinite(metrics.hhi) ? metrics.hhi.toFixed(4) : '-';
  const ent = typeof metrics.entropy === 'number' && isFinite(metrics.entropy) ? metrics.entropy.toFixed(2) : '-';
  const trend = typeof metrics.trendSlope === 'number' ? (metrics.trendSlope > 0.1 ? '上升' : (metrics.trendSlope < -0.1 ? '回落' : '平稳')) : '-';
  const risingTop = (stats as any)?.changes?.risingDetailed?.[0];
  const fallingTop = (stats as any)?.changes?.fallingDetailed?.[0];
  const styleShift = (risingTop && fallingTop)
    ? `风格变化：偏好从「${fallingTop.name}」向「${risingTop.name}」迁移（+${(Math.abs(risingTop.diffRatio || 0) * 100).toFixed(1)} 个百分点）`
    : '';
  const insightList = [
    topBrief ? `本月偏好标签集中于：${topBrief}` : '数据量较少，暂无法判断主要偏好',
    `集中度与分散度：Top3 占比 ${top3}，HHI ${hhi}，熵 ${ent}`,
    `趋势：总体 ${trend}`,
    ...(styleShift ? [styleShift] : []),
    `累计观看天数：${days.length} 天`,
    ...changeIns,
  ].map(s => `<li>${s}</li>`).join('');
  
  // 构建排行表格和变化趋势
  const topList: any[] = Array.isArray((stats as any)?.tagsTop) ? (stats as any).tagsTop : [];
  const totalAllNum: number = Number((stats as any)?.metrics?.totalAll) || topList.reduce((s, t) => s + (Number(t?.count) || 0), 0) || 1;
  const esc = (s: any) => String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
  const pct = (r: any) => {
    const v = typeof r === 'number' && isFinite(r) ? r : (Number(r) || 0);
    return (v * 100).toFixed(1) + '%';
  };
  const rankingRows = topList.map((t, i) => {
    const ratio = (typeof t?.ratio === 'number' && isFinite(t.ratio)) ? t.ratio : ((Number(t?.count) || 0) / totalAllNum);
    return `<tr><td>${i + 1}</td><td>${esc(t?.name)}</td><td>${Number(t?.count) || 0}</td><td>${pct(ratio)}</td></tr>`;
  }).join('');
  
  const ch = (stats as any)?.changes || { newTags: [], rising: [], falling: [], risingDetailed: [], fallingDetailed: [], newTagsDetailed: [] };
  let changesContent = '';
  if (Array.isArray(ch.risingDetailed) && ch.risingDetailed.length > 0) {
    changesContent += '<h3>📈 上升标签</h3><ul>';
    ch.risingDetailed.slice(0, 5).forEach((item: any) => {
      const diffPct = ((item.diffRatio || 0) * 100).toFixed(1);
      changesContent += `<li>${esc(item.name)}：${item.newCount || 0}次 (${pct(item.newRatio || 0)})，较上月 +${diffPct}%</li>`;
    });
    changesContent += '</ul>';
  }
  if (Array.isArray(ch.fallingDetailed) && ch.fallingDetailed.length > 0) {
    changesContent += '<h3>📉 下降标签</h3><ul>';
    ch.fallingDetailed.slice(0, 5).forEach((item: any) => {
      const diffPct = ((item.diffRatio || 0) * 100).toFixed(1);
      changesContent += `<li>${esc(item.name)}：${item.newCount || 0}次 (${pct(item.newRatio || 0)})，较上月 ${diffPct}%</li>`;
    });
    changesContent += '</ul>';
  }
  if (Array.isArray(ch.newTagsDetailed) && ch.newTagsDetailed.length > 0) {
    changesContent += '<h3>✨ 新出现标签</h3><ul>';
    ch.newTagsDetailed.slice(0, 5).forEach((item: any) => {
      changesContent += `<li>${esc(item.name)}：${item.newCount || 0}次 (${pct(item.newRatio || 0)})</li>`;
    });
    changesContent += '</ul>';
  }
  if (!changesContent) {
    changesContent = '<p>暂无明显变化趋势</p>';
  }
  
  const fields: Record<string, string> = {
    reportTitle: `我的观影标签月报（${month.replace('-','年')}月）`,
    periodText: `统计范围：${start} ~ ${end}`,
    summary: `Top3 占比 ${top3}、HHI ${hhi}、熵 ${ent}；总体 ${trend}。` + (Array.isArray((stats as any)?.changes?.newTags) && (stats as any).changes.newTags.length ? ` 新标签：${(stats as any).changes.newTags.slice(0,3).join('、')}。` : ''),
    insightList,
    methodology: '按影片ID去重，每部影片的标签计入当日计数；月度聚合统计 TopN、占比与趋势（图表将本地渲染）。',
    disclaimerHTML: '<b>免责声明</b>：本报告仅用于个人研究与学术讨论。<br/>涉及“成人/色情”相关标签的统计仅为客观数据分析，不构成鼓励或引导。<br/>报告严格面向成年语境，不涉及未成年人或非法情境；如发现不当内容请立即停止并删除。<br/>可在设置中关闭相关分析或隐藏敏感内容。',
    generatedAt: new Date().toLocaleString(),
    version: '0.0.1',
    personaName: '友好解说员',
    baseHref: chrome.runtime.getURL('') || './',
    statsJSON: JSON.stringify(stats || {}),
    rankingRows,
    totalViews: String(totalAllNum),
    activeDays: String(days.length),
    avgPerDay: (totalAllNum / Math.max(days.length, 1)).toFixed(1),
    totalTags: String(topList.length),
    changesContent,
    ...buildInsightsVisualFields(stats as any, { activeDays: days.length, modeLabel: 'Auto Monthly Wrapped' }),
  };
  const html = await generateReportHTML({ templateHTML: tpl, stats, baseFields: fields });
  const now = Date.now();
  await insReportsPut({ month, period: { start, end }, stats, html, createdAt: now, finalizedAt: now, status: 'final', origin: 'auto', version: '0.0.1' });
  // 月报写入报告库，同时把「月报已生成」写入消息中心（本机消息），不弹浏览器系统通知。
  try {
    await publishLocalMessage({
      id: `monthly-report-${month}`,
      title: '月报已生成',
      body: `${month} 的观影标签月报已生成`,
      severity: 'normal',
      publishedAt: now,
    });
  } catch {
    /* 消息中心写入失败不影响月报生成 */
  }
  return true;
}

/**
 * 注册月度洞察月报的 chrome.alarms 闹钟
 * 默认每月1日 minuteOfDay 分钟后触发
 */
export function registerMonthlyAlarm(settings: SchedulerSettings = { enabled: true, minuteOfDay: 10 }): void {
  if (!settings.enabled || !('alarms' in chrome)) return;
  try {
    const now = new Date();
    let y = now.getFullYear();
    let m = now.getMonth() + 1; // schedule next month
    if (m >= 12) { y += 1; m = 0; }
    const next = new Date(y, m, 1, 0, 0, 0, 0);
    const when = next.getTime() + settings.minuteOfDay * 60_000;
    chrome.alarms.create(INSIGHTS_ALARM, { when });
  } catch {}
}

/**
 * 处理 chrome.alarms 触发事件 —— 分发到洞察月报 / WebDAV 同步
 */
export function handleAlarm(name: string): void {
  handleAlarmAsync(name).catch(() => {});
}

export async function handleAlarmAsync(name: string): Promise<void> {
  if (name === WEBDAV_SYNC_ALARM) {
    await triggerWebDAVAutoUpload().catch(() => {});
    return;
  }
  if (name !== INSIGHTS_ALARM) return;
  try {
    const d = new Date();
    d.setMonth(d.getMonth() - 1);
    const month = ym(d);
    ensureReportForMonth(month).catch(() => {});
    // schedule next
    try {
      (async () => {
        try {
          const now = new Date();
          let y = now.getFullYear();
          let m = now.getMonth() + 1;
          if (m >= 12) { y += 1; m = 0; }
          const next = new Date(y, m, 1, 0, 0, 0, 0);
          const settings = await getSettings();
          const ins: any = (settings as any)?.insights || {};
          let minute = Number(ins.autoMonthlyMinuteOfDay ?? 10);
          if (!Number.isFinite(minute)) minute = 10;
          if (minute < 0) minute = 0; if (minute > 1439) minute = 1439;
          const when = next.getTime() + minute * 60_000;
          chrome.alarms.create(INSIGHTS_ALARM, { when });
        } catch {}
      })();
    } catch {}
  } catch {}
}

/**
 * 启动时补偿检查上月月报 —— 防止因SW休眠错过闹钟
 */
export function compensateOnStartup(): void {
  try {
    const d = new Date();
    d.setMonth(d.getMonth() - 1);
    const month = ym(d);
    ensureReportForMonth(month).catch(() => {});
  } catch {}
}
