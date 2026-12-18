/**
 * @file releaseAnnouncementState.test.ts
 * @description release announcement state 测试
 * @module tests/extension
 */
import { describe, expect, it } from 'vitest';
import {
  RELEASE_ANNOUNCEMENT_FALLBACK_KEY,
  RELEASE_NOTES,
  buildAnnouncementKey,
  markAnnouncementSeen,
  readReleaseAnnouncementState,
  resolveAnnouncement,
} from '../../apps/extension/src/features/releaseAnnouncement';
import { getChromeStorageSnapshot, setChromeStorage } from '../setup/chrome';

describe('release announcement state', () => {
  it('resolves a welcome announcement for first install', () => {
    const announcement = resolveAnnouncement({
      state: {
        pending: {
          type: 'install',
          version: '1.20.2',
          createdAt: 1000,
        },
      },
      currentVersion: '1.20.2',
    });

    expect(announcement).toEqual(expect.objectContaining({
      type: 'install',
      announcementKey: '1.20.2',
      version: '1.20.2',
      title: '欢迎使用 Jav 助手',
      primaryActionLabel: '开始使用',
    }));
    expect(announcement?.subtitle).toContain('个人浏览助手');
    expect(announcement?.subtitle).not.toContain('v1.20.2');
    expect(announcement?.highlights).toEqual([
      '在番号库管理已看、想看和浏览记录。',
      '在影片页使用磁力搜索、在线可看和字幕入口。',
      '按需开启 115 推送、WebDAV 同步和隐私保护。',
      '所有增强功能都能在设置页随时调整。',
    ]);
  });

  it('uses version as the announcement key for same-version builds', () => {
    const announcement = resolveAnnouncement({
      state: {
        lastSeenAnnouncementKey: '1.20.2',
        pending: {
          type: 'update',
          version: '1.20.2',
          createdAt: 1000,
        },
      },
      currentVersion: '1.20.2',
    });

    expect(buildAnnouncementKey('1.20.2')).toBe('1.20.2');
    expect(announcement).toBeNull();
  });

  it('returns no announcement after the same key has been seen', () => {
    const announcement = resolveAnnouncement({
      state: {
        lastSeenAnnouncementKey: '1.20.2',
        pending: {
          type: 'update',
          version: '1.20.2',
          previousVersion: '1.20.1',
          createdAt: 1000,
        },
      },
      currentVersion: '1.20.2',
    });

    expect(announcement).toBeNull();
  });

  it('uses a fallback key and hides the version label when manifest version is absent', () => {
    const announcement = resolveAnnouncement({
      state: {
        pending: {
          type: 'update',
          createdAt: 1000,
        },
      },
      currentVersion: '',
    });

    expect(buildAnnouncementKey('', '')).toBe(RELEASE_ANNOUNCEMENT_FALLBACK_KEY);
    expect(announcement).toEqual(expect.objectContaining({
      type: 'update',
      announcementKey: RELEASE_ANNOUNCEMENT_FALLBACK_KEY,
      title: 'Jav 助手已更新',
    }));
    expect(announcement?.subtitle).not.toContain('v');
  });

  it('marks an announcement as seen and clears pending state', async () => {
    setChromeStorage({
      release_announcement_state: {
        pending: {
          type: 'update',
          version: '1.20.2',
          createdAt: 1000,
        },
      },
    });

    await markAnnouncementSeen('1.20.2', 2000);

    await expect(readReleaseAnnouncementState()).resolves.toEqual({
      lastSeenAnnouncementKey: '1.20.2',
      lastSeenAt: 2000,
    });
    expect(getChromeStorageSnapshot()).toMatchObject({
      release_announcement_state: {
        lastSeenAnnouncementKey: '1.20.2',
        lastSeenAt: 2000,
      },
    });
  });

  it('ships user-facing release notes for recent versions', () => {
    expect(RELEASE_NOTES.map(note => note.version)).toEqual([
      '3.0.0',
      '2.1.5',
      '2.1.4',
      '2.1.3',
      '2.1.2',
      '2.1.1',
      '2.1.0',
      '2.0.1',
      '2.0.0',
      '1.21.4',
      '1.21.3',
      '1.21.2',
      '1.21.1',
      '1.21.0',
      '1.20.2',
      '1.20.1',
      '1.20.0',
    ]);
    const highlightsFor = (version: string) => RELEASE_NOTES.find(note => note.version === version)?.highlights;

    expect(highlightsFor('2.1.5')).toHaveLength(7);
    expect(highlightsFor('2.1.5')).toContain('媒体影片资料支持批次确认补全，跳过的历史批次可重新同步。');
    expect(highlightsFor('2.1.5')?.every(item => item.length >= 12 && item.length <= 42)).toBe(true);
    // 3.0.0 预备发布：7 条用户可见摘要（多站点 + 12 月新增能力），数据锁随数据先例
    expect(highlightsFor('3.0.0')).toHaveLength(7);
    expect(highlightsFor('3.0.0')).toEqual([
      '支持多站并行：JavBus 与 MissAV 可以和 JavDB 一起使用，已看、收藏、隐藏状态跨站共享。',
      '跨站身份：同一作品证据充分才跨站自动归组，矛盾显式暴露，不凭同号误合并。',
      '云端跨站数据同步：新增跨站数据可同步到云端，其他设备无需站点登录即可接收。',
      '新增消息中心：官方公告与我的云消息集中查看，支持来源筛选、重要程度与撤回提示。',
      '以图搜图支持 Google Lens 与 Yandex，并可粘贴图片地址直接搜索。',
      '源站详情与列表支持页内播放，可在增强设置中单独开启。',
      '首页数据概览新增入库率，本地备份与云同步覆盖多站点数据与识图历史。',
    ]);
    expect(highlightsFor('2.1.4')).toHaveLength(7);
    expect(highlightsFor('2.1.4')).toEqual(expect.arrayContaining([
      '跨线路登录支持提示与手动同步，无需退出后重新登录。',
      '网盘设置接入 OpenList，下载任务可按网盘分类查看。',
      '已入库判断支持云端同步的本地影片索引。',
    ]));
    expect(highlightsFor('2.1.4')?.every(item => item.length >= 12 && item.length <= 42)).toBe(true);

    // 2.1.3 发版（2026-10-26，用户过目定稿）：7 条，数据锁随数据先例
    expect(highlightsFor('2.1.3')?.length).toBe(7);
    expect(highlightsFor('2.1.3')).toEqual(expect.arrayContaining([
      '云同步：资料库（Emby/Jellyfin/115）配置与 115 登录态跨设备同步，修改后多端自动生效。',
      '修复刷新资料库索引后「真实已看」「已入库」筛选仍漏掉部分影片的问题（截断番号记录不再漏判）。',
      '称呼统一：原「媒体库来源」改称「资料库」，导航栏原「资料库」组改名「信息库」，不再混淆。',
    ]));
    // 2.1.2 发版（2026-10-09，用户过目定稿）：7 条，数据锁随数据先例
    expect(highlightsFor('2.1.2')?.length).toBe(7);
    expect(highlightsFor('2.1.2')).toEqual(expect.arrayContaining([
      '内容页支持截图模式：可选择模糊标题/番号或模糊图片，截图保护隐私更方便（目前仅支持 JavDB 页面）。',
      '已看记录页新增「已入库」「真实已看」两个筛选，与其他状态筛选同级，随时可选。',
      '内容过滤：修复「发行日期」规则不生效的问题，并对全部过滤字段逐一真机验证。',
    ]));
    // 2.1.1 发版（2026-10-04，用户过目定稿）：4 项用户可见修复，数据锁随数据先例
    expect(highlightsFor('2.1.1')?.length).toBe(5);
    expect(highlightsFor('2.1.1')).toEqual(expect.arrayContaining([
      '新作品检查进行中刷新页面不再丢失进度，检查状态自动恢复，可随时取消。',
      '欧美点分号非标番号（如 XX.12.34）增加识别适配，同一作品不再被拆成两条记录。',
      '记录页批量操作下拉菜单不再被其他组件遮挡，可正常点击。',
    ]));
    // 10-01-popup-more-filter：2.1.0 公告数据裁成最终 7 条（数据锁随数据；排版锁/版本清单锁不动）；
    // 10-10-release-notes-210-final：本线为 2.1.0 文案定稿同步（数据锁随数据先例）
    expect(highlightsFor('2.1.0')?.length).toBe(7);
    expect(highlightsFor('2.1.0')).toEqual(expect.arrayContaining([
      '影片页类别链接悬浮出快捷面板：一键屏蔽（红字删除线）或设置不入库（带禁止标）。',
      'popup 新增隐藏媒体库已入库与真实已看影片两个开关，「更多过滤」一键跳转详细设置。',
      '新作品手动检查改为三步：收集 → 确认 → 入库，避免误入库；会话失效明示登录墙。',
    ]));
    expect(highlightsFor('2.0.1')).toEqual(expect.arrayContaining([
      '详情页与列表页的增强任务改为更平稳的智能调度，浏览时减少卡顿。',
      'Cloud 同步修复并发刷新导致的偶发登录失效，并显示真实同步阶段和耗时。',
    ]));
    expect(highlightsFor('2.0.0')).toEqual(expect.arrayContaining([
      '新增本地 ZIP 备份与恢复，兼容历史 JSON 备份。',
      '本地与 WebDAV 使用统一 ZIP 格式，迁移恢复更稳。',
    ]));
    expect(highlightsFor('1.21.4')).toEqual(expect.arrayContaining([
      '关闭控制面板后，下次打开可在头像旁恢复上次页面。',
      '新作品立即检查会显示当前并发检查中的演员名单。',
    ]));
    expect(highlightsFor('1.21.3')).toEqual(expect.arrayContaining([
      '源站存入清单可直接勾选 Jav助手本地清单。',
      '磁力质量评分改为清晰度与体积优先。',
    ]));
    expect(highlightsFor('1.21.2')).toEqual(expect.arrayContaining([
      '媒体库入口已开放，Dashboard 分类导航重新整理。',
      'WebDAV 支持默认备份端、单端备份和全部备份端上传。',
    ]));
    expect(highlightsFor('1.21.1')).toEqual(expect.arrayContaining([
      '磁力结果新增质量评分排序，优先显示更可靠资源。',
      '服务端入口新增 GitHub 引导和本地缓存兜底。',
    ]));
    expect(highlightsFor('1.21.0')).toEqual(expect.arrayContaining([
      'WebDAV 备份/恢复支持按类别选择、进度反馈和设备筛选。',
      'Emby/Jellyfin 新增入库状态显示和服务器自动识别。',
    ]));
    expect(highlightsFor('1.20.2')).toEqual(expect.arrayContaining([
      '影片页新增在线可看、外部搜索和字幕搜索入口。',
      '磁力升级多源聚合、分页、来源筛选和 JAVBUS 兜底。',
    ]));
    expect(highlightsFor('1.20.1')).toContain('115 离线下载支持选择目标文件夹。');
    expect(highlightsFor('1.20.0')).toContain('全局任务中心接入详情页增强和后台任务。');
    // 2026-10-03 2.1.0 定稿文案（用户裁决不复议）实长最大 55，上限 42→55 为最小必要放宽，12 下界与条数下界零改动
    for (const note of RELEASE_NOTES) {
      expect(note.highlights.length).toBeGreaterThanOrEqual(3);
      expect(note.highlights.every(item => item.length >= 12 && item.length <= 55)).toBe(true);
    }
  });
});
