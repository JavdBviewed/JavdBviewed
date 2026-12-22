/**
 * @file cloudSettingsPage.copy.test.ts
 * @description 云同步设置页文案回归测试
 * @module apps/dashboard/pages/settings/cloud
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const pageSource = readFileSync(join(here, 'CloudSettingsPage.tsx'), 'utf8');
const styleSource = readFileSync(join(here, 'cloudSettings.css'), 'utf8');
const frameSource = readFileSync(join(here, '..', 'shared', 'settingsPageFrame.tsx'), 'utf8');

describe('CloudSettingsPage copy', () => {
  it('does not show the default bootstrap account hint', () => {
    expect(pageSource).not.toContain('默认引导账号');
    expect(pageSource).not.toContain('用户名 <code');
    expect(pageSource).not.toContain('CLOUD_ADMIN_PASSWORD');
  });

  it('shows the device id without a toggle', () => {
    expect(pageSource).not.toContain('showDeviceId');
    expect(pageSource).not.toContain('显示设备 ID');
    expect(pageSource).not.toContain('隐藏设备 ID');
  });

  it('uses an inline eye icon for password visibility', () => {
    expect(pageSource).toContain("aria-label={props.showPassword ? '隐藏密码' : '显示密码'}");
    expect(pageSource).toContain('fa-eye-slash');
    expect(pageSource).toContain('fa-eye');
    expect(pageSource).not.toContain("{showPassword ? '隐藏' : '显示'}");
  });

  it('uses the shared wide settings page frame instead of a page-level width patch', () => {
    expect(frameSource).toContain('max-w-[1200px]');
    expect(frameSource).not.toContain('max-w-3xl');
    expect(styleSource).not.toContain('[data-cloud-settings-react] > .mx-auto');
  });

  it('states incremental-auto vs full-fallback manual sync semantics (11-17)', () => {
    // 手动按钮必须传全量兜底标志；登录/自动链路不得带
    expect(pageSource).toContain('forceFullSnapshot: opts.full === true');
    expect(pageSource).toContain('runSyncWithProgress(true, { full: true })');
    expect(pageSource).toContain('await runSyncWithProgress(showProgress);');
    // 文案对齐：日常自动增量、手动为兜底全量
    expect(pageSource).toContain('日常改动已自动增量同步');
    expect(pageSource).toContain('全量同步：上传本机全部数据并与云端对账');
    // 结果摘要含冲突数（stats.rejected）
    expect(pageSource).toContain('⚠冲突');
  });

  it('uses the shared section navigation with stable Cloud anchors', () => {
    expect(pageSource).toContain('CLOUD_SECTION_NAV_ITEMS');
    expect(pageSource).toContain('sectionNavItems={CLOUD_SECTION_NAV_ITEMS}');
    expect(pageSource).toContain('cloud-section-overview');
    expect(pageSource).toContain('cloud-section-connection');
    expect(pageSource).toContain('cloud-section-devices');
    expect(pageSource).toContain('cloud-section-scope');
    expect(pageSource).not.toContain("{ id: CLOUD_SECTION_IDS.account, label: '账号'");
  });

  it('uses the shared highlight notice block with an issue feedback entry', () => {
    const sharedStyleSource = readFileSync(
      join(here, '..', 'shared', 'settingsHighlightNotice.css'),
      'utf8',
    );
    expect(pageSource).toContain('SettingsHighlightNotice');
    expect(pageSource).toContain('Cloud 多端同步已上线');
    expect(pageSource).not.toContain('功能仍在测试中');
    expect(pageSource).toContain('Cloud 部署文档');
    expect(pageSource).toContain('https://docs.we-together.club/download/#cloud-deploy');
    expect(pageSource).toContain('GitHub Issues');
    expect(pageSource).toContain('https://github.com/JavdBviewed/JavdBviewed/issues');
    expect(styleSource).not.toContain('.cloud-beta-notice');
    expect(sharedStyleSource).toContain('.settings-highlight-notice');
  });

  it('shows the current Cloud connection as a single source summary', () => {
    expect(pageSource).toContain('CloudConnectionSummary');
    expect(pageSource).toContain('cloud-connection-summary');
    expect(pageSource).toContain('编辑连接');
    expect(pageSource).toContain('健康状态');
    expect(pageSource).toContain('登录状态');
    expect(pageSource).toContain('本机设备名');
  });

  it('shows the Cloud server version once connected', () => {
    expect(pageSource).toContain('fetchCloudVersion');
    expect(pageSource).toContain('Cloud 版本');
    expect(pageSource).toContain('Cloud \${cloudVersion.version}');
    expect(pageSource).toContain('refreshCloudVersion(state.settings.baseUrl)');
  });

  it('moves connection fields and actions into an edit dialog', () => {
    expect(pageSource).toContain('CloudConnectionEditDialog');
    expect(pageSource).toContain('cloud-connection-edit-modal');
    expect(pageSource).toContain("title=\"连接服务\"");
    expect(pageSource).toContain('id="cloud-base-url"');
    expect(pageSource).toContain('id="cloud-device-label"');
    expect(pageSource).toContain('保存连接');
    expect(pageSource).toContain('测试连接');
    expect(pageSource).toContain('onTestConnection');
    expect(pageSource).not.toContain('注册新账号');
  });

  it('keeps editable credentials visible while a session is active', () => {
    expect(pageSource).toContain('修改账号或密码后，请先测试连接并保存配置');
    expect(pageSource).not.toContain('重新登录并同步');
    expect(pageSource).not.toContain("props.loggedIn ? '重新登录并同步' : '登录并同步'");
    expect(pageSource).toContain('onIdentifierChange={(value) => {');
    expect(pageSource).toContain('onPasswordChange={(value) => {');
    expect(pageSource).toContain('setConnDirty(true);');
  });

  it('keeps account sign-in inside the connection editor instead of a separate page section', () => {
    expect(pageSource).toContain('title="连接服务"');
    expect(pageSource).toContain('账号与会话');
    expect(pageSource).toContain('cloud-identifier');
    expect(pageSource).toContain('cloud-password');
    expect(pageSource).not.toContain('{/* 账号 */}');
  });

  it('restores saved account credentials into the connection editor and saves edits', () => {
    expect(pageSource).toContain('setIdentifier(state.settings.accountIdentifier || \'\')');
    expect(pageSource).toContain('setPassword(state.settings.accountPassword || \'\')');
    expect(pageSource).toContain('identifier: identifier.trim()');
    expect(pageSource).toContain('password,');
    expect(pageSource).toContain('已保存账号，将自动连接并同步');
  });

  it('keeps connection editing in one modal flow', () => {
    expect(pageSource).toContain('连接配置已保存，请使用摘要卡中的“立即同步”');
    expect(pageSource).toContain('测试连接成功，尚未执行同步');
    expect(pageSource).not.toContain('setConnectionEditorOpen(false);\n        void probeHealthUrl');
  });

  it('starts automatic connection and sync from saved credentials while retaining manual retry', () => {
    expect(pageSource).toContain('立即同步');
    expect(pageSource).toContain('正在自动连接…');
    expect(pageSource).toContain('重新连接');
    expect(pageSource).not.toContain('登录后同步');
    expect(pageSource).toContain('已自动登录并完成首次同步');
    expect(pageSource).toContain('自动连接或同步失败');
    expect(pageSource).toContain('onSync={onSyncNow}');
    expect(pageSource).toContain('CloudSyncProgressDialog');
    expect(pageSource).toContain('取消同步');
    expect(pageSource).toContain('已取消同步');
    expect(pageSource).toContain('正在整理本机数据');
    expect(pageSource).toContain('正在发送同步请求');
    expect(pageSource).toContain('正在应用 Cloud 结果');
    expect(pageSource).toContain('同步失败');
    expect(pageSource).toContain('重试同步');
    expect(pageSource).not.toContain('sessionPreference.autoReconnect');
    expect(pageSource).not.toContain('用户主动退出后保持本机未登录');
  });

  it('shows stage-based sync progress and truthful session telemetry labels', () => {
    expect(pageSource).toContain('正在发送同步请求');
    expect(pageSource).toContain('正在应用 Cloud 结果');
    expect(pageSource).toContain('请求大小');
    expect(pageSource).toContain('请求大小（实际传输）');
    expect(pageSource).toContain('压缩前 JSON 大小');
    expect(pageSource).toContain('请求会优先使用 gzip 压缩传输');
    expect(pageSource).toContain('会话耗时');
    expect(pageSource).toContain('会话平均速率');
    expect(pageSource).toContain('包含 Cloud 处理与响应等待');
  });

  it('locks persisted-account copy with the logout entry and no passwordless device-access path', () => {
    expect(pageSource).toContain('退出登录');
    expect(pageSource).toContain('退出中…');
    expect(pageSource).toContain('已退出本机 Cloud 会话');
    expect(pageSource).toContain('已退出登录');
    expect(pageSource).toContain('同一 Cloud 账号下的客户端。可踢出其它设备（本机请用退出登录）。');
    expect(pageSource).not.toContain('申请设备接入');
    expect(pageSource).not.toContain('检查允许结果');
    expect(pageSource).not.toContain('取消本机申请');
    expect(pageSource).not.toContain('没有账号密码？');
    expect(pageSource).not.toContain('window.setInterval(() => void poll(), 5_000)');
    expect(pageSource).toContain('已保存账号，将自动连接并同步');
    expect(pageSource).not.toContain('已保存账号，登录后即可同步');
  });

  it('keeps the existing single CloudConnectionSettings contract', () => {
    expect(pageSource).toContain('useState<CloudConnectionSettings | null>');
    expect(pageSource).not.toContain('CloudConnectionSettings[]');
  });

  it('collapses long sync explanations into a help disclosure (cloud admin IA)', () => {
    // 区块头部只留主句，长解释（入队机制+空云首传+同步范围）折叠进 settings-help 同款 details
    expect(pageSource).toContain('description="手动同步在「连接服务」摘要卡中执行。"');
    expect(pageSource).not.toContain(
      'description="手动同步在「连接服务」摘要卡中执行。本地改动会自动入队；空云首传不会清空本地。"',
    );
    expect(pageSource).toContain('cloud-sync-help');
    expect(pageSource).toContain('同步范围与入队说明');
    // 被搬走的文案逐字保留在源码中（incsync 合流后升级为增量+全量兜底新口径，逐字锁新句）
    expect(pageSource).toContain('日常改动已自动增量同步');
    expect(pageSource).toContain('空云首传不会清空本地');
    expect(pageSource).toContain('自动同步全部数据类型（无范围开关）');
    expect(pageSource).toContain('本地清单与作品归属的变更会随下一次同步送达其它设备。');
  });

  it('lays the sync block out on a cloud settings-grid density grid', () => {
    expect(pageSource).toContain('contentClassName="cloud-sync-grid"');
    expect(pageSource).toContain('cloud-sync-span');
    expect(styleSource).toContain('.cloud-sync-grid');
    expect(styleSource).toContain('minmax(220px, 1fr)');
  });

  it('renders connection summary values as cloud readonly value boxes', () => {
    expect(pageSource).toContain('cloud-readonly-value');
    expect(styleSource).toContain('.cloud-readonly-value');
    expect(styleSource).toContain('dashed');
  });

  it('orders sync metric label above value like cloud cards', () => {
    expect(pageSource).toMatch(/cloud-metric-label[\s\S]*?cloud-metric-value/);
    expect(pageSource).not.toMatch(/cloud-metric-value[\s\S]*?cloud-metric-label/);
  });

  it('keeps behavior wiring untouched while restyling the sync block', () => {
    // 纯 UI 适配护栏：交互与文案锚点不得因布局重排丢失
    expect(pageSource).toContain('id="cloud-auto-sync"');
    expect(pageSource).toContain('id="cloud-auto-interval"');
    expect(pageSource).toContain('onToggleAutoSync');
    expect(pageSource).toContain('onChangeInterval');
    expect(pageSource).toContain('onSync={onSyncNow}');
    expect(pageSource).toContain('后台自动同步');
    expect(pageSource).toContain('扩展后台按间隔执行（浏览器需允许扩展后台运行）');
  });
});
