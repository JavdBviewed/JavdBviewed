/**
 * @file drive115SettingsPage.accountGate.test.ts
 * @description G-12/N-02：115 设置页读取闸门状态、展示冷却原因与倒计时（aria-live）、
 *              冷却时禁用触发 115 请求的入口；不破坏资料库根目录启用/停用 UI。
 *              采用源码锁（与 drive115SettingsPage.layout.test.ts 同口径），模型/文案逻辑在
 *              drive115SettingsModel.test.ts 中做行为测试。
 * @module apps/dashboard/pages/settings/drive115
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const pageSource = readFileSync(join(here, 'Drive115SettingsPage.tsx'), 'utf8');
const modelSource = readFileSync(join(here, 'drive115SettingsModel.ts'), 'utf8');

describe('Drive115SettingsPage · 115 账号请求闸门（G-12/N-02）', () => {
  it('通过后台 STATUS 消息读取闸门状态（不直连 Cloud）', () => {
    expect(pageSource).toContain(
      "import { createDrive115GateMessageClient } from '../../../../../features/drive115/gate/gateMessageClient'",
    );
    expect(pageSource).toContain('createDrive115GateMessageClient().status()');
    expect(pageSource).toContain('mapDrive115GateStatus(response.status, localNow)');
    expect(pageSource).not.toContain("from '@javdb/sync-client'");
  });

  it('监听本地闸门 storage key 变化并每秒刷新倒计时（到期后向后台确认一次）', () => {
    expect(pageSource).toContain('STORAGE_KEYS.DRIVE115_ACCOUNT_GATE');
    expect(pageSource).toContain('void refreshGateStatus();');
    expect(pageSource).toContain('window.setInterval(() => {');
    expect(pageSource).toContain('lastGateExpiryRefreshRef.current !== gateStatusView.cooldownUntil');
  });

  it('冷却提示使用 aria-live 中文产品文案：原因（770004 访问上限）+ 剩余时间 + 不自动重试说明', () => {
    expect(pageSource).toContain('id="drive115AccountGateCooldown"');
    expect(pageSource).toContain('role="status"');
    expect(pageSource).toContain('aria-live="polite"');
    expect(pageSource).toContain('aria-atomic="true"');
    expect(pageSource).toContain('data-drive115-gate-cooldown={gateCooldown.coolingDown ? \'1\' : \'0\'}');
    expect(pageSource).toContain('className="drive115-gate-cooldown"');
    expect(pageSource).toContain('{gateCooldown.title}');
    expect(pageSource).toContain('{gateCooldown.reasonBadge}');
    expect(pageSource).toContain('{gateCooldown.detail}');
    expect(pageSource).toContain('{gateCooldown.inlineHint}');
    expect(pageSource).toContain('{gateCooldown.countdownLabel}');
    expect(pageSource).toContain('{gateCooldown.countdownValue}');
    expect(pageSource).toContain('{gateCooldown.countdownSub}');
    expect(modelSource).toContain('冷却已到期，等待一次请求确认恢复');
    expect(modelSource).toContain("'770004 访问上限'");
    expect(modelSource).toContain('115 账号请求冷却中');
    expect(modelSource).toContain('该账号的全部 115 请求已暂停，期间不会自动重试');
    expect(modelSource).toContain('索引断点与已有数据保留');
    // 不把访问上限写成 provider-unavailable / 自动重试
    expect(pageSource).not.toContain('provider-unavailable');
    expect(modelSource).not.toContain('provider-unavailable');
  });

  it('冷却时禁用立即索引、验证有效性、手动刷新 token、选择文件夹、添加片库目录', () => {
    // 立即索引
    expect(pageSource).toMatch(
      /id="drive115IndexMediaLibrary"[\s\S]*?gateCoolingDown \|\|[\s\S]*?onClick=\{\(\) => void onIndexMediaLibrary\(\)\}/,
    );
    // 验证有效性 / 手动刷新
    expect(pageSource).toContain('disabled={disabled || validating || gateCoolingDown}');
    expect(pageSource).toContain('disabled={disabled || refreshing || gateCoolingDown}');
    // 选择文件夹 / 添加片库目录（均为 115 目录浏览入口）
    expect(pageSource).toMatch(
      /id="drive115ChooseDownloadDir"[\s\S]*?disabled=\{disabled \|\| gateCoolingDown\}/,
    );
    expect(pageSource).toMatch(
      /id="drive115AddMediaLibraryRoot"[\s\S]*?disabled=\{disabled \|\| gateCoolingDown\}/,
    );
    // 取消索引 / 启用停用根目录 / 移除根目录不被冷却禁用
    expect(pageSource).toMatch(/id="drive115CancelMediaLibraryIndex"[\s\S]*?disabled=\{disabled\}/);
  });

  it('冷却时点击入口给出可读提示且不发起 115 请求（处理器兜底）', () => {
    expect(pageSource).toContain('115 账号请求冷却中，暂不能验证账号信息');
    expect(pageSource).toContain('115 账号请求冷却中，暂不能刷新 token');
    expect(pageSource).toContain('115 账号请求冷却中，暂不能浏览 115 目录');
    expect(pageSource).toContain('115 账号请求冷却中${remain}，暂不能发起索引');
    expect(pageSource).toContain('gateCoolingDown');
  });

  it('说明同一 115 账号所有请求共用额度与冷却', () => {
    expect(pageSource).toContain('同一 115 账号的所有请求（浏览目录、索引、播放、刷新 token）共用这份额度与冷却');
  });

  it('模型只新增闸门视图类型，不改持久化设置字段', () => {
    expect(modelSource).toContain('export type Drive115AccountGateView');
    expect(modelSource).toContain('export type Drive115GateCooldownView');
    expect(modelSource).toContain('export function mapDrive115GateStatus');
    expect(modelSource).toContain('export function describeDrive115GateCooldown');
    // 持久化表单字段未被闸门状态污染（只看 Drive115SettingsFormState 类型块）
    const formTypeBlock = /export type Drive115SettingsFormState = \{[\s\S]*?\n\};/.exec(modelSource)?.[0] ?? '';
    expect(formTypeBlock).toContain('mediaLibraryRoots');
    expect(formTypeBlock).not.toMatch(/cooldown|accountGate|gateStatus/i);
  });

  it('不破坏资料库根目录启用/停用 UI 与停用态说明（上一条线修复保留）', () => {
    expect(pageSource).toContain('aria-label={`启用片库目录：${rootLabel}`}');
    expect(pageSource).toContain('已停用');
    expect(pageSource).toContain('未启用的目录不参与索引，已索引的影片也不会出现在媒体库；重新启用即可恢复。');
    expect(pageSource).toContain('已启用 {(form.mediaLibraryRoots || []).filter((r) => r.enabled !== false).length} / {(form.mediaLibraryRoots || []).length} 个目录');
    expect(pageSource).toContain('<Drive115Group title="资料库" navId={DRIVE115_SECTION_IDS.mediaLibrary} beta>');
  });
});
