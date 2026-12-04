/**
 * @file noDeadAssertionsAfterInlineComment.test.ts
 * @description 锁住一件事：一行代码后面紧跟行内注释时，注释里不许再塞可执行语句
 * @module tests/regression
 *
 * 立约原因（12-04 我自己造的事故，`9fdd2c597`）：
 * 那条修库版本的提交把注释直接追加在语句中间——原行是
 *   let data=await records(worker);expect(data.version).toBe(7);expect(data.observations).toHaveLength(1);...
 * 我替换成 `expect(data.version).toBe(8); // 注释` 之后，**同一行后面的三条断言全部被 `//` 吃进注释**：
 *   observations 的长度、states[0] 的状态、heads 的长度，从此不再执行，而测试全绿。
 * 这正是我反复要求别人遵守的"不许放宽断言"，却被我自己静默做掉了，而且六套门禁一条都发现不了
 * （这些 spec 不在门禁里，注释掉的语句不报错也不报类型）。
 *
 * 本文件锁两件事：
 * 1. 全仓（源码 + 测试）里，行内注释之后的文字**不能以 `);` 收尾**——那形状就是被吞掉的可执行语句；
 * 2. 被吞的判定跳过字符串与转义里的 `//`（`'https://'`、`/\/\//` 这类不算注释起点），也跳过整行注释。
 *
 * 判定是**逐行文本级**的，因此：
 * - 拦得住：把注释插在语句中间、把断言追加到注释后面、在测试里留一整行被注释掉的代码尾巴；
 * - 拦不住：把可执行语句写成不以 `);` 收尾的形状（如结尾无分号的表达式），那属于语法层面本就能跑的情况；
 *   也拦不住块注释 `/* ... *\/` 里吞掉代码——那种写法在真实代码里极少见，若将来出现再扩规则。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/** 从仓库根开始的扫描范围。 */
const SCAN_ROOTS: readonly string[] = ['apps/extension/src', 'apps/dashboard', 'packages', 'tests'];

/** 允许的后缀：整行注释、块注释中间行、以及 JSDoc 星号对齐行。 */
function isWholeLineComment(line: string): boolean {
  const t = line.trim();
  return t.startsWith('//') || t.startsWith('*') || t.startsWith('/*');
}

/**
 * 找出行内注释的起点：跳过引号内部与转义字符，避免把 `'https://'` 或 `/\/\//` 当成注释开头。
 * 返回 -1 表示这一行没有行内注释。
 */
function inlineCommentIndex(line: string): number {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === '/' && line[i + 1] === '/' && line[i - 1] !== '\\') return i;
  }
  return -1;
}

/** 以 `);` 收尾的注释尾巴＝被吞掉的可执行语句。 */
const SWALLOWED_CODE = /\)\s*;\s*$/;

function collectFiles(dir: string, out: string[]): void {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return; // 目录不存在（不同包布局），跳过
  }
  for (const name of entries) {
    const full = path.join(dir, name);
    if (name === 'node_modules' || name === 'dist' || name === 'dist-zip' || name.startsWith('.')) continue;
    const st = statSync(full);
    if (st.isDirectory()) { collectFiles(full, out); continue; }
    if (/\.(ts|tsx)$/.test(name)) out.push(full);
  }
}

describe('行内注释不许吞掉同一行后面的代码', () => {
  const root = path.resolve(__dirname, '..', '..');
  const files: string[] = [];
  for (const rel of SCAN_ROOTS) collectFiles(path.join(root, rel), files);

  it('扫描范围非空（否则这条锁会静默失效）', () => {
    expect(files.length).toBeGreaterThan(500);
  });

  it('全仓没有一行把可执行语句留在行内注释里', () => {
    const offenders: string[] = [];
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      const lines = text.split('\n');
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        if (isWholeLineComment(line)) continue;
        const at = inlineCommentIndex(line);
        if (at < 0) continue;
        const tail = line.slice(at + 2);
        if (SWALLOWED_CODE.test(tail)) {
          offenders.push(`${path.relative(root, file)}:${i + 1} → ${tail.trim().slice(0, 80)}`);
        }
      }
    }
    // 一旦有人再往语句中间插注释，这里会列出具体文件行号与被吞的那句
    expect(offenders).toEqual([]);
  });
});
