/**
 * @file syncTypeNameSingleSource.test.ts
 * @description 同步类型中文名的单一出处锁：同一个类型名不许出现第二处字面量
 * @module tests/regression
 *
 * 立约原因（12-08）：同步类型的中文名原本有两份表，各自都有活在读——
 *  ① `dashboard/dataSync/syncers/index.ts` 的 `SyncManagerFactory.getSyncTypeDisplayName`（switch）；
 *  ② `dashboard/config/syncConfig.ts` 的 `getSyncTypeDisplayName`（读 SYNC_OPTIONS 的 title 列）。
 * 两份从 12-08 改 'all' 时就分了叉：一份写「已观看+想看」（同步记录那一行显示这句），
 * 一份写「同步全部」。谁先被改、谁后跟上，全凭记得，代码里没有任何东西会响。
 *
 * 现在只留一份：`SYNC_OPTIONS[].title`；工厂侧只剩门面，不再存名字。
 * 本文件锁四件事，逐条写清拦得住什么：
 * 1. 两个取值入口对每个类型逐字相等 —— 拦「有人把门面改回 switch，两边各写一套名」；
 * 2. 工厂源文件里一个类型名中文字面量都不许有 —— 拦「名字被搬回执行点」（这是本锁的主锁，
 *    也是变异 M1 的直接读数位置：名字一写回来就红，不依赖运行期刚好走到那一支）；
 * 3. 九个名字两两不同 —— 拦「复制一行改 type 忘了改 title」，让同步记录里两条同名；
 * 4. 类型词表只有一份运行时清单 —— `isSyncTypeSupported` / `isValidSyncType` 曾经各抄一份
 *    类型 switch / 数组，这里锁住它们必须读 SYNC_OPTIONS，不许再把类型名逐条写一遍。
 *
 * 判定是「运行期取值 + 源码文本」两级：文本锁管「有没有第二份表」，取值锁管「两份表是否已经分叉」。
 * 拦不住的是把名字改成另一个同样唯一的说法（那是文案取舍，属 review 面），
 * 也拦不住在别的文件里另建一张*没人接线*的名字表（那里没有消费者，改不改都不影响显示）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SYNC_OPTIONS, getSyncTypeDisplayName } from '../../apps/extension/src/dashboard/config/syncConfig';
import { SyncManagerFactory } from '../../apps/extension/src/dashboard/dataSync/syncers';
import type { SyncType } from '../../apps/extension/src/dashboard/config/syncConfig';

const root = process.cwd();
const FACTORY_SOURCE = 'apps/extension/src/dashboard/dataSync/syncers/index.ts';
const CONFIG_SOURCE = 'apps/extension/src/dashboard/config/syncConfig.ts';

function readSource(relativePath: string): string {
  return fs.readFileSync(path.resolve(root, relativePath), 'utf8');
}

/** 词表里的九个可同步类型（'actors-gender' 没有管理器，不在词表里）。 */
const SYNCABLE_TYPES = SYNC_OPTIONS.map((option) => option.type) as SyncType[];

describe('同步类型中文名 · 只有一份', () => {
  it('工厂门面与配置取值对每个类型逐字相等', () => {
    // 'actors-gender' 是词表外的遗留类型，两边都回落到类型串本身，这条也在锁里
    for (const type of [...SYNCABLE_TYPES, 'actors-gender' as SyncType]) {
      expect(
        SyncManagerFactory.getSyncTypeDisplayName(type),
        `${type} 的两个取值入口已经分叉`,
      ).toBe(getSyncTypeDisplayName(type));
    }
  });

  it('工厂源文件里不许出现任何类型名字面量（第二张表不许搬回执行点）', () => {
    const source = readSource(FACTORY_SOURCE);
    for (const option of SYNC_OPTIONS) {
      expect(
        source.includes(option.title),
        `syncers/index.ts 里又出现了类型名「${option.title}」：名字的第二份表回到执行点，`
          + '同步记录与界面文案会再次各说一套。名字只许写在 syncConfig.ts 的 SYNC_OPTIONS 里。',
      ).toBe(false);
    }
  });

  it('工厂那个取值方法只许转调，方法体里一个字符串字面量都不许有', () => {
    // 上一个用例只看「有没有抄现成的名字」；这里堵另一条路：另写一张名字不同的表
    // （比如 'all' 又写成「全部」），只要它落在方法体里就红，不靠运行期刚好走到那一支。
    const source = readSource(FACTORY_SOURCE);
    const start = source.indexOf('static getSyncTypeDisplayName');
    expect(start, 'syncers/index.ts 里找不到 getSyncTypeDisplayName，锁的目标没了').toBeGreaterThan(-1);
    const end = source.indexOf('\n    }', start);
    expect(end, '取不到方法结尾，锁会退化成全文匹配').toBeGreaterThan(start);
    const body = source.slice(start, end);
    expect(body, '方法体里出现了字符串字面量：名字只能来自 syncConfig，不许在这儿现写').not.toContain("'");
    expect(body, '方法体里又写回 switch 了').not.toMatch(/\bswitch\b/);
  });

  it('九个名字两两不同（复制一行忘了改 title 会让同步记录出现同名两条）', () => {
    const titles = SYNC_OPTIONS.map((option) => option.title);
    expect(new Set(titles).size, `重复的类型名：${titles.join(' / ')}`).toBe(titles.length);
  });

  it("'all' 的名字必须说出两份名单（12-08 裁决不许退回只说「全部」）", () => {
    const title = getSyncTypeDisplayName('all');
    expect(title).toContain('已观看');
    expect(title).toContain('想看');
  });
});

describe('同步类型词表 · 类型名也不许抄第二份运行时清单', () => {
  it('类型判定必须读 SYNC_OPTIONS，不许再逐条写类型名', () => {
    const source = readSource(CONFIG_SOURCE);

    // 反向：逐条 case / 逐条数组写法不许回来（曾经 isSyncTypeSupported 一份 switch、isValidSyncType 一份数组）
    expect(source, 'isSyncTypeSupported 又写回了逐条 case').not.toMatch(/case '(all|viewed|want|actors|lists|series|labels|makers|directors)':/);
    expect(source, 'isValidSyncType 又写回了类型名数组').not.toMatch(
      /\['(all|viewed|want|actors|lists|series|labels|makers|directors)',\s*'/,
    );

    // 正向：两个判定都拿词表当判据
    const supported = source.slice(source.indexOf('export function isSyncTypeSupported'));
    expect(supported.slice(0, supported.indexOf('}'))).toContain('SYNC_OPTIONS.some');
    const valid = source.slice(source.indexOf('export function isValidSyncType'));
    expect(valid.slice(0, valid.indexOf('}'))).toContain('SYNC_OPTIONS.some');
  });
});
