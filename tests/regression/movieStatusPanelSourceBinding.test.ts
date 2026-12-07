/**
 * @file movieStatusPanelSourceBinding.test.ts
 * @description 原站详情页面板那段「并到另一站的同一片」的回归锁：入口在内容脚本侧、只走两条现成消息、消息字段一个没加
 * @module tests/regression
 *
 * 立约原因（12-07 补回缺口一）：人工把两个站的来源并成同一部片这件事，随「来源资料」页整页删除
 * 一度只剩消息与服务（SITE_MOVIE:SEARCH_SOURCES / SITE_MOVIE:BIND_SOURCE 还在，界面入口一处不剩）。
 * 现在把那段选择器接回原站详情页面板。这个文件钉的是"接回来的形状不许再漂走"，共四件事：
 * 1. 面板里必须有那段选择器，且用的是与被删界面同一个标记 [data-source-binding-picker]
 *    （拦得住：把这段再删掉、或换个标记名让用例与文档找不到落点；拦不住：把它换成一个功能等价的另一套控件）；
 * 2. 面板只发这八条现成的 SITE_MOVIE 消息（拦得住：顺手加一条新消息类型；
 *    拦不住：把参数塞进已有消息的未知字段——那由第 3 条与协议用例管）；
 * 3. SITE_MOVIE:BIND_SOURCE 与 SITE_MOVIE:SEARCH_SOURCES 的允许字段一字不加（拦得住：给消息扩字段）；
 * 4. 并组段要讲清"并到一起之后这几站共用同一份状态、不会覆盖你已经单独做过的选择"
 *    （拦得住：把被删界面原本传达的语义写丢；拦不住：措辞层面的进一步打磨）。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();
const PANEL = 'apps/extension/src/features/workMetadata/content/movieStatusPanel.ts';
const PROTOCOL = 'apps/extension/src/shared/protocols/siteMovie.ts';
const ROUTER = 'apps/extension/src/apps/background/siteMovieMessageRouter.ts';

function readSource(relativePath: string): string {
  return readFileSync(path.resolve(root, relativePath), 'utf8');
}

describe('原站详情页面板 · 并到另一站的同一片', () => {
  it('那段选择器接在原站详情页面板上，标记与被删界面同名', () => {
    const panel = readSource(PANEL);
    expect(panel, '面板要出现 [data-source-binding-picker] 这段（被删界面用的就是它）')
      .toContain('sourceDetails.dataset.sourceBindingPicker');
    expect(panel, '并组要经这两条现成消息读与写')
      .toContain("'SITE_MOVIE:SEARCH_SOURCES'");
    expect(panel).toContain("'SITE_MOVIE:BIND_SOURCE'");
    expect(panel, '挑一条不等于写库：确认那一步必须单独存在').toContain('确认并到一起');
  });

  it('面板只发这八条现成消息，多一条就红', () => {
    const panel = readSource(PANEL);
    const messages = [...new Set([...panel.matchAll(/'SITE_MOVIE:[A-Z_]+'/g)].map(match => match[0].replace(/'/g, '')))].sort();
    expect(messages).toEqual([
      'SITE_MOVIE:BIND',
      'SITE_MOVIE:BIND_SOURCE',
      'SITE_MOVIE:GET',
      'SITE_MOVIE:SEARCH',
      'SITE_MOVIE:SEARCH_SOURCES',
      'SITE_MOVIE:SET_FAVORITE',
      'SITE_MOVIE:SET_STATUS',
      'SITE_MOVIE:UNBIND',
    ]);
  });

  it('并组消息的允许字段一个没加，后台的发送方校验也没被放宽', () => {
    const protocol = readSource(PROTOCOL);
    const sourceSearch = protocol.match(/'SITE_MOVIE:SEARCH_SOURCES':\s*\[([^\]]*)\]/);
    const bindSource = protocol.match(/'SITE_MOVIE:BIND_SOURCE':\s*\[([^\]]*)\]/);
    if (!sourceSearch || !bindSource) throw new Error('并组两条消息的字段白名单找不到了');
    const fields = (captured: string): string[] => [...captured.matchAll(/'([^']+)'/g)].map(match => match[1]);
    expect(fields(sourceSearch[1]), '查找只带一句查询，不扩字段').toEqual(['query']);
    expect(fields(bindSource[1]), '并组只带目标来源与两份版本，不扩字段').toEqual(['targetRef', 'expectedTargetBindingRevision', 'expectedBindingRevision']);
    // 这道门禁的口径没动：来源写操作仍按"发送页必须就是那一站那一片"校验。
    const router = readSource(ROUTER);
    expect(router, '后台仍按发送页与 ref 的站点一致性放行，不许把并组改成放行任意页面')
      .toContain("if ('snapshot' in match || match.adapter.siteId !== ref.siteId) return false;");
  });

  it('文案保住被删界面原本要传达的三件事', () => {
    const panel = readSource(PANEL);
    expect(panel, '要说清并好之后共用同一份状态').toContain('共用同一份看过没有、收藏和清单');
    expect(panel, '要说清不会覆盖用户已经单独做过的选择').toContain('你已经在别处单独做过的选择都保留');
    expect(panel, '要说清分开之后各回原来的状态').toContain('分开后各站回到自己原来的状态');
  });
});
