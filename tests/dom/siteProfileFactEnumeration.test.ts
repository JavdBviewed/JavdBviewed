/**
 * @file siteProfileFactEnumeration.test.ts
 * @description 采集层版别事实取值枚举闸（profile 向量的证据来源）
 *
 * 这份用例是「factId 与取值只能来自实测」这条口径的机器部分：它把真实适配器函数
 * （readJavbusIdentityFacts / readMissavIdentityFacts）喂进一批页面形状，把**实测产出的
 * 取值集合**算出来，再和唯一来源 siteDataProfileVectors.json 登记的 collectedValues 对一遍。
 * 方向是双向的：
 *  - 向量里多登记一个采集层产不出的取值 ⇒ 红（防凭想象定枚举）；
 *  - 适配器新增了一个向量没登记的取值或 factId ⇒ 红（防注册表落后于生产代码）。
 * 顺带扫 adapters 目录里的身份事实名，把「哪几个站点真的有版别读数」钉成一张表：
 * javdb 适配器今天没有任何 identityFacts 写入点，这条也从 grep 变成用例。
 * @module tests/dom
 */
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readJavbusIdentityFacts } from '../../apps/extension/src/features/siteSupport/adapters/javbusIdentity';
import { readMissavIdentityFacts } from '../../apps/extension/src/features/siteSupport/adapters/missavIdentity';
import profileVectors from '../fixtures/siteDataProfileVectors.json';

interface ProfileVector {
  profile: string;
  siteId: string | null;
  synthetic: boolean;
  factId: string;
  collectedValues: string[];
  readFailurePaths?: string[];
  values: Array<{ value: string; editionClass: string; origin: string }>;
}

const profiles = profileVectors.profiles as ProfileVector[];
const bySite = (siteId: string): ProfileVector => {
  const hit = profiles.find(row => row.siteId === siteId);
  if (!hit) throw new Error(`profile 向量缺少站点 ${siteId}`);
  return hit;
};

const COVER = 'https://img.example/cover.jpg';
const javbusScript = (uc: string): string => `var gid = 123; var uc = ${uc}; var img = '${COVER}';`;

/** javbus 声明块的各种形状：两条能产出，其余全是「读不到」。 */
const javbusInputs: Array<[string, string, string]> = [
  ['uc=0', javbusScript('0'), COVER],
  ['uc=1', javbusScript('1'), COVER],
  ['uc=2（正则不接受）', javbusScript('2'), COVER],
  ['uc 为空', javbusScript(''), COVER],
  ['没有 coverUrl', javbusScript('0'), ''],
  ['声明块里 img 与当前封面不同源', javbusScript('0').replace(COVER, 'https://img.example/other.jpg'), COVER],
  ['两条 uc 声明', javbusScript('0'), COVER, javbusScript('1')],
  ['声明被包进注释', `/* ${javbusScript('0')} */`, COVER],
  ['声明后面跟着语句', `${javbusScript('0')}alert(1);`, COVER],
  ['gid 为负', javbusScript('0').replace('123', '-1'), COVER],
  ['img 是 javascript: 协议', javbusScript('0').replace("'https:", "'javascript:"), COVER],
];

/** missav canonical 的各种形状：只有 -uncensored-leak 产出，其余全是「读不到」。 */
const missavInputs: Array<[string, string, string]> = [
  ['leak 变体（带 dm 前缀）', 'https://missav.ws/dm24/abc-001-uncensored-leak', 'https://missav.ws'],
  ['leak 变体（带 locale）', 'https://missav.ws/cn/abc-001-uncensored-leak', 'https://missav.ws'],
  ['基础 slug', 'https://missav.ws/dm24/abc-001', 'https://missav.ws'],
  ['字幕变体 -chinese-subtitle', 'https://missav.ws/cn/abc-001-chinese-subtitle', 'https://missav.ws'],
  ['异域 canonical', 'https://evil.example/abc-001-uncensored-leak', 'https://missav.ws'],
  ['带 query', 'https://missav.ws/abc-001-uncensored-leak?x=1', 'https://missav.ws'],
];

function readJavbus(script: string, cover: string, extraScript?: string) {
  document.body.innerHTML = `<script>${script}</script>${extraScript ? `<script>${extraScript}</script>` : ''}<nav>有碼</nav>`;
  return readJavbusIdentityFacts(document, cover || undefined);
}

function readMissav(canonical: string, origin: string) {
  document.body.innerHTML = canonical ? `<link rel="canonical" href="${canonical}">` : '<div>无 canonical</div>';
  return readMissavIdentityFacts(document, origin);
}

