/**
 * @file syncActionNaming.test.ts
 * @description 数据同步页同步动作命名锁：行级「同步」、站点头部「获取登录态」各说各的，不再有站点级主按钮
 * @module tests/regression
 *
 * 背景：这一页以前有两枚站点级「同步」按钮，文案都在描述"这一趟会带回什么"；
 * 12-25 起站点级主按钮取消，改为按可同步内容行给「同步」：
 *  - JavDB「演员库」→ `actors`；JavDB「番号库」→ `all`（已观看 + 想看）；
 *  - StripChat「演员库」→ 直接跑关注采集流程；
 *  - 「获取登录态」移到站点头部，用主色按钮，文案固定「获取登录态」。
 *
 * 本文件锁四件事：
 * 1. 不再提供云端核对与逐站取登录态两个批量动作，也没有站点级 `sync-site` 主按钮；
 * 2. 行级按钮统一叫「同步」，站点头部的登录态按钮叫「获取登录态」（且不置灰）；
 * 3. 站点头部按钮与行级按钮文案不含实现词；
 * 4. 账号拉取那一趟记进同步记录的名字仍说得出「已观看 + 想看」，不是光秃秃的「全部」。
 *
 * 判定是源码文本级的：拦得住把站点级主按钮/旧名字写回来、往按钮文案里塞实现术语。
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SyncManagerFactory } from '../../apps/extension/src/dashboard/dataSync/syncers';

const root = process.cwd();
const VIEW_SOURCE = 'apps/extension/src/apps/dashboard/pages/dataSync/siteSyncView.ts';
const TAB_SOURCE = 'apps/extension/src/dashboard/tabs/sync.ts';
/** `user-status-reports.md` 第 5 节列出的实现术语（只挑会漏进界面文案的那些）。 */
const BANNED_WORDS = [
  '墓碑', '软删除', '幂等', 'LWW', '后写者胜', '落库', '出件', '收口', '闭环',
  '拉齐', '对齐口径', 'dry-run', '游标', '实体',
];

function readSource(relativePath: string): string {
  return fs.readFileSync(path.resolve(root, relativePath), 'utf8');
}

/** 从渲染源码里按 data-sync-action 抠出按钮文案（同名按钮多处出现时取第一枚，并要求各处一致）。 */
function buttonLabels(action: string): string[] {
  const source = readSource(VIEW_SOURCE);
  const pattern = new RegExp(`data-sync-action="${action}"[^>]*>([^<]+)<`, 'g');
  const labels = Array.from(source.matchAll(pattern), match => match[1].trim());
  expect(labels.length, `界面里找不到 data-sync-action="${action}" 的按钮`).toBeGreaterThan(0);
  return labels;
}

describe('数据同步页 · 行级同步与登录态按钮', () => {
  const fetchLabels = buttonLabels('fetch-session');
  const rowLabels = buttonLabels('sync-content');

  it('不再提供云端核对、逐站批量与站点级主按钮', () => {
    const view = readSource(VIEW_SOURCE);
    expect(view).not.toContain('data-sync-action="sync-all"');
    expect(view).not.toContain('data-sync-action="fetch-all"');
    expect(view).not.toContain('把全部数据与云端核对一遍');
    expect(view).not.toContain('逐站取登录态');
    expect(view).not.toContain('syncAll');
    expect(view).not.toContain('fetchAllSessions');
    expect(view).not.toContain('data-sync-action="sync-site"');
    expect(view).not.toContain('sitePullActionLabel');
    expect(view).not.toContain('跟着上面那一次一起处理');
    const tab = readSource(TAB_SOURCE);
    expect(tab).not.toContain('sitePullActionLabel');
    expect(tab).not.toContain('syncSite');
  });

  it('「获取登录态」在站点头部、用主色按钮，文案固定不置换灰', () => {
    const view = readSource(VIEW_SOURCE);
    expect(view).toContain('sync-site-head-fetch');
    for (const label of fetchLabels) {
      expect(label).toBe('获取登录态');
    }
    expect(view).toMatch(/class="sync-btn sync-btn-primary sync-site-head-fetch" data-sync-action="fetch-session"/);
  });

  it('行级按钮统一叫「同步」，说明句由注入的 siteRowsHint 给', () => {
    for (const label of rowLabels) {
      expect(label).toBe('同步');
    }
    const view = readSource(VIEW_SOURCE);
    expect(view).toContain('this.deps.actions.siteRowsHint(siteId)');
    const tab = readSource(TAB_SOURCE);
    expect(tab).toContain('siteRowsHint');
    expect(tab).not.toContain('runCloudSyncExclusive');
    expect(tab).not.toContain('fetchEverySiteSession');
  });

  it('按钮文案都不含实现术语', () => {
    const targets: Array<[string, string]> = [
      ['sync-content', rowLabels[0] ?? ''],
      ['fetch-session', fetchLabels[0] ?? ''],
    ];
    for (const [action, label] of targets) {
      for (const word of BANNED_WORDS) {
        expect(label, `${action} 的按钮文案里有实现词「${word}」`).not.toContain(word);
      }
    }
  });

  it('账号拉取那一趟记进同步记录的名字不再是一个光秃秃的「全部」', () => {
    const allLabel = SyncManagerFactory.getSyncTypeDisplayName('all');
    expect(allLabel, "账号拉取那一笔的名字要说出它拉的是什么，不能只写「全部」").not.toBe('全部');
    expect(allLabel).toContain('已观看');
    expect(allLabel).toContain('想看');
  });
});
