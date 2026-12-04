/**
 * @file e2eSpecsHaveAssertions.test.ts
 * @description 锁住一件事：真浏览器用例文件必须真的在断言，不许"跑过就算过"
 * @module tests/regression
 *
 * 立约原因（12-04 全量点名体检抓到的）：`siteDataFetchReceiverProbe.spec.ts` 整份文件
 * **一个 `expect` 都没有**，只有 console.log 加一份 json 落盘 —— 于是它永远绿。
 * 当天还有两起同族问题：`contentMainChain:409/:446` 的"不许出现某条日志"因为那条日志
 * 根本不会打印而恒真；我自己那笔 `9fdd2c597` 把注释插在语句中间，直接吞掉三条断言，
 * 用例照跑照绿。**共同的形状是：绿了，但什么都没测。**
 * 这套 e2e 又完全不在 CI 里（五个 workflow 一个 playwright 都没有），
 * 所以一旦某份文件失去断言，没有任何信号会提醒。
 *
 * 本文件锁两件事：
 * 1. `tests/extension-e2e/` 下每个有 `test(` 的文件必须至少出现一次断言关键字；
 * 2. 例外必须是下面这份显式名单里的文件，且**它今天确实还是零断言** ——
 *    也就是说：谁给它补上了断言，就必须同时把它从名单里删掉，否则本文件红。
 *
 * 判定是**逐行文本级**的，因此：
 * - 拦得住：新建一份只有 console.log 的探针 spec、把断言整段删空、注释吞掉最后一批断言（配合
 *   `noDeadAssertionsAfterInlineComment` 一起用）；
 * - 拦不住：断言写进被跳过的分支（`test.skip` 的文件本文件也不评），以及"断言存在但判据本身恒真"
 *   —— 后者要靠 `contentMainChain:409/:446` 那种逐条人工复核。
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const E2E_DIR = path.resolve(__dirname, '..', '..', 'tests', 'extension-e2e');

/** 已知零断言的历史探针文件：补上断言后必须从这份名单里删掉。 */
const ZERO_ASSERTION_EXEMPTIONS: ReadonlyArray<{ file: string; reason: string }> = [
  {
    file: 'siteDataFetchReceiverProbe.spec.ts',
    reason: '只做抓取落点观测，产出 json 供人读；尚未写成断言，不计入覆盖，也不许进最小必跑集',
  },
];

const TEST_DECL = /^\s*(?:test|it)(?:\.\w+)*\s*\(\s*['"`]/;
const ASSERT_DECL = /\bexpect\s*\(|\bassert\.|\bexpect\.poll\s*\(|\.toMatchSnapshot\s*\(|toHave[A-Z]\w*\s*\(|to(Be|Equal|DeepEqual|ContainText|HaveAttribute)\s*\(/;

/** 去掉行内注释与整行注释，避免"断言被注释掉了还算有断言"。 */
function codeOnly(line: string): string {
  const t = line.trim();
  if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) return '';
  let quote: string | null = null;
  for (let i = 0; i < line.length - 1; i += 1) {
    const ch = line[i];
    if (quote) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === '/' && line[i + 1] === '/' && line[i - 1] !== '\\') return line.slice(0, i);
  }
  return line;
}

function scan(dir: string): Array<{ name: string; tests: number; asserts: number }> {
  return readdirSync(dir)
    .filter((name) => name.endsWith('.spec.ts'))
    .map((name) => {
      const lines = readFileSync(path.join(dir, name), 'utf8').split('\n');
      let tests = 0;
      let asserts = 0;
      for (const raw of lines) {
        const line = codeOnly(raw);
        if (!line) continue;
        if (TEST_DECL.test(line)) tests += 1;
        if (ASSERT_DECL.test(line)) asserts += 1;
      }
      return { name, tests, asserts };
    });
}

describe('真浏览器用例必须真的在断言', () => {
  const rows = scan(E2E_DIR);

  it('扫描目录非空（否则这条锁会静默失效）', () => {
    expect(rows.length).toBeGreaterThan(40);
  });

  it('除显式名单外，每个有 test 的文件都至少有一条断言', () => {
    const exempt = new Set(ZERO_ASSERTION_EXEMPTIONS.map((e) => e.file));
    const offenders = rows
      .filter((r) => r.tests > 0 && r.asserts === 0 && !exempt.has(r.name))
      .map((r) => `${r.name}（${r.tests} 条 test，0 条断言）`);
    expect(offenders).toEqual([]);
  });

  it('名单里的文件确实还是零断言，且都还存在', () => {
    const byName = new Map(rows.map((r) => [r.name, r]));
    const stale = ZERO_ASSERTION_EXEMPTIONS
      .filter((e) => !byName.has(e.file) || byName.get(e.file)!.asserts > 0)
      .map((e) => (byName.has(e.file) ? `${e.file} 已经有断言了，请把它从名单里删掉` : `${e.file} 已不存在，名单需要清理`));
    expect(stale).toEqual([]);
  });
});