describe('采集层枚举：javbus.uc 实测能产出的全部取值', () => {
  const produced = new Set<string>();
  for (const [name, script, cover, extra] of javbusInputs) {
    const facts = readJavbus(script, cover, extra);
    for (const fact of facts) {
      expect(fact.name, `${name}: 产出的事实名必须逐字等于注册 factId`).toBe(bySite('javbus').factId);
      produced.add(fact.value);
    }
    it(`${name} → ${facts.length === 0 ? '读不到（空数组）' : `${facts[0].name}=${facts[0].value}`}`, () => {
      const want = bySite('javbus');
      if (facts.length === 0) {
        expect(facts, name).toEqual([]);
        return;
      }
      expect(facts[0]?.name, `${name}: 事实名必须逐字等于注册 factId`).toBe(want.factId);
      expect(want.collectedValues, `${name}: 产出取值 ${facts[0]?.value} 不在注册集合里`).toContain(facts[0]?.value);
    });
  }
  it('实测取值集合 === 向量登记的 collectedValues（双向，不许多也不许少）', () => {
    const measured = [...produced].sort();
    expect(measured, 'javbus.uc 实测产出的取值').toEqual([...bySite('javbus').collectedValues].sort());
  });
});

describe('采集层枚举：missav.edition 实测能产出的全部取值', () => {
  const produced = new Set<string>();
  for (const [name, canonical, origin] of missavInputs) {
    const facts = readMissav(canonical, origin);
    for (const fact of facts) {
      expect(fact.name, `${name}: 产出的事实名必须逐字等于注册 factId`).toBe(bySite('missav').factId);
      produced.add(fact.value);
    }
    it(`${name} → ${facts.length === 0 ? '读不到（空数组）' : `${facts[0].name}=${facts[0].value}`}`, () => {
      const want = bySite('missav');
      if (facts.length === 0) {
        expect(facts, name).toEqual([]);
        return;
      }
      expect(facts[0]?.name, `${name}: 事实名必须逐字等于注册 factId`).toBe(want.factId);
      expect(want.collectedValues, `${name}: 产出取值 ${facts[0]?.value} 不在注册集合里`).toContain(facts[0]?.value);
    });
  }
  it('实测取值集合 === 向量登记的 collectedValues（双向，不许多也不许少）', () => {
    const measured = [...produced].sort();
    expect(measured, 'missav.edition 实测产出的取值').toEqual([...bySite('missav').collectedValues].sort());
  });
});

describe('采集层枚举：哪些站点真的有版别读数', () => {
  const adaptersDir = resolve(__dirname, '../../apps/extension/src/features/siteSupport/adapters');
  const files = readdirSync(adaptersDir).filter(name => name.endsWith('.ts') && !name.includes('.test.'));
  const writers = files.filter(name => /identityFacts\s*[:=]/.test(readFileSync(resolve(adaptersDir, name), 'utf8')));
  const registeredSites = profiles.filter(row => !row.synthetic && row.collectedValues.length > 0).map(row => row.siteId).sort();

  it(`适配器里写 identityFacts 的文件 = ${JSON.stringify(writers.sort())}，必须与向量登记的站点集合一一对应`, () => {
    // javbusIdentity.ts / missavIdentity.ts 是产出点，javbus.ts / missav.ts 是写入 snapshot 的消费点。
    // 关键在读数**站点集合**：只有 javbus 与 missav 有版别读数，javdb 没有。
    expect(registeredSites, '向量里"有实测取值"的站点').toEqual(['javbus', 'missav']);
    expect(writers.some(name => name.startsWith('javbus')), 'javbus 侧没有 identityFacts 写入点？').toBe(true);
    expect(writers.some(name => name.startsWith('missav')), 'missav 侧没有 identityFacts 写入点？').toBe(true);
  });

  it('javdb 适配器仍然没有任何版别读数（有读数就必须先补向量再注册）', () => {
    const source = readFileSync(resolve(adaptersDir, 'javdb.ts'), 'utf8');
    expect(/identityFacts\s*[:=]/.test(source), 'javdb.ts 出现 identityFacts 写入点：向量与注册表都得跟着改').toBe(false);
    expect(bySite('javdb').collectedValues, 'javdb 注册了采集层产不出的取值').toEqual([]);
  });
});

describe('采集层枚举：none 是显式编码而不是空数组', () => {
  it('向量的 noneValue 已登记，且每个非合成 profile 都有 origin=read-failure/no-producer 的取值行', () => {
    expect(profileVectors.noneValue).toBe('none');
    for (const row of profiles.filter(item => !item.synthetic)) {
      const failure = row.values.filter(item => item.origin === 'read-failure' || item.origin === 'no-producer');
      expect(failure.length, `${row.profile} 没有登记"读不到"这一态`).toBeGreaterThan(0);
      for (const item of failure) {
        expect(item.value, `${row.profile}: 读不到必须编成 ${profileVectors.noneValue}`).toBe(profileVectors.noneValue);
        expect(item.editionClass, `${row.profile}: none 不许投版本票（不能默认普通版）`).toBe('');
      }
      expect(row.readFailurePaths && row.readFailurePaths.length, `${row.profile}: 读不到分支没有 file:line 证据`).toBeGreaterThan(0);
    }
  });
});
